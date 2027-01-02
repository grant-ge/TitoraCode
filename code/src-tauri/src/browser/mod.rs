//! Only the trusted workspace invokes these commands. Remote pages live in
//! isolated browsers without workspace protocols or native workspace bindings.
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
mod companion;
#[cfg(target_os = "linux")]
pub(crate) mod linux;
#[cfg(target_os = "macos")]
pub(crate) mod macos;
#[cfg(windows)]
pub(crate) mod windows;
#[cfg(target_os = "linux")]
fn click_activation() -> Option<String> {
    use gtk::gio::{prelude::AppLaunchContextExt, AppInfo, AppInfoCreateFlags};
    // Request on the GTK thread of the focused application. On Wayland GDK
    // uses this connection's seat serial and focused surface for the token.
    let context = gtk::gdk::Display::default()?.app_launch_context()?;
    context.set_timestamp(gtk::current_event_time());
    let target = AppInfo::create_from_commandline(
        "titora-desktop --browser",
        Some("Titora Browser"),
        AppInfoCreateFlags::SUPPORTS_URIS,
    )
    .ok()?;
    context
        .startup_notify_id(Some(&target), &[])
        .map(String::from)
}
use crate::Network;
use std::{ffi::CString, sync::Arc, time::Duration};
use tauri::{AppHandle, Manager};

fn address(input: &str) -> Result<CString, String> {
    let invalid = "browser_url";
    if input.len() > 16384 || input.chars().any(char::is_control) || input.contains('\\') {
        return Err(invalid.into());
    }
    let url = url::Url::parse(input).map_err(|_| invalid)?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.has_host()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(invalid.into());
    }
    CString::new(url.as_str()).map_err(|_| invalid.into())
}

async fn on_main<T: Send + 'static>(
    app: &AppHandle,
    task: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        if !tx.is_closed() {
            let _ = tx.send(task());
        }
    })
    .map_err(|_| "browser_unavailable")?;
    tokio::time::timeout(Duration::from_secs(5), rx)
        .await
        .map_err(|_| "browser_unavailable")?
        .map_err(|_| "browser_unavailable".into())
}

#[cfg(target_os = "macos")]
pub async fn open_login(
    app: &AppHandle,
    id: u64,
    version: u64,
    url: String,
    chinese: bool,
) -> Result<(), String> {
    let url = address(&url)?;
    let net = app.state::<Arc<Network>>().inner().clone();
    on_main(app, move || {
        net.with_login_route(|route| {
            if !crate::login::pending(id) || route.version != version {
                return Err("cancelled".into());
            }
            platform::open_login(id, url, chinese, route.proxy)
        })
    })
    .await?
}

#[cfg(target_os = "macos")]
pub async fn close_login(app: &AppHandle, id: u64) {
    let _ = on_main(app, move || platform::close_login(id)).await;
}

#[derive(Clone, serde::Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct BrowserProfile {
    id: uuid::Uuid,
    name: String,
    network: Option<uuid::Uuid>,
    node: Option<String>,
    region: String,
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn profiles_root(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    #[cfg(debug_assertions)]
    if let Some(sandbox) = app.try_state::<tempfile::TempDir>() {
        return Ok(sandbox.path().to_owned());
    }
    app.path()
        .app_local_data_dir()
        .map_err(|_| "browser_profile".into())
}

pub fn profiles_enabled(_app: &AppHandle) -> bool {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    return companion::enabled(&_app.config().identifier);
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    false
}

#[tauri::command]
pub fn browser_instances() -> Vec<uuid::Uuid> {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    return companion::instances();
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    vec![]
}

#[tauri::command]
pub async fn browser_remove_instance(app: AppHandle, id: uuid::Uuid) -> Result<(), String> {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    {
        let root = profiles_root(&app)?;
        tauri::async_runtime::spawn_blocking(move || companion::remove(&root, id))
            .await
            .map_err(|_| "browser_profile")?
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = (app, id);
        Err("browser_unavailable".into())
    }
}

#[tauri::command]
pub async fn browser_stop_instance(id: uuid::Uuid) -> Result<(), String> {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    return companion::close_matching(|key| key == Some(id)).await;
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = id;
        Err("browser_unavailable".into())
    }
}

#[cfg(target_os = "macos")]
pub fn suspend_proxies() {
    companion::suspend_proxies();
}

#[tauri::command]
pub async fn browser_open(
    app: AppHandle,
    url: Option<String>,
    chinese: bool,
    new_window: Option<bool>,
    profile: Option<BrowserProfile>,
) -> Result<(), String> {
    let url = url.as_deref().map(address).transpose()?;
    let net = app.state::<Arc<Network>>().inner().clone();
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    if companion::enabled(&app.config().identifier)
        // The macOS network suite keeps testing its native WebKit fallback
        // for ordinary URLs and exercises named profiles in the built helper.
        && (profile.is_some() || !cfg!(all(debug_assertions, target_os = "macos"))
            || std::env::var_os("TITORA_TAURI_SMOKE").is_none())
    {
        let root = profiles_root(&app)?;
        #[cfg(target_os = "linux")]
        let activation = on_main(&app, click_activation).await?;
        #[cfg(any(windows, target_os = "macos"))]
        let activation = None;
        return companion::open(
            net,
            &root,
            url,
            chinese,
            activation,
            new_window.unwrap_or(false),
            profile,
        )
        .await;
    }
    if profile.is_some() || new_window == Some(true) {
        return Err("browser_unavailable".into());
    }
    on_main(&app, move || {
        net.with_browser_route(|route| platform::open(url, chinese, route.proxy))
    })
    .await?
}

#[tauri::command]
pub fn browser_has_windows() -> bool {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    if companion::active() {
        return true;
    }
    platform::has_windows()
}

#[tauri::command]
pub async fn browser_close_all(app: AppHandle) -> Result<(), String> {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    companion::close_matching(|_| true).await?;
    close(&app).await
}

pub async fn close(app: &AppHandle) -> Result<(), String> {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    companion::close_matching(|key| key.is_none()).await?;
    if !platform::has_windows() {
        return Ok(());
    }
    on_main(app, platform::close).await?;
    if platform::has_windows() {
        return Err("browser_unavailable".into());
    }
    Ok(())
}

// Tauri dispatches RunEvent::Exit on the application thread.
pub fn shutdown() {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    companion::shutdown();
    platform::close();
}

#[cfg(target_os = "macos")]
mod platform {
    use std::ffi::{c_char, CString};
    // A static UTF-8 document owned by the binary. No local file access
    // or registered URL scheme is necessary in the browsing WebView.
    #[no_mangle]
    extern "C" fn titora_browser_home() -> *const c_char {
        concat!(include_str!("home.html"), "\0").as_ptr().cast()
    }

    unsafe extern "C" {
        fn titora_browser_preferred_language(out: *mut c_char, size: usize);
        fn titora_browser_open(
            url: *const c_char,
            chinese: bool,
            port: u16,
            password: *const c_char,
        ) -> i32;
        fn titora_login_open(
            id: u64,
            url: *const c_char,
            chinese: bool,
            port: u16,
            password: *const c_char,
            closed: extern "C" fn(u64),
        ) -> i32;
        fn titora_login_close(id: u64);
        fn titora_browser_has_windows() -> bool;
        fn titora_browser_close();
    }

    pub(super) fn preferred_language() -> String {
        let mut buf = [0u8; 128];
        // SAFETY: Foundation copies the preferred language into this bounded buffer.
        unsafe { titora_browser_preferred_language(buf.as_mut_ptr().cast(), buf.len()) };
        let end = buf.iter().position(|b| *b == 0).unwrap_or(buf.len());
        String::from_utf8_lossy(&buf[..end]).into_owned()
    }

    pub fn open_login(
        id: u64,
        url: CString,
        chinese: bool,
        route: Option<(u16, &str)>,
    ) -> Result<(), String> {
        let (port, secret) = route.unwrap_or_default();
        let password = CString::new(secret).map_err(|_| "network_unavailable")?;
        // SAFETY: the native page copies strings and keeps a static function pointer.
        match unsafe {
            titora_login_open(
                id,
                url.as_ptr(),
                chinese,
                port,
                password.as_ptr(),
                crate::login::closed,
            )
        } {
            0 => Ok(()),
            3 => Err("browser_proxy".into()),
            _ => Err("browser_unavailable".into()),
        }
    }

    pub fn close_login(id: u64) {
        // SAFETY: dispatched on the AppKit thread, scoped to one login.
        unsafe { titora_login_close(id) }
    }

    pub fn open(
        url: Option<CString>,
        chinese: bool,
        route: Option<(u16, &str)>,
    ) -> Result<(), String> {
        let (port, secret) = route.unwrap_or_default();
        let password = CString::new(secret).map_err(|_| "network_unavailable")?;
        let address = url.as_ref().map_or(std::ptr::null(), |u| u.as_ptr());
        // SAFETY: the native host copies both strings synchronously on the main thread.
        match unsafe { titora_browser_open(address, chinese, port, password.as_ptr()) } {
            0 => Ok(()),
            1 => Err("browser_url".into()),
            2 => Err("browser_limit".into()),
            3 => Err("browser_proxy".into()),
            _ => Err("browser_unavailable".into()),
        }
    }

    pub fn has_windows() -> bool {
        // SAFETY: only reads the native atomic presence flag.
        unsafe { titora_browser_has_windows() }
    }

    pub fn close() {
        // SAFETY: dispatched on the main thread.
        unsafe { titora_browser_close() }
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    pub fn open(
        _: Option<std::ffi::CString>,
        _: bool,
        _: Option<(u16, &str)>,
    ) -> Result<(), String> {
        Err("browser_unavailable".into())
    }
    pub fn has_windows() -> bool {
        false
    }
    pub fn close() {}
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_web_addresses_without_embedded_credentials_are_accepted() {
        for input in [
            "file:///etc/hosts",
            "tauri://localhost",
            "javascript:alert(1)",
            "data:text/html,a",
            "https://user:pass@example.org",
            "https://user@example.org",
            "https://a\n.example",
            "https://a\\b",
            "",
            &"x".repeat(16385),
        ] {
            assert!(address(input).is_err());
        }
        for input in [
            "https://example.org/oauth?state=a%2Fb#done",
            "http://[::1]:8000/",
            "http://localhost:4321/",
        ] {
            assert_eq!(address(input).unwrap().to_str().unwrap(), input);
        }
    }
}
