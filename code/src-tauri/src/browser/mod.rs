//! Only the trusted workspace invokes these commands. Remote pages live in
//! native WebKit views with no Tauri protocols, handlers or injected scripts.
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
            if !crate::login::pending(id) || net.auxiliary_environment()?.version != version {
                return Err("cancelled".into());
            }
            platform::open_login(id, url, chinese, route)
        })
    })
    .await?
}

#[cfg(target_os = "macos")]
pub async fn close_login(app: &AppHandle, id: u64) {
    let _ = on_main(app, move || platform::close_login(id)).await;
}

#[tauri::command]
pub async fn browser_open(
    app: AppHandle,
    url: Option<String>,
    chinese: bool,
) -> Result<(), String> {
    let url = url.as_deref().map(address).transpose()?;
    let net = app.state::<Arc<Network>>().inner().clone();
    on_main(&app, move || {
        net.with_browser_route(|route| platform::open(url, chinese, route))
    })
    .await?
}

#[tauri::command]
pub fn browser_has_windows() -> bool {
    platform::has_windows()
}

#[tauri::command]
pub async fn browser_close_all(app: AppHandle) -> Result<(), String> {
    close(&app).await
}

pub async fn close(app: &AppHandle) -> Result<(), String> {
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
    platform::close();
}

#[cfg(target_os = "macos")]
mod platform {
    use std::ffi::{c_char, CString};
    unsafe extern "C" {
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
