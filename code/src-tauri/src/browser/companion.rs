//! On-demand browser companion. One owner per route, one profile per engine.
//! Only the host's private pipe sees the gateway credential or target URL.
use crate::Network;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::json;
use std::{ffi::CString, io, path::Path, process::Stdio, sync::Mutex, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, Command},
    sync::{mpsc, oneshot},
    time::timeout,
};
use tokio_util::sync::CancellationToken;

const ERROR: &str = "browser_unavailable";

#[cfg(target_os = "linux")]
pub fn enabled(_: &str) -> bool {
    true
}

#[cfg(target_os = "linux")]
fn executable() -> Option<std::path::PathBuf> {
    Some("/usr/bin/python3".into())
}

#[cfg(target_os = "macos")]
pub fn enabled(identifier: &str) -> bool {
    #[cfg(debug_assertions)]
    {
        let _ = identifier;
        std::env::var_os("TITORA_MOLIO_PREVIEW").as_deref() == Some("1".as_ref())
            && std::env::var_os("TITORA_TAURI_SMOKE").is_none()
    }
    #[cfg(not(debug_assertions))]
    {
        identifier == "com.titora.code"
    }
}

#[cfg(all(target_os = "macos", debug_assertions))]
fn executable() -> Option<std::path::PathBuf> {
    Some(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../release/titora-browser/Titora Browser.app/Contents/MacOS/Titora Browser"),
    )
}

// Never search PATH or use a development override in the signed application.
// Check the nested app before sending it a URL or a gateway password.
#[cfg(all(target_os = "macos", not(debug_assertions)))]
fn executable() -> Option<std::path::PathBuf> {
    use core_foundation::url::CFURL;
    use security_framework::os::macos::code_signing::{Flags, SecRequirement, SecStaticCode};
    let host = std::env::current_exe().ok()?;
    let app = host
        .parent()?
        .parent()?
        .join("Frameworks/Titora Browser.app");
    let binary = app.join("Contents/MacOS/Titora Browser");
    if binary.canonicalize().ok()? != binary || !binary.is_file() {
        return None;
    }
    let requirement: SecRequirement = format!(r#"anchor apple generic and certificate leaf[subject.OU] = "3X5DVPNRS7" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and identifier "com.titora.code.browser" and info[CFBundleShortVersionString] = "{}""#,env!("CARGO_PKG_VERSION")).parse().ok()?;
    let code = SecStaticCode::from_path(&CFURL::from_path(&app, true)?, Flags::NONE).ok()?;
    code.check_validity(
        Flags::STRICT_VALIDATE | Flags::CHECK_NESTED_CODE,
        &requirement,
    )
    .ok()?;
    Some(binary)
}

struct Session {
    version: u64,
    tx: mpsc::Sender<Message>,
    stop: CancellationToken,
}
struct Message {
    data: Vec<u8>,
    reply: oneshot::Sender<Result<(), String>>,
}
static SESSION: Mutex<Option<Session>> = Mutex::new(None);

pub fn active() -> bool {
    SESSION
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|s| !s.tx.is_closed())
}

#[cfg(target_os = "linux")]
pub(super) async fn closed() {
    let tx = SESSION.lock().unwrap().as_ref().map(|s| s.tx.clone());
    if let Some(tx) = tx {
        tx.closed().await;
    }
}

pub fn shutdown() {
    cancel();
}

fn cancel() -> Option<mpsc::Sender<Message>> {
    let guard = SESSION.lock().unwrap();
    let session = guard.as_ref()?;
    session.stop.cancel();
    Some(session.tx.clone())
}

pub async fn close() -> Result<(), String> {
    if let Some(tx) = cancel() {
        timeout(Duration::from_secs(5), tx.closed())
            .await
            .map_err(|_| ERROR)?;
    }
    Ok(())
}

pub async fn open(
    net: &Network,
    root: &Path,
    url: Option<CString>,
    chinese: bool,
    activation: Option<String>,
) -> Result<(), String> {
    let url = url.as_ref().map_or("", |s| s.to_str().unwrap());
    #[cfg(target_os = "macos")]
    let profile = root.join("browser-molio-v1");
    #[cfg(target_os = "macos")]
    let preferred = super::platform::preferred_language();
    #[cfg(target_os = "linux")]
    let profile = root.join("browser-webkit-v1");
    #[cfg(target_os = "linux")]
    let preferred = String::new();
    let (reply, ack) = oneshot::channel();
    let request = |mut msg: serde_json::Value| {
        if let Some(id) = activation.filter(|s| !s.is_empty() && s.len() <= 2048) {
            msg["activation"] = id.into();
        }
        Message::new(msg, reply)
    };
    net.with_browser_route(|route| {
        let mut guard = SESSION.lock().unwrap();
        if let Some(s) = guard.as_ref().filter(|s| !s.tx.is_closed()) {
            if s.version != route.version || s.stop.is_cancelled() {
                return Err("network_busy".into());
            }
            return s
                .tx
                .try_send(request(json!({"url":url}))?)
                .map_err(|_| "network_busy".into());
        }
        let (port, password) = route.proxy.unwrap_or_default();
        let locale = match route.regional.locale() {
            "" => preferred.as_str(),
            region => region,
        };
        let msg = request(
            json!({
                "profile": profile.to_str().ok_or(ERROR)?, "url": url, "chinese": chinese, "fixture": cfg!(test),
                "port":port, "password":password, "locale":locale
            }),
        )?;
        let (tx, rx) = mpsc::channel(1);
        let stop = CancellationToken::new();
        *guard = Some(Session {
            version: route.version,
            tx,
            stop: stop.clone(),
        });
        let probe = route.proxy.map(|(port, password)| (port, STANDARD.encode(format!("titora:{password}"))));
        tokio::spawn(own(route.regional.timezone(), probe, msg, rx, stop));
        Ok(())
    })?;
    ack.await.map_err(|_| ERROR.to_owned())?
}

impl Message {
    fn new(
        value: serde_json::Value,
        reply: oneshot::Sender<Result<(), String>>,
    ) -> Result<Self, String> {
        let mut data = serde_json::to_vec(&value).map_err(|_| ERROR)?;
        data.push(b'\n');
        if data.len() >= 32768 {
            return Err("browser_url".into());
        }
        Ok(Self { data, reply })
    }
}

// The reserved host is rejected by the local Mihomo rule after authentication.
// No destination is sent to the browser until this check succeeds.
async fn check_gateway(port: u16, auth: &str) -> io::Result<()> {
    let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port)).await?;
    let request = format!(
        "GET http://proxy-check.titora.invalid/ HTTP/1.1\r\nHost: proxy-check.titora.invalid\r\nProxy-Authorization: Basic {auth}\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).await?;
    let mut status = [0; 13];
    stream.read_exact(&mut status).await?;
    match &status {
        b"HTTP/1.1 502 " | b"HTTP/1.0 502 " => Ok(()),
        _ => Err(io::ErrorKind::PermissionDenied.into()),
    }
}

async fn own(
    zone: &'static str,
    probe: Option<(u16, String)>,
    first: Message,
    mut rx: mpsc::Receiver<Message>,
    stop: CancellationToken,
) {
    if stop.is_cancelled() {
        return;
    }
    if let Some((port, auth)) = probe {
        tokio::select! {
            _ = stop.cancelled() => return,
            result = timeout(Duration::from_secs(3), check_gateway(port, &auth)) => {
                if !matches!(result, Ok(Ok(()))) {
                    let _ = first.reply.send(Err("browser_proxy".into()));
                    return;
                }
            }
        }
    }
    let check = tokio::task::spawn_blocking(executable);
    let path = tokio::select! {
        _ = stop.cancelled() => return,
        result = timeout(Duration::from_secs(8), check) => match result {
            Ok(Ok(Some(path))) => path,
            _ => return,
        }
    };
    let mut cmd = Command::new(path);
    #[cfg(target_os = "macos")]
    cmd.arg("--titora-stdio");
    #[cfg(target_os = "linux")]
    cmd.args([
        "-I",
        "-c",
        include_str!("linux.py"),
        include_str!("home.html"),
    ]);
    cmd.env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("MallocNanoZone", "0")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    for key in ["HOME", "TMPDIR", "USER", "LOGNAME"] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    #[cfg(target_os = "linux")]
    for key in [
        "DISPLAY",
        "WAYLAND_DISPLAY",
        "XAUTHORITY",
        "XDG_RUNTIME_DIR",
        "DBUS_SESSION_BUS_ADDRESS",
        "XDG_CURRENT_DESKTOP",
        "LANG",
        "LC_ALL",
        "XDG_CONFIG_HOME",
    ] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    if !zone.is_empty() {
        cmd.env("TZ", zone);
    }
    if stop.is_cancelled() {
        return;
    }
    let Ok(mut child) = cmd.spawn() else { return };
    let input = child.stdin.take().unwrap();
    let output = child.stdout.take().unwrap();
    tokio::select! {
        biased;
        _ = stop.cancelled() => {}
        _ = exchange(input, output, first, &mut rx) => {}
        _ = child.wait() => return,
    }
    // Dropping the input pipe asks the companion to flush and close its profile.
    // Keep the receiver alive until exit, so a new route cannot overlap this one.
    retire(&mut child).await;
}

async fn retire(child: &mut Child) {
    if timeout(Duration::from_secs(3), child.wait()).await.is_err() {
        let _ = child.kill().await;
    }
}

async fn exchange(
    mut input: impl AsyncWriteExt + Unpin,
    mut output: impl AsyncReadExt + Unpin,
    mut msg: Message,
    rx: &mut mpsc::Receiver<Message>,
) -> io::Result<()> {
    loop {
        let result = timeout(Duration::from_secs(12), async {
            input.write_all(&msg.data).await?;
            let mut ack = [0; 6];
            output.read_exact(&mut ack).await?;
            match &ack {
                b"ready\n" => Ok(Ok(())),
                b"limit\n" => Ok(Err("browser_limit".into())),
                b"gierr\n" => Ok(Err("browser_gtk".into())),
                b"displ\n" => Ok(Err("browser_display".into())),
                b"store\n" => Ok(Err("browser_profile".into())),
                b"engin\n" => Ok(Err("browser_engine".into())),
                _ => Err(io::Error::from(io::ErrorKind::InvalidData)),
            }
        })
        .await??;
        let failed = matches!(&result, Err(code) if code != "browser_limit");
        let _ = msg.reply.send(result);
        if failed {
            return Ok(());
        }
        let Some(next) = rx.recv().await else {
            return Ok(());
        };
        msg = next;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn browser_startup_failure_reports_only_a_known_status() {
        for (code, expected) in [
            (b"gierr\n", "browser_gtk"),
            (b"displ\n", "browser_display"),
            (b"store\n", "browser_profile"),
            (b"engin\n", "browser_engine"),
        ] {
            let (tx, ack) = oneshot::channel();
            let first = Message::new(json!({"url":""}), tx).unwrap();
            let (_, mut rx) = mpsc::channel(1);
            exchange(Vec::new(), code.as_slice(), first, &mut rx)
                .await
                .unwrap();
            assert_eq!(ack.await.unwrap().unwrap_err(), expected);
        }
    }

    #[tokio::test]
    async fn rejects_invalid_ack_and_oversized_commands() {
        let (tx, _) = oneshot::channel();
        assert!(Message::new(json!("a".repeat(32768)), tx).is_err());
        for bytes in [b"badack".as_slice(), b"rea"] {
            let (tx, ack) = oneshot::channel();
            let first = Message::new(json!({"url":""}), tx).unwrap();
            let (_, mut rx) = mpsc::channel(1);
            let mut input = Vec::new();
            assert!(exchange(&mut input, bytes, first, &mut rx).await.is_err());
            assert!(ack.await.is_err());
            assert_eq!(input, b"{\"url\":\"\"}\n");
        }
    }

    #[tokio::test]
    async fn browser_gateway_checks_auth_before_opening_pages() {
        let binary =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist/tauri-assets/mihomo/mihomo");
        if !binary.is_file() {
            return;
        }
        let root = tempfile::tempdir().unwrap();
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let config = json!({
            "mixed-port": port, "allow-lan": false, "log-level": "silent",
            "authentication": ["titora:fixture"],
            "rules": ["DOMAIN,proxy-check.titora.invalid,REJECT", "MATCH,REJECT"]
        });
        std::fs::write(root.path().join("config.yaml"), config.to_string()).unwrap();
        drop(listener);
        let mut child = Command::new(binary)
            .arg("-d")
            .arg(root.path())
            .env_clear()
            .env("HOME", root.path())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        timeout(Duration::from_secs(6), async {
            while tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .is_err()
            {
                assert!(child.try_wait().unwrap().is_none());
                tokio::time::sleep(Duration::from_millis(40)).await;
            }
            assert!(check_gateway(port, &STANDARD.encode("titora:wrong"))
                .await
                .is_err());
            check_gateway(port, &STANDARD.encode("titora:fixture"))
                .await
                .unwrap();
        })
        .await
        .unwrap();
        child.kill().await.unwrap();
    }

    #[tokio::test]
    #[ignore = "requires the local Titora Browser component and a desktop"]
    async fn titora_browser_window_lifecycle() {
        let root = tempfile::tempdir().unwrap();
        let net = Network::new(Default::default(), root.path().to_owned());
        for _ in 0..2 {
            open(&net, root.path(), None, true, None).await.unwrap();
            assert!(active());
            open(&net, root.path(), None, true, None).await.unwrap();
            close().await.unwrap();
            assert!(!active());
        }
    }
}
