//! macOS application lifetime. The workspace owner outlives the WebView,
//! terminal workers, updater and proxy supervisor. No IPC server or polling.
use crate::{chat::Chats, Network, Terminals};
use std::{
    ffi::{c_char, c_void, CString},
    fs::{self, File, TryLockError},
    io,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{AppHandle, Manager, State, WebviewWindow};

unsafe extern "C" {
    fn tt_desktop_signal(name: *const c_char);
    fn tt_desktop_start(
        window: *mut c_void,
        name: *const c_char,
        callback: extern "C" fn(i32) -> i32,
    );
    fn tt_desktop_stop();
    fn tt_desktop_retry();
    #[cfg(debug_assertions)]
    fn tt_desktop_test_click();
    fn tt_desktop_menu(visible: bool, chinese: bool) -> bool;
    fn tt_login_item(operation: i32) -> i32;
    fn tt_login_settings();
}

static HOST: Mutex<Option<AppHandle>> = Mutex::new(None);

pub struct Workspace {
    _owner: File,
    name: CString,
    marker: PathBuf,
    interrupted: AtomicBool,
    login: tokio::sync::Mutex<()>,
    recovery: Mutex<Recovery>,
}

impl Workspace {
    pub fn acquire(root: &Path) -> io::Result<Option<Self>> {
        crate::private_dir(root)?;
        let owner = File::open(root)?;
        let metadata = owner.metadata()?;
        // The device and inode identify this private directory even when
        // test homes, preview and production processes run side by side.
        let name = CString::new(format!(
            "com.titora.code.reopen.{}.{}",
            metadata.dev(),
            metadata.ino()
        ))?;
        match owner.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => {
                // SAFETY: notify_post consumes a NUL-terminated name synchronously.
                unsafe { tt_desktop_signal(name.as_ptr()) };
                return Ok(None);
            }
            Err(TryLockError::Error(e)) => return Err(e),
        }
        // No PID or project paths on disk. A stale marker never blocks startup.
        let marker = root.join(".running-v1");
        let interrupted = match File::create_new(&marker) {
            Ok(_) => false,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                marker.symlink_metadata()?.is_file()
            }
            Err(_) => false,
        };
        Ok(Some(Self {
            _owner: owner,
            name,
            marker,
            interrupted: AtomicBool::new(interrupted),
            login: Default::default(),
            recovery: Default::default(),
        }))
    }
    #[cfg(debug_assertions)]
    pub fn signal_for_test(&self) {
        unsafe { tt_desktop_signal(self.name.as_ptr()) }
    }
    pub fn interrupted(&self) -> bool {
        self.interrupted.load(Ordering::Relaxed)
    }
    pub fn clean_exit(&self) {
        let _ = fs::remove_file(&self.marker);
    }
}

pub fn install(window: &WebviewWindow) -> tauri::Result<()> {
    let native = window.ns_window()?;
    let workspace = window.state::<Workspace>();
    *HOST.lock().unwrap() = Some(window.app_handle().clone());
    // SAFETY: called during setup on the AppKit thread. AppKit keeps a
    // weak reference to the main window; the notification name is copied.
    unsafe { tt_desktop_start(native, workspace.name.as_ptr(), event) };
    Ok(())
}
pub fn shutdown() {
    HOST.lock().unwrap().take();
    // SAFETY: RunEvent::Exit occurs on the main thread.
    unsafe { tt_desktop_stop() }
}

pub fn hide(window: &WebviewWindow) {
    if window.hide().is_ok() {
        window.state::<Terminals>().set_hidden(true)
    }
}

#[derive(Default)]
struct Recovery {
    last_failure: Option<std::time::Instant>,
}

impl Recovery {
    fn automatic(&mut self, now: std::time::Instant) -> bool {
        self.last_failure.replace(now).is_none_or(|last| {
            now.saturating_duration_since(last) >= std::time::Duration::from_secs(60)
        })
    }
}

// Never depend on JS or on sessionStorage to recover a dead renderer.
fn reload_workspace(app: &AppHandle) -> bool {
    app.get_webview_window("main").is_some_and(|view| {
        view.navigate("tauri://localhost/".parse().expect("static workspace URL"))
            .is_ok()
    })
}

pub fn terminated(view: &tauri::Webview) {
    if view.label() != "main" || HOST.lock().unwrap().is_none() {
        return;
    }
    let app = view.app_handle();
    crate::detach_page(app);
    let retry = app
        .state::<Workspace>()
        .recovery
        .lock()
        .unwrap()
        .automatic(std::time::Instant::now());
    if !retry || !reload_workspace(app) {
        // SAFETY: AppKit owns the fallback control, independent of WebKit.
        let _ = app.run_on_main_thread(|| {
            unsafe { tt_desktop_retry() };
            #[cfg(debug_assertions)]
            if std::env::var_os("TITORA_TAURI_SMOKE").is_some()
                && std::env::var("TITORA_TEST_LOAD").as_deref() == Ok("crash")
            {
                println!("STEP load manual");
                // Exercise the actual button action while there is no live JS.
                unsafe { tt_desktop_test_click() }
            }
        });
    }
}

// Keep these values in sync with the TTEvent codes in macos.m. Match raw
// integers at the FFI boundary so an unknown code is safely ignored.
const SHOW: i32 = 1;
const HIDE: i32 = 2;
const SLEEP: i32 = 3;
const WAKE: i32 = 4;
const TERMINALS: i32 = 5;
const NETWORK: i32 = 6;
const QUIT: i32 = 7;
const BACKGROUND: i32 = 8;
const FOREGROUND: i32 = 9;
const CHAT: i32 = 10;
const RETRY: i32 = 11;

extern "C" fn event(kind: i32) -> i32 {
    // No unwind across the Objective-C callback boundary. Never hold HOST
    // while invoking AppKit; restoring a minimized window can reenter here.
    std::panic::catch_unwind(|| {
        let Some(app) = HOST.lock().unwrap().clone() else {
            return 0;
        };
        let terminals = app.state::<Terminals>();
        match kind {
            SHOW | HIDE => {
                if let Some(window) = app.get_webview_window("main") {
                    if kind == SHOW {
                        crate::reopen(&window)
                    } else {
                        hide(&window)
                    }
                }
            }
            SLEEP | WAKE => app.state::<Arc<Network>>().power(&app, kind == SLEEP),
            TERMINALS => return terminals.running() as i32,
            NETWORK => return app.state::<Arc<Network>>().tray_status(),
            QUIT => app.exit(0),
            BACKGROUND | FOREGROUND => terminals.set_hidden(kind == BACKGROUND),
            RETRY => return i32::from(reload_workspace(&app)),
            CHAT => return app.state::<Arc<Chats>>().running() as i32,
            _ => {}
        }
        0
    })
    .unwrap_or_default()
}

#[tauri::command]
pub fn desktop_acknowledge(workspace: State<Workspace>) {
    workspace.interrupted.store(false, Ordering::Relaxed);
}

#[tauri::command]
pub async fn desktop_menu(app: AppHandle, visible: bool, chinese: bool) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        // SAFETY: AppKit menu ownership is restricted to the main queue.
        let _ = tx.send(unsafe { tt_desktop_menu(visible, chinese) });
    })
    .map_err(|_| "menu_unavailable")?;
    if rx.await.unwrap_or(false) {
        Ok(())
    } else {
        Err("menu_unavailable".into())
    }
}

#[derive(serde::Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum LoginAction {
    Status,
    Enable,
    Disable,
    Settings,
}

#[tauri::command]
pub async fn desktop_login(
    app: AppHandle,
    workspace: State<'_, Workspace>,
    action: LoginAction,
) -> Result<&'static str, String> {
    let _job = workspace.login.lock().await;
    #[cfg(debug_assertions)]
    if std::env::var_os("TITORA_TAURI_SMOKE").is_some() {
        return Ok("unbundled");
    }
    if matches!(action, LoginAction::Settings) {
        // SAFETY: this user-initiated operation opens only the Login Items pane.
        app.run_on_main_thread(|| unsafe { tt_login_settings() })
            .map_err(|_| "login_item_failed")?;
    }
    let op = match action {
        LoginAction::Enable => 1,
        LoginAction::Disable => 2,
        _ => 0,
    };
    // SMAppService communicates with a system service. Keep its synchronous
    // call off the UI and async worker threads.
    let result = tauri::async_runtime::spawn_blocking(move || unsafe { tt_login_item(op) })
        .await
        .map_err(|_| "login_item_failed")?;
    match result {
        0 => Ok("off"),
        1 => Ok("on"),
        2 => Ok("approval"),
        -1 => Ok("unsupported"),
        -2 => Ok("unbundled"),
        _ => Err("login_item_failed".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn repeated_crashes_require_manual_recovery_until_stable() {
        use std::time::{Duration, Instant};
        let mut recovery = Recovery::default();
        let now = Instant::now();
        assert!(recovery.automatic(now));
        for seconds in [0, 1, 59, 60] {
            assert!(!recovery.automatic(now + Duration::from_secs(seconds)));
        }
        assert!(recovery.automatic(now + Duration::from_secs(120)));
    }
    #[test]
    fn exclusive_until_owner_drops_and_recovers_after_unclean_exit() {
        let dir = tempfile::tempdir().unwrap();
        let take = || Workspace::acquire(dir.path()).unwrap();
        let owner = take().unwrap();
        assert!(!owner.interrupted());
        assert!(take().is_none());
        drop(owner);
        let recovered = take().unwrap();
        assert!(recovered.interrupted());
        recovered.clean_exit();
        assert!(take().is_none());
        drop(recovered);
        assert!(!take().unwrap().interrupted());
    }
    #[test]
    fn isolated_homes_have_independent_locks() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let a = Workspace::acquire(a.path()).unwrap().unwrap();
        let b = Workspace::acquire(b.path()).unwrap().unwrap();
        assert_ne!(a.name, b.name);
    }
}
