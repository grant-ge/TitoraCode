//! Registration is independent of the route lease. Only an explicit user
//! action may change registration, and starting a lease checks trust again.
use super::Host;
use tauri::AppHandle;

#[derive(serde::Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Inspect,
    Check,
    Register,
    Settings,
    Repair,
    Unregister,
}

#[derive(serde::Serialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Unsupported,
    Missing,
    Conflict,
    Unregistered,
    Pending,
    Enabled,
    Ready,
    Busy,
    Repair,
    Failed,
}

#[cfg(target_os = "macos")]
mod mac {
    use super::{Action, Status};
    use std::{
        os::{fd::FromRawFd, unix::net::UnixStream},
        path::Path,
    };
    use titora_tunnel::trust;

    extern "C" {
        fn tt_network_service(operation: i32) -> i32;
        fn tt_connect(build: *const libc::c_char) -> i32;
        fn tt_login_settings();
    }

    fn status(value: i32) -> Status {
        match value {
            -1 => Status::Unsupported,
            -2 => Status::Missing,
            -4 => Status::Repair,
            // macOS 26 may have no background item record on first use.
            // Only allow this after checking the complete signed bundle.
            0 | 3 => Status::Unregistered,
            1 => Status::Enabled,
            2 => Status::Pending,
            _ => Status::Failed,
        }
    }

    fn operation(action: Action) -> Status {
        if super::super::isolated() {
            return if matches!(action, Action::Inspect | Action::Check) {
                Status::Enabled
            } else {
                Status::Unsupported
            };
        }
        if !trust::installed_app() || trust::service().is_none()
            || !Path::new("/Applications/TitoraCode.app/Contents/Library/LaunchDaemons/com.titora.code.network.plist").is_file() {
            return Status::Missing;
        }
        if action != Action::Unregister
            && std::fs::symlink_metadata("/Library/LaunchDaemons/com.titora.code.tunnel.plist")
                .is_ok()
        {
            return Status::Conflict;
        }
        let op = match action {
            Action::Register => 1,
            Action::Unregister => 2,
            _ => 0,
        };
        // SAFETY: synchronous scalar-only operation, no Rust storage retained.
        let after = status(unsafe { tt_network_service(op) });
        match (action, after) {
            (Action::Register, Status::Unregistered)
            | (Action::Unregister, Status::Pending | Status::Enabled) => Status::Failed,
            _ => after,
        }
    }

    fn check_registration(state: Status) -> Result<(), &'static str> {
        match state {
            Status::Enabled => Ok(()),
            Status::Pending => Err("service_pending"),
            Status::Unregistered => Err("service_unregistered"),
            Status::Conflict => Err("service_legacy"),
            Status::Repair => Err("service_repair"),
            _ => Err("tunnel_unavailable"),
        }
    }

    pub(in crate::network) fn connect() -> Result<UnixStream, String> {
        check_registration(operation(Action::Inspect))?;
        let build = concat!(env!("CARGO_PKG_VERSION"), "\0");
        // SAFETY: build is a static NUL-terminated string. Only a successful
        // authenticated handoff transfers ownership of one descriptor.
        match unsafe { tt_connect(build.as_ptr().cast()) } {
            -3 => Err("service_version".into()),
            -2 => Err("network_busy".into()),
            fd if fd >= 0 => Ok(unsafe { UnixStream::from_raw_fd(fd) }),
            _ => Err("service_repair".into()),
        }
    }

    async fn run(action: Action) -> Status {
        tauri::async_runtime::spawn_blocking(move || operation(action))
            .await
            .unwrap_or(Status::Failed)
    }
    async fn probe() -> Status {
        match super::super::tunnel::health().await {
            Ok(()) => Status::Ready,
            Err(e) if e == "network_busy" => Status::Busy,
            _ => Status::Repair,
        }
    }

    pub(super) async fn manage(
        action: Action,
        app: tauri::AppHandle,
        host: super::Host<'_>,
    ) -> Result<Status, String> {
        if action == Action::Inspect {
            // Passive shortcuts never activate launchd or occupy the routing lane.
            static READERS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
            let Ok(permit) = READERS.try_acquire() else {
                return Ok(Status::Busy);
            };
            return Ok(tauri::async_runtime::spawn_blocking(move || {
                let _permit = permit;
                operation(action)
            })
            .await
            .unwrap_or(Status::Failed));
        }
        if host.tunnel.has_lease() && action == Action::Check {
            return Ok(Status::Ready);
        }
        if !host.tunnel.mutable_service() {
            return Ok(Status::Busy);
        }
        let job = host.work.begin(uuid::Uuid::new_v4())?;
        let mut state = run(Action::Inspect).await;
        if action == Action::Settings && state == Status::Pending {
            app.run_on_main_thread(|| unsafe { tt_login_settings() })
                .map_err(|_| "tunnel_unavailable")?;
        }
        if state == Status::Enabled {
            let verified = probe().await;
            if verified == Status::Busy
                || !(action == Action::Unregister
                    || action == Action::Repair && verified == Status::Repair)
            {
                return Ok(verified);
            }
        }
        if job.1.is_cancelled() {
            return Err("cancelled".into());
        }
        if action == Action::Unregister
            || action == Action::Repair && matches!(state, Status::Enabled | Status::Unregistered)
        {
            state = run(Action::Unregister).await;
        }
        if matches!(action, Action::Register | Action::Repair)
            && state == Status::Unregistered
            && !job.1.is_cancelled()
        {
            state = run(Action::Register).await;
            if state == Status::Enabled {
                state = probe().await;
                if state == Status::Repair {
                    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
                    state = probe().await;
                }
            }
        }
        Ok(state)
    }

    #[test]
    fn approval_and_unknown_records_do_not_imply_readiness() {
        assert_eq!(check_registration(status(1)), Ok(()));
        assert_eq!(check_registration(status(2)), Err("service_pending"));
        assert_eq!(check_registration(status(3)), Err("service_unregistered"));
        assert_eq!(check_registration(status(-4)), Err("service_repair"));
        assert_eq!(check_registration(Status::Conflict), Err("service_legacy"));
        assert_eq!(status(3), Status::Unregistered);
        assert_eq!(status(2), Status::Pending);
        assert_eq!(status(1), Status::Enabled);
        assert_eq!(status(-3), Status::Failed);
        assert_eq!(status(-4), Status::Repair);
    }
}

#[cfg(target_os = "macos")]
pub(super) use mac::connect;

#[tauri::command]
pub async fn network_service(
    app: AppHandle,
    host: Host<'_>,
    action: Action,
) -> Result<Status, String> {
    #[cfg(target_os = "macos")]
    {
        mac::manage(action, app, host).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, host, action);
        Ok(Status::Unsupported)
    }
}
