//! On-demand browser companion. One owner per browser profile.
//! Only the host's private pipe sees the gateway credential or target URL.
use super::BrowserProfile;
use crate::Network;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::json;
use std::sync::Arc;
use std::{ffi::CString, io, path::Path, process::Stdio, sync::Mutex, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, Command},
    sync::{mpsc, oneshot},
    time::timeout,
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const ERROR: &str = "browser_unavailable";
#[cfg(windows)]
pub fn enabled(_: &str) -> bool {
    executable().is_some()
}
#[cfg(windows)]
fn executable() -> Option<std::path::PathBuf> {
    crate::windows_resource("windows/TitoraBrowser.exe").filter(|p| p.is_file())
}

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

// The default profile follows the workspace. A named profile owns its
// process and optional gateway until its last window closes.
const MAX_INDEPENDENT: usize = 4;
struct Session {
    profile: Option<BrowserProfile>,
    version: u64,
    tx: mpsc::Sender<Message>,
    stop: CancellationToken,
}
impl Session {
    fn key(&self) -> Option<Uuid> {
        self.profile.as_ref().map(|p| p.id)
    }
}
struct Message {
    data: Vec<u8>,
    reply: oneshot::Sender<Result<(), String>>,
}
static SESSIONS: Mutex<Vec<Session>> = Mutex::new(Vec::new());

// Used only for the workspace route and standalone Linux launcher.
pub fn active() -> bool {
    SESSIONS
        .lock()
        .unwrap()
        .iter()
        .any(|s| s.key().is_none() && !s.tx.is_closed())
}

pub fn instances() -> Vec<Uuid> {
    SESSIONS
        .lock()
        .unwrap()
        .iter()
        .filter(|s| !s.tx.is_closed())
        .filter_map(Session::key)
        .collect()
}

#[cfg(target_os = "linux")]
pub(super) async fn closed() {
    let tx = SESSIONS
        .lock()
        .unwrap()
        .iter()
        .find(|s| s.key().is_none())
        .map(|s| s.tx.clone());
    if let Some(tx) = tx {
        tx.closed().await;
    }
}

pub fn shutdown() {
    for session in SESSIONS.lock().unwrap().iter() {
        session.stop.cancel();
    }
}

#[cfg(target_os = "macos")]
pub fn suspend_proxies() {
    for session in SESSIONS.lock().unwrap().iter() {
        if session
            .profile
            .as_ref()
            .is_some_and(|p| p.network.is_some())
        {
            session.stop.cancel();
        }
    }
}

pub async fn close_matching(matches: impl Fn(Option<Uuid>) -> bool) -> Result<(), String> {
    let senders: Vec<_> = SESSIONS
        .lock()
        .unwrap()
        .iter()
        .filter(|s| matches(s.key()))
        .map(|s| {
            s.stop.cancel();
            s.tx.clone()
        })
        .collect();
    timeout(Duration::from_secs(5), async {
        for tx in senders {
            tx.closed().await;
        }
    })
    .await
    .map_err(|_| ERROR.to_string())
}

fn directory(root: &Path, key: Option<Uuid>) -> std::path::PathBuf {
    #[cfg(target_os = "macos")]
    let engine = "browser-molio-v1";
    #[cfg(target_os = "linux")]
    let engine = "browser-webkit-v1";
    #[cfg(windows)]
    let engine = "browser-webview2-v1";
    match key {
        None => root.join(engine),
        Some(id) => root
            .join("browser-profiles")
            .join(id.to_string())
            .join(engine),
    }
}

// Retire the directory atomically before releasing the reservation. The
// renderer supplies only a UUID, never a filesystem path.
pub(super) fn remove(root: &Path, id: Uuid) -> Result<(), String> {
    let base = root.join("browser-profiles");
    let path = base.join(id.to_string());
    let trash = base.join(format!(".removed-{}", Uuid::new_v4()));
    // WebView2 child processes can still hold files briefly after closing
    // the last window. Recheck ownership on every retry outside the UI thread.
    let deadline =
        std::time::Instant::now() + Duration::from_secs(if cfg!(windows) { 4 } else { 0 });
    loop {
        let guard = SESSIONS.lock().unwrap();
        if guard
            .iter()
            .any(|s| s.key() == Some(id) && !s.tx.is_closed())
        {
            return Err("network_busy".into());
        }
        for dir in [&base, &path] {
            match dir.symlink_metadata() {
                Ok(meta) if meta.is_dir() => (),
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
                _ => return Err("browser_profile".into()),
            }
        }
        if std::fs::rename(&path, &trash).is_ok() {
            break;
        }
        drop(guard);
        if std::time::Instant::now() >= deadline {
            return Err("browser_profile".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    loop {
        match std::fs::remove_dir_all(&trash) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(_) if std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(100))
            }
            Err(_) => return Err("browser_profile".into()),
        }
    }
}

struct Start {
    path: std::path::PathBuf,
    label: String,
    chinese: bool,
    request: serde_json::Value,
    reply: oneshot::Sender<Result<(), String>>,
}

impl Start {
    fn launch(
        mut self,
        route: crate::network::Launch<'_>,
        rx: mpsc::Receiver<Message>,
        stop: CancellationToken,
        lease: Option<Arc<crate::network::browser_route::BrowserRoute>>,
    ) -> Result<(), String> {
        let (port, password) = route.proxy.unwrap_or_default();
        let locale = route.regional.locale().to_owned();
        #[cfg(target_os = "macos")]
        let locale = if locale.is_empty() {
            super::platform::preferred_language()
        } else {
            locale
        };
        let Some(path) = self.path.to_str() else {
            return Err(ERROR.into());
        };
        self.request.as_object_mut().unwrap().extend(json!({
            "profile": path, "label": self.label, "chinese": self.chinese, "fixture": cfg!(test),
            "port": port, "password": password, "locale": locale
        }).as_object().unwrap().clone());
        let msg = Message::new(self.request, self.reply)?;
        let probe = route
            .proxy
            .map(|(port, password)| (port, STANDARD.encode(format!("titora:{password}"))));
        let zone = route.regional.timezone();
        tokio::spawn(async move {
            let watchdog = stop.clone();
            let watch = async {
                if let Some(lease) = &lease {
                    lease.lost().await;
                    watchdog.cancel();
                }
            };
            tokio::join!(
                async {
                    own(zone, probe, msg, rx, stop.clone()).await;
                    stop.cancel();
                },
                async {
                    tokio::select! { _ = stop.cancelled() => {}, _ = watch => {} }
                }
            );
            if let Some(route) = lease {
                tokio::task::spawn_blocking(move || drop(route));
            }
        });
        Ok(())
    }
}

pub async fn open(
    net: Arc<Network>,
    root: &Path,
    url: Option<CString>,
    chinese: bool,
    activation: Option<String>,
    new_window: bool,
    profile: Option<BrowserProfile>,
) -> Result<(), String> {
    if let Some(p) = &profile {
        if p.id.is_nil()
            || p.name.trim().is_empty()
            || p.name.chars().count() > 40
            || p.name.chars().any(char::is_control)
            || p.region.len() > 64
            || p.node.as_ref().is_some_and(|n| n.len() > 4096)
        {
            return Err("browser_profile".into());
        }
    }
    let key = profile.as_ref().map(|p| p.id);
    let (reply, ack) = oneshot::channel();
    let mut request =
        json!({"url":url.as_ref().map_or("", |s| s.to_str().unwrap()), "newWindow":new_window});
    if let Some(id) = activation.filter(|s| !s.is_empty() && s.len() <= 2048) {
        request["activation"] = id.into();
    }
    let owner = net.clone();
    let dispatch = |route: Option<crate::network::Launch<'_>>| -> Result<(), String> {
        let version = route.as_ref().map_or(0, |r| r.version);
        let mut sessions = SESSIONS.lock().unwrap();
        sessions.retain(|s| !s.tx.is_closed());
        if let Some(s) = sessions.iter().find(|s| s.key() == key) {
            if s.version != version || s.stop.is_cancelled() || s.profile != profile {
                return Err("network_busy".into());
            }
            return s
                .tx
                .try_send(Message::new(request, reply)?)
                .map_err(|_| "network_busy".into());
        }
        if key.is_some() && sessions.iter().filter(|s| s.key().is_some()).count() >= MAX_INDEPENDENT
        {
            return Err("browser_capacity".into());
        }
        let start = Start {
            path: directory(root, key),
            label: profile.as_ref().map(|p| p.name.clone()).unwrap_or_default(),
            chinese,
            request,
            reply,
        };
        let (tx, rx) = mpsc::channel(1);
        let stop = CancellationToken::new();
        sessions.push(Session {
            profile: profile.clone(),
            version,
            tx,
            stop: stop.clone(),
        });
        drop(sessions);
        if let Some(route) = route {
            return start.launch(route, rx, stop, None);
        }
        // Reserve before awaiting the keychain or spawning a core. Repeated
        // requests enqueue on the same bounded channel during startup.
        let p = profile.unwrap();
        tokio::spawn(async move {
            let prepare = owner.isolated_browser(p.network, p.node.as_deref(), &p.region);
            let lease = tokio::select! {
                _ = stop.cancelled() => return,
                result = timeout(Duration::from_secs(35), prepare) => result.unwrap_or(Err("verification_failed".into())),
            };
            match lease {
                Ok(lease) => {
                    let lease = Arc::new(lease);
                    let _ = start.launch(lease.launch(), rx, stop, Some(lease.clone()));
                }
                Err(e) => {
                    let _ = start.reply.send(Err(e));
                }
            }
        });
        Ok(())
    };
    if key.is_none() {
        net.with_browser_route(|route| dispatch(Some(route)))?;
    } else {
        dispatch(None)?;
    }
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
    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000);
        for (key, _) in std::env::vars_os() {
            let name = key.to_string_lossy().to_ascii_uppercase();
            if name.starts_with("WEBVIEW2_")
                || matches!(
                    name.as_str(),
                    "TZ" | "HTTP_PROXY" | "HTTPS_PROXY" | "ALL_PROXY" | "NO_PROXY"
                )
            {
                cmd.env_remove(key);
            }
        }
    }
    #[cfg(not(windows))]
    cmd.env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("MallocNanoZone", "0");
    cmd.stdin(Stdio::piped())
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
                b"limit\n" => Ok(Err(ERROR.into())),
                b"gierr\n" => Ok(Err("browser_gtk".into())),
                b"displ\n" => Ok(Err("browser_display".into())),
                b"store\n" => Ok(Err("browser_profile".into())),
                b"engin\n" => Ok(Err("browser_engine".into())),
                _ => Err(io::Error::from(io::ErrorKind::InvalidData)),
            }
        })
        .await??;
        let failed = matches!(&result, Err(code) if code != ERROR);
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
        let binary = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../dist/tauri-assets/mihomo/mihomo")
            .with_extension(std::env::consts::EXE_EXTENSION);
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
        let mut command = Command::new(binary);
        command.env_clear();
        #[cfg(windows)]
        command.env("SystemRoot", std::env::var_os("SystemRoot").unwrap());
        let mut child = command
            .arg("-d")
            .arg(root.path())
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

    #[cfg(unix)]
    #[test]
    fn deleting_one_profile_preserves_the_others_and_rejects_symlinks() {
        let root = tempfile::tempdir().unwrap();
        let id = Uuid::new_v4();
        let named = directory(root.path(), Some(id));
        let default = directory(root.path(), None);
        std::fs::create_dir_all(&default).unwrap();
        std::fs::create_dir_all(&named).unwrap();
        remove(root.path(), id).unwrap();
        assert!(default.exists() && !named.exists());
        std::os::unix::fs::symlink(&default, named.parent().unwrap()).unwrap();
        assert!(remove(root.path(), id).is_err());
        assert!(default.exists());
    }

    #[tokio::test]
    #[ignore = "requires the local Titora Browser component and a desktop"]
    async fn titora_browser_window_lifecycle() {
        let root = tempfile::tempdir().unwrap();
        let net = Arc::new(Network::new(Default::default(), root.path().to_owned()));
        for _ in 0..2 {
            open(net.clone(), root.path(), None, true, None, false, None)
                .await
                .unwrap();
            assert!(active());
            open(net.clone(), root.path(), None, true, None, false, None)
                .await
                .unwrap();
            let profile = BrowserProfile {
                id: Uuid::new_v4(),
                name: "Tokyo".into(),
                network: None,
                node: None,
                region: "jp".into(),
            };
            let launch = |new| {
                open(
                    net.clone(),
                    root.path(),
                    None,
                    true,
                    None,
                    new,
                    Some(profile.clone()),
                )
            };
            launch(false).await.unwrap();
            launch(true).await.unwrap();
            assert_eq!(instances(), vec![profile.id]);
            assert!(remove(root.path(), profile.id).is_err());
            close_matching(|id| id.is_none()).await.unwrap();
            assert!(!active());
            assert_eq!(instances(), vec![profile.id]);
            launch(false).await.unwrap();
            close_matching(|_| true).await.unwrap();
            assert!(instances().is_empty());
            remove(root.path(), profile.id).unwrap();
        }
    }
}
