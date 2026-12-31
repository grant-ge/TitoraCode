//! Per-user, single workspace. The protected local directory holds only the
//! random pipe name. Never persist a URL or expose a remote activation port.
use super::{address, browser_open};
use crate::Network;
use std::{fs, io, path::Path, process::Stdio, sync::Arc, time::Duration};
use tauri::{AppHandle, Manager};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::windows::named_pipe::{ClientOptions, ServerOptions},
    time::{sleep, timeout},
};
use uuid::Uuid;

const LIMIT: usize = 16384;
fn pipe(id: Uuid) -> String {
    format!(r"\\.\pipe\Titora-{id}")
}

fn launch() -> io::Result<String> {
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() != Some("--browser") {
        return Ok(String::new());
    }
    let url = args.next().unwrap_or_default();
    if args.next().is_some() || (!url.is_empty() && address(&url).is_err()) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(if url.is_empty() {
        "home".to_owned()
    } else {
        url
    })
}

async fn dispatch(app: &AppHandle, request: &str) {
    let workspace = || {
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
        }
    };
    if request.is_empty() {
        workspace();
        return;
    }
    let net = app.state::<Arc<Network>>();
    if net.browser_needs_choice() {
        workspace();
        let choice=rfd::AsyncMessageDialog::new().set_title("Titora Browser")
            .set_description("已保存代理但尚未连接。使用系统网络打开？取消后可先连接代理。\nA saved proxy is disconnected. Open using the system network?")
            .set_buttons(rfd::MessageButtons::YesNo).show().await;
        if choice != rfd::MessageDialogResult::Yes {
            return;
        }
    }
    let url = (request != "home").then(|| request.to_owned());
    // SAFETY: the language query takes no pointers or handles.
    let zh = unsafe { GetUserDefaultUILanguage() } & 0x3ff == 4;
    if browser_open(app.clone(), url, zh, None, None)
        .await
        .is_err()
    {
        workspace();
    }
}

#[link(name = "kernel32")]
extern "system" {
    fn GetUserDefaultUILanguage() -> u16;
}

pub struct Instance {
    _lock: fs::File,
    rx: tokio::sync::mpsc::Receiver<String>,
}
impl Instance {
    pub fn acquire(root: &Path) -> io::Result<Option<Self>> {
        crate::private_dir(root)?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(root.join("workspace.lock"))?;
        let request = launch()?;
        let address_file = root.join("activation.id");
        match lock.try_lock() {
            Ok(()) => {
                let id = Uuid::new_v4();
                // WebView2 may spend several seconds initializing after the
                // window is visible. Queue activations before building it.
                let mut server = tauri::async_runtime::block_on(async {
                    ServerOptions::new()
                        .first_pipe_instance(true)
                        .reject_remote_clients(true)
                        .create(pipe(id))
                })?;
                let (tx, rx) = tokio::sync::mpsc::channel::<String>(12);
                let _ = tx.try_send(request);
                fs::write(address_file, id.to_string())?;
                tauri::async_runtime::spawn(async move {
                    while server.connect().await.is_ok() {
                        let _ = timeout(Duration::from_secs(4), async {
                            let length = server.read_u16().await? as usize;
                            if length > LIMIT {
                                return Err(io::ErrorKind::InvalidInput.into());
                            }
                            let mut bytes = vec![0; length];
                            server.read_exact(&mut bytes).await?;
                            let url =
                                String::from_utf8(bytes).map_err(|_| io::ErrorKind::InvalidData)?;
                            if !url.is_empty() && url != "home" && address(&url).is_err() {
                                return Err(io::ErrorKind::InvalidInput.into());
                            }
                            server.write_u8(u8::from(tx.try_send(url).is_ok())).await?;
                            let _ = server.read_u8().await;
                            Ok::<(), io::Error>(())
                        })
                        .await;
                        if server.disconnect().is_err() {
                            break;
                        }
                    }
                });
                Ok(Some(Self { _lock: lock, rx }))
            }
            Err(fs::TryLockError::Error(err)) => Err(err),
            Err(fs::TryLockError::WouldBlock) => {
                // Startup runs before the window is built. A competing launch
                // can arrive while the first instance is creating its pipe.
                tauri::async_runtime::block_on(async {
                    for _ in 0..60 {
                        if let Some(id) = fs::read_to_string(&address_file)
                            .ok()
                            .and_then(|s| Uuid::parse_str(&s).ok())
                        {
                            if let Ok(mut stream) = ClientOptions::new().open(pipe(id)) {
                                return timeout(Duration::from_secs(3), async {
                                    let mut packet = (request.len() as u16).to_be_bytes().to_vec();
                                    packet.extend_from_slice(request.as_bytes());
                                    stream.write_all(&packet).await?;
                                    if stream.read_u8().await? != 1 {
                                        return Err(io::ErrorKind::Other.into());
                                    }
                                    Ok(None)
                                })
                                .await
                                .map_err(|_| {
                                    io::Error::new(
                                        io::ErrorKind::TimedOut,
                                        "workspace activation acknowledgement",
                                    )
                                })?;
                            }
                        }
                        sleep(Duration::from_millis(50)).await;
                    }
                    Err(io::Error::new(
                        io::ErrorKind::TimedOut,
                        "workspace activation pipe",
                    ))
                })
            }
        }
    }

    pub fn start(mut self, app: AppHandle) {
        tauri::async_runtime::spawn(async move {
            let _lock = self._lock;
            while let Some(request) = self.rx.recv().await {
                dispatch(&app, &request).await;
            }
        });
    }
}

#[tauri::command]
pub async fn browser_default(set: bool) -> Result<bool, ()> {
    if set {
        open::that_detached("ms-settings:defaultapps").map_err(|_| ())?;
    }
    let mut cmd = tokio::process::Command::new(
        crate::windows_resource("windows/TitoraBrowser.exe").ok_or(())?,
    );
    cmd.arg("--default")
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let status = timeout(Duration::from_secs(5), cmd.status())
        .await
        .map_err(|_| ())?
        .map_err(|_| ())?;
    Ok(status.success())
}
