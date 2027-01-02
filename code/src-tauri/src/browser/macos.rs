//! Launch Services targets the workspace. Only the workspace can start the
//! signed companion with the current profile and authenticated gateway.
use super::{address, companion, on_main, platform, profiles_root};
use crate::{network, Network};
use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult};
use std::{
    ffi::{c_void, CString},
    sync::Arc,
};
use tauri::{AppHandle, Manager};
use tokio::sync::{mpsc, oneshot};

pub fn supported(app: &AppHandle) -> bool {
    app.config().identifier == "com.titora.code" && super::profiles_enabled(app)
}

unsafe extern "C" {
    fn tt_handles_web_scheme(secure: bool) -> bool;
    fn tt_request_web_scheme(
        secure: bool,
        context: *mut c_void,
        done: extern "C" fn(*mut c_void, bool),
    );
}

async fn handlers() -> Result<[bool; 2], ()> {
    tauri::async_runtime::spawn_blocking(|| {
        // SAFETY: read-only NSWorkspace queries without borrowed storage.
        unsafe { [tt_handles_web_scheme(false), tt_handles_web_scheme(true)] }
    })
    .await
    .map_err(|_| ())
}

extern "C" fn completed(context: *mut c_void, accepted: bool) {
    // SAFETY: NSWorkspace invokes its completion once, even on cancellation.
    let reply = unsafe { Box::from_raw(context.cast::<oneshot::Sender<bool>>()) };
    let _ = reply.send(accepted);
}

async fn request(app: &AppHandle, secure: bool) -> Result<bool, ()> {
    let (tx, rx) = oneshot::channel::<bool>();
    on_main(app, move || {
        let context = Box::into_raw(Box::new(tx)).cast();
        // SAFETY: the completion owns the sender until macOS finishes asking.
        unsafe { tt_request_web_scheme(secure, context, completed) };
    })
    .await
    .map_err(|_| ())?;
    rx.await.map_err(|_| ())
}

#[tauri::command]
pub async fn browser_default(app: AppHandle, set: bool) -> Result<bool, ()> {
    if !supported(&app) {
        return Err(());
    }
    if !set {
        return Ok(handlers().await? == [true, true]);
    }
    static PROMPT: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = PROMPT.try_lock().map_err(|_| ())?;
    let app = &app;
    assign(handlers().await?, |secure| async move {
        let accepted = request(app, secure).await?;
        Ok((accepted, handlers().await?))
    })
    .await
}

async fn assign<F: std::future::Future<Output = Result<(bool, [bool; 2]), ()>>>(
    mut current: [bool; 2],
    mut change: impl FnMut(bool) -> F,
) -> Result<bool, ()> {
    // Approving HTTP may also change HTTPS. Ask only for missing handlers
    // and never issue a second prompt after a refusal.
    for secure in [false, true] {
        if !current[usize::from(secure)] {
            let (accepted, updated) = change(secure).await?;
            current = updated;
            if !accepted || !current[usize::from(secure)] {
                break;
            }
        }
    }
    Ok(current == [true, true])
}

const CAPACITY: usize = 12;

// Opened can arrive before Ready, when managed network state does not exist.
// Keep a bounded FIFO and dispatch serially so cold launches retain tab order.
pub struct Links {
    tx: mpsc::Sender<CString>,
    rx: Option<mpsc::Receiver<CString>>,
    worker: Option<tauri::async_runtime::JoinHandle<()>>,
}

impl Links {
    pub fn new(app: &AppHandle) -> Self {
        let (tx, rx) = mpsc::channel(CAPACITY);
        Self {
            tx,
            rx: super::profiles_enabled(app).then_some(rx),
            worker: None,
        }
    }

    pub fn enqueue(&self, urls: Vec<url::Url>) {
        enqueue(&self.tx, urls);
    }

    pub fn start(&mut self, app: &AppHandle) {
        let Some(mut rx) = self.rx.take() else { return };
        let app = app.clone();
        self.worker = Some(tauri::async_runtime::spawn(async move {
            let zh = platform::preferred_language().starts_with("zh");
            while let Some(url) = rx.recv().await {
                if dispatch(&app, url, zh).await.is_err() {
                    // Never send a failed link back to the system default (us).
                    let message = if zh {
                        "无法打开链接，请检查浏览器和网络连接后重试。"
                    } else {
                        "Could not open the link. Check the browser and network connection, then retry."
                    };
                    AsyncMessageDialog::new()
                        .set_title("Titora Browser")
                        .set_description(message)
                        .show()
                        .await;
                }
            }
        }));
    }

    pub fn stop(&mut self) {
        self.rx.take();
        if let Some(worker) = self.worker.take() {
            worker.abort();
        }
    }
}

fn enqueue(tx: &mpsc::Sender<CString>, urls: Vec<url::Url>) {
    for url in urls.into_iter().take(CAPACITY) {
        if let Ok(web) = address(url.as_str()) {
            if tx.try_send(web).is_err() {
                break;
            }
        }
    }
}

async fn dispatch(app: &AppHandle, url: CString, zh: bool) -> Result<(), String> {
    let net = app.state::<Arc<Network>>().inner().clone();
    if !companion::active() && net.browser_needs_choice() {
        let (message, resume, system, cancel) = if zh {
            (
                "已保存的代理尚未连接。选择打开外部链接时使用的网络。",
                "连接已保存的代理",
                "使用系统网络",
                "取消",
            )
        } else {
            (
                "The saved proxy is disconnected. Choose a network for the external link.",
                "Connect saved proxy",
                "Use system network",
                "Cancel",
            )
        };
        let answer = AsyncMessageDialog::new()
            .set_title("Titora Browser")
            .set_description(message)
            .set_buttons(MessageButtons::YesNoCancelCustom(
                resume.into(),
                system.into(),
                cancel.into(),
            ))
            .show()
            .await;
        match answer {
            MessageDialogResult::Custom(label) if label == resume => {
                network::network_action(
                    app.clone(),
                    app.state(),
                    network::Action::Resume,
                    None,
                    None,
                    None,
                    None,
                )
                .await?;
            }
            MessageDialogResult::Custom(label) if label == system => {}
            _ => return Ok(()),
        }
    }
    let root = profiles_root(app)?;
    companion::open(net, &root, Some(url), zh, None, false, None).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn check_is_read_only_and_assignment_respects_consent() {
        // A test executable cannot be the system browser.
        assert_eq!(handlers().await, Ok([false, false]));
        for (before, approved, after, expected, prompts) in [
            ([true, true], true, [true, true], true, vec![]),
            ([false, false], false, [false, false], false, vec![false]),
            ([false, false], true, [true, true], true, vec![false]),
            ([true, false], true, [true, true], true, vec![true]),
            ([false, false], true, [false, true], false, vec![false]),
        ] {
            let mut seen = vec![];
            let result = assign(before, |secure| {
                seen.push(secure);
                std::future::ready(Ok((approved, after)))
            })
            .await;
            assert_eq!(result, Ok(expected));
            assert_eq!(seen, prompts);
        }
    }

    #[test]
    fn early_links_are_web_only_ordered_and_bounded() {
        let (tx, mut rx) = mpsc::channel(CAPACITY);
        let parse = |s: &str| url::Url::parse(s).unwrap();
        let first = "https://example.org/a?b=c%2Fd#e";
        enqueue(
            &tx,
            vec![
                parse("file:///tmp/x"),
                parse("tauri://localhost"),
                parse("https://user:pass@example.org"),
                parse(first),
            ],
        );
        enqueue(
            &tx,
            (0..20)
                .map(|i| parse(&format!("http://localhost/{i}")))
                .collect(),
        );
        assert_eq!(rx.len(), CAPACITY);
        assert_eq!(rx.try_recv().unwrap().to_str().unwrap(), first);
        for i in 0..CAPACITY - 1 {
            assert_eq!(
                rx.try_recv().unwrap().to_str().unwrap(),
                format!("http://localhost/{i}")
            );
        }
        drop(rx);
        enqueue(&tx, vec![parse(first)]);
        assert!(tx.is_closed());
    }
}
