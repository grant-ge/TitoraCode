//! One workspace and one WebKit profile owner per desktop user. Launchers can
//! present a window or submit a web URL, never pass commands or choose a proxy.
use super::{address, companion, on_main};
use crate::{network, Network};
use gtk::gio::{prelude::AppInfoExt, AppInfo};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    os::unix::{
        fs::MetadataExt,
        net::{UnixListener, UnixStream},
    },
    path::PathBuf,
    sync::Arc,
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::{mpsc, oneshot},
    time::timeout,
};

const ID: &str = "titora-browser.desktop";
const MAX: usize = 24576;

fn associations(set: bool) -> Result<bool, ()> {
    let schemes = ["http", "https"];
    let defaults = || schemes.map(AppInfo::default_for_uri_scheme);
    let ours = |app: &AppInfo| app.id().as_deref() == Some(ID);
    let before = defaults();
    if before.iter().all(|v| v.as_ref().is_some_and(ours)) {
        return Ok(true);
    }
    if !set {
        return Ok(false);
    }
    let app = AppInfo::all_for_type("x-scheme-handler/https")
        .into_iter()
        .find(ours)
        .ok_or(())?;
    for scheme in schemes {
        if app
            .set_as_default_for_type(&format!("x-scheme-handler/{scheme}"))
            .is_err()
        {
            break;
        }
    }
    let current = defaults();
    if current.iter().all(|v| v.as_ref().is_some_and(ours)) {
        return Ok(true);
    }
    for ((scheme, old), now) in schemes.into_iter().zip(before).zip(current) {
        if now.as_ref().is_some_and(ours) {
            if let Some(old) = old {
                let _ = old.set_as_default_for_type(&format!("x-scheme-handler/{scheme}"));
            }
        }
    }
    Err(())
}

#[tauri::command]
pub async fn browser_default(set: bool) -> Result<bool, ()> {
    tauri::async_runtime::spawn_blocking(move || associations(set))
        .await
        .map_err(|_| ())?
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Request {
    browser: bool,
    url: Option<String>,
    activation: Option<String>,
}

impl Request {
    fn validate(&self) -> io::Result<()> {
        if self
            .url
            .as_deref()
            .is_some_and(|u| !self.browser || address(u).is_err())
            || self
                .activation
                .as_deref()
                .is_some_and(|s| s.len() > 2048 || s.chars().any(char::is_control))
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Ok(())
    }

    fn launch() -> io::Result<Self> {
        let mut args = std::env::args_os().skip(1);
        let browser = args.next().as_deref() == Some("--browser".as_ref());
        let url = if browser {
            let url = args
                .next()
                .map(|s| s.into_string().map_err(|_| io::ErrorKind::InvalidInput))
                .transpose()?;
            if args.next().is_some() {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            url
        } else {
            None
        };
        let activation = ["XDG_ACTIVATION_TOKEN", "DESKTOP_STARTUP_ID"]
            .into_iter()
            .find_map(|name| std::env::var(name).ok().filter(|v| !v.is_empty()));
        let request = Self {
            browser,
            url,
            activation,
        };
        request.validate()?;
        Ok(request)
    }
}

pub struct Instance {
    listener: UnixListener,
    first: Request,
    _lock: File,
}

impl Instance {
    // Run before GTK, so subsequent invocations never construct a workspace.
    pub fn acquire() -> io::Result<Option<Self>> {
        if cfg!(debug_assertions) && std::env::var_os("TITORA_TAURI_SMOKE").is_some() {
            return Ok(None);
        }
        let first = Request::launch()?;
        // SAFETY: geteuid has no preconditions.
        let uid = unsafe { libc::geteuid() };
        let dir = std::env::var_os("XDG_RUNTIME_DIR")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| {
                let runtime = PathBuf::from(format!("/run/user/{uid}"));
                runtime.is_dir().then_some(runtime)
            })
            .unwrap_or_else(std::env::temp_dir)
            .join(format!("titora-code-{uid}"));
        crate::private_dir(&dir)?;
        let meta = dir.symlink_metadata()?;
        if meta.uid() != uid || meta.mode() & 0o077 != 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let path = dir.join("desktop.sock");
        let lock = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(dir.join("owner"))?;
        for _ in 0..40 {
            match lock.try_lock() {
                Ok(()) => {
                    // Only the current lock holder may retire a stale socket.
                    if path.exists() {
                        fs::remove_file(&path)?;
                    }
                    let listener = UnixListener::bind(&path)?;
                    listener.set_nonblocking(true)?;
                    if first.browser {
                        // The browser, not the background Tauri host, consumes this token.
                        std::env::remove_var("XDG_ACTIVATION_TOKEN");
                        std::env::remove_var("DESKTOP_STARTUP_ID");
                    }
                    return Ok(Some(Self {
                        listener,
                        first,
                        _lock: lock,
                    }));
                }
                Err(fs::TryLockError::Error(e)) => return Err(e),
                Err(fs::TryLockError::WouldBlock) => {}
            }
            if let Ok(mut stream) = UnixStream::connect(&path) {
                let data = serde_json::to_vec(&first)?;
                if data.len() > MAX {
                    return Err(io::ErrorKind::InvalidInput.into());
                }
                stream.set_write_timeout(Some(Duration::from_secs(2)))?;
                stream.set_read_timeout(Some(Duration::from_secs(8)))?;
                stream.write_all(&(data.len() as u32).to_be_bytes())?;
                stream.write_all(&data)?;
                let mut ack = [0];
                stream.read_exact(&mut ack)?;
                if ack != [1] {
                    return Err(io::ErrorKind::WouldBlock.into());
                }
                std::process::exit(0);
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        Err(io::ErrorKind::TimedOut.into())
    }

    pub fn start(self, app: AppHandle) -> bool {
        let standalone = self.first.browser;
        app.manage(self._lock);
        tauri::async_runtime::spawn(async move {
            let Ok(server) = tokio::net::UnixListener::from_std(self.listener) else {
                app.exit(1);
                return;
            };
            let mut standalone = standalone;
            let (tx, mut rx) = mpsc::channel(8);
            if standalone {
                let _ = tx.try_send(self.first);
            }
            let server = tokio::spawn(receive(server, tx));
            loop {
                let request = tokio::select! {
                    biased;
                    item=rx.recv()=>match item {Some(item)=>item,None=>break},
                    _=companion::closed(), if standalone=>break,
                };
                let workspace = !request.browser;
                if let Err(code) = dispatch(&app, request).await {
                    let _ = prompt(&app, Some(&code), None).await;
                } else if workspace {
                    standalone = false;
                }
            }
            server.abort();
            if app.get_webview_window("main").is_none() {
                app.exit(0);
            }
        });
        standalone
    }
}

async fn receive(server: tokio::net::UnixListener, tx: mpsc::Sender<Request>) {
    loop {
        let Ok((mut stream, _)) = server.accept().await else {
            tokio::time::sleep(Duration::from_millis(200)).await;
            continue;
        };
        let read = async {
            let len = stream.read_u32().await? as usize;
            if len > MAX {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            let mut data = vec![0; len];
            stream.read_exact(&mut data).await?;
            let request: Request = serde_json::from_slice(&data)?;
            request.validate()?;
            Ok::<_, io::Error>(request)
        };
        if let Ok(Ok(request)) = timeout(Duration::from_secs(2), read).await {
            let _ = stream
                .write_u8(u8::from(tx.try_send(request).is_ok()))
                .await;
        }
    }
}

fn chinese() -> bool {
    ["LC_ALL", "LC_MESSAGES", "LANG"]
        .into_iter()
        .find_map(|k| std::env::var(k).ok().filter(|s| !s.is_empty()))
        .is_some_and(|s| s.starts_with("zh"))
}

// Never put an external URL (possibly an OAuth callback) into a notification,
// process log or workspace WebView. Request an explicit choice for saved routes.
async fn prompt(
    app: &AppHandle,
    error: Option<&str>,
    activation: Option<String>,
) -> (gtk::ResponseType, Option<String>) {
    use gtk::{prelude::*, ResponseType as R};
    let zh = chinese();
    let text = move |cn: &'static str, en: &'static str| if zh { cn } else { en };
    let message = match error {
        None => text(
            "已保存代理配置。要通过哪个网络打开浏览器？",
            "A proxy profile is saved. Which connection should the browser use?",
        ),
        Some("browser_limit") => text(
            "已打开六个标签页。请先关闭一个，再重新打开链接。",
            "Close one of the six tabs and open the link again.",
        ),
        Some("network_unavailable" | "network_busy" | "browser_proxy") => text(
            "代理尚未就绪。请在 TitoraCode 中检查连接，再重新打开链接。",
            "Check your proxy connection in TitoraCode and open the link again.",
        ),
        _ => text(
            "无法打开 Titora Browser，请检查桌面会话和浏览器组件。",
            "Check your desktop session and browser components before reopening Titora Browser.",
        ),
    };
    let ask = error.is_none();
    let (tx, rx) = oneshot::channel();
    let _ = app.run_on_main_thread(move || {
        gtk::glib::spawn_future_local(async move {
            let dialog = gtk::MessageDialog::new(
                None::<&gtk::Window>,
                gtk::DialogFlags::empty(),
                if ask {
                    gtk::MessageType::Question
                } else {
                    gtk::MessageType::Warning
                },
                gtk::ButtonsType::None,
                message,
            );
            dialog.set_title("Titora Browser");
            if ask {
                dialog.add_button(text("取消", "Cancel"), R::Cancel);
                dialog.add_button(text("使用系统网络", "Use system network"), R::No);
                dialog.add_button(text("连接已保存的代理", "Connect saved proxy"), R::Yes);
            } else {
                dialog.add_button(text("关闭", "Close"), R::Close);
            }
            dialog.show();
            if let Some(id) = activation {
                dialog.set_startup_id(&id);
            }
            dialog.present();
            let response = dialog.run_future().await;
            let token = if ask && matches!(response, R::Yes | R::No) {
                super::click_activation()
            } else {
                None
            };
            dialog.close();
            let _ = tx.send((response, token));
        });
    });
    rx.await.unwrap_or((R::Cancel, None))
}

async fn dispatch(app: &AppHandle, req: Request) -> Result<(), String> {
    let mut activation = req.activation;
    if !req.browser {
        let host = app.clone();
        return on_main(app, move || {
            use gtk::prelude::*;
            let window = match host.get_webview_window("main") {
                Some(w) => w,
                None => crate::workspace_builder(&host)?.build()?,
            };
            let native = window.gtk_window()?;
            native.deiconify();
            if let Some(id) = activation {
                native.set_startup_id(&id);
            }
            native.present();
            Ok::<_, tauri::Error>(())
        })
        .await?
        .map_err(|_| "browser_unavailable".into());
    }
    let url = req.url.as_deref().map(address).transpose()?;
    let net = app.state::<Arc<Network>>();
    if !companion::active() && net.browser_needs_choice() {
        let (answer, token) = prompt(app, None, activation).await;
        activation = token;
        match answer {
            gtk::ResponseType::Yes => {
                network::network_action(
                    app.clone(),
                    app.state(),
                    network::Action::Resume,
                    None,
                    None,
                    None,
                )
                .await
                .map_err(|_| "network_unavailable")?;
            }
            gtk::ResponseType::No => {}
            _ => return Ok(()),
        }
    }
    let root = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "browser_unavailable")?;
    companion::open(&net, &root, url, chinese(), activation).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn forward_only_web_links_and_bound_the_queue() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("test.sock");
        let listener = tokio::net::UnixListener::bind(&path).unwrap();
        let (tx, mut rx) = mpsc::channel(1);
        let task = tokio::spawn(receive(listener, tx));
        async fn send(path: &std::path::Path, packet: &[u8]) -> io::Result<u8> {
            let mut stream = tokio::net::UnixStream::connect(path).await?;
            stream.write_u32(packet.len() as u32).await?;
            stream.write_all(packet).await?;
            stream.read_u8().await
        }
        for data in [
            r#"{"browser":true,"url":"file:///tmp/a"}"#,
            r#"{"browser":true,"url":"https://user:pass@example.com"}"#,
            r#"{"browser":false,"url":"https://example.com/"}"#,
            r#"{"browser":true,"args":["--proxy"]}"#,
            r#"{"browser":true,"activation":"bad\nvalue"}"#,
        ] {
            assert!(send(&path, data.as_bytes()).await.is_err());
        }
        assert!(send(&path, &vec![0; MAX + 1]).await.is_err());
        let valid =
            br#"{"browser":true,"url":"https://example.com/a?b=c#d","activation":"single-use"}"#;
        assert_eq!(send(&path, valid).await.unwrap(), 1);
        assert_eq!(send(&path, valid).await.unwrap(), 0);
        let first = rx.recv().await.unwrap();
        assert_eq!(first.url.as_deref(), Some("https://example.com/a?b=c#d"));
        assert_eq!(first.activation.as_deref(), Some("single-use"));
        assert_eq!(send(&path, br#"{"browser":true}"#).await.unwrap(), 1);
        assert!(rx.recv().await.unwrap().url.is_none());
        task.abort();
    }
}
