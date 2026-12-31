//! The child owns changes for exactly as long as the host pipe stays open.
//! Linux uses pkexec and Windows uses UAC only for TUN, never for system proxy.
use super::{wire, Result, LOST, UNAVAILABLE, UNCONFIRMED};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, Command},
    time::timeout,
};
use tokio_util::sync::CancellationToken;

#[cfg(target_os = "linux")]
const HELPER: &str = "/usr/lib/titora-code/route";

#[cfg(target_os = "linux")]
fn gnome() -> bool {
    std::env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .split(':')
        .any(|v| v.eq_ignore_ascii_case("gnome"))
}

#[cfg(target_os = "linux")]
fn desktop(action: &str) -> Command {
    let mut cmd = Command::new("/usr/bin/python3");
    cmd.args(["-I", "-c", include_str!("linux_route.py"), action]);
    cmd
}

// Logout can kill the owner before it sees EOF. The unprivileged recovery
// process takes the same lock as a new lease and can only undo saved changes.
#[cfg(target_os = "linux")]
pub(crate) fn recover_desktop() {
    if !gnome() || super::super::isolated() {
        return;
    }
    tauri::async_runtime::spawn(async {
        let mut cmd = desktop("recover");
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let _ = timeout(Duration::from_secs(5), cmd.status()).await;
    });
}

#[cfg(windows)]
pub(crate) fn recover_desktop() {
    if super::super::isolated() {
        return;
    }
    if let Some(helper) = crate::windows_resource("windows/TitoraRoute.exe") {
        tauri::async_runtime::spawn(async move {
            let _ = timeout(
                Duration::from_secs(8),
                Command::new(helper)
                    .arg("--recover")
                    .creation_flags(0x08000000)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .kill_on_drop(true)
                    .status(),
            )
            .await;
        });
    }
}

pub(super) struct Transport {
    child: Child,
    released: bool,
    _state: Option<tempfile::TempDir>,
}

impl Transport {
    pub(super) async fn open(
        frame: &[u8; wire::LEN],
        cancel: &CancellationToken,
        recover_port: Option<u16>,
    ) -> Result<Self> {
        let system = wire::system_port(frame).is_some();
        #[cfg(windows)]
        let state = None;
        #[cfg(windows)]
        let mut cmd = {
            if recover_port.is_some() || super::super::isolated() {
                return Err(UNAVAILABLE.into());
            }
            let mut c = Command::new(
                crate::windows_resource("windows/TitoraRoute.exe").ok_or(UNAVAILABLE)?,
            );
            c.creation_flags(0x08000000);
            c
        };
        #[cfg(target_os = "linux")]
        let mut state = None;
        #[cfg(target_os = "linux")]
        let mut cmd = if system {
            let mut cmd = desktop("desktop");
            if let Some(port) = recover_port {
                cmd.arg(port.to_string());
            }
            if super::super::isolated() {
                cmd.env("GSETTINGS_BACKEND", "memory");
                let dir = tempfile::tempdir().map_err(|_| UNAVAILABLE)?;
                cmd.env("XDG_STATE_HOME", dir.path());
                state = Some(dir);
            } else if !gnome() {
                return Err(UNAVAILABLE.into());
            }
            cmd
        } else {
            if super::super::isolated() || wire::decode(frame).is_none() {
                return Err(UNAVAILABLE.into());
            }
            let mut cmd = Command::new("/usr/bin/pkexec");
            cmd.args(["--disable-internal-agent", HELPER]);
            cmd
        };
        // Do not SIGKILL on drop. EOF lets the owner restore its settings.
        let child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| UNAVAILABLE)?;
        let mut owner = Self {
            child,
            released: false,
            _state: state,
        };
        let start = async {
            owner
                .child
                .stdin
                .as_mut()
                .unwrap()
                .write_all(frame)
                .await
                .map_err(|_| UNAVAILABLE)?;
            let output = owner.child.stdout.as_mut().unwrap();
            let status = output.read_u8().await.map_err(|_| UNAVAILABLE)?;
            if system && status == b'L' {
                let port = output.read_u16().await.map_err(|_| UNAVAILABLE)?;
                if port >= 1024 {
                    return Err(format!("desktop_stale:{port}"));
                }
            }
            Ok::<_, String>(status)
        };
        let result = tokio::select! {
            _ = cancel.cancelled() => return Err("cancelled".into()),
            result = timeout(Duration::from_secs(60), start) => result.map_err(|_| UNAVAILABLE)??,
        };
        match result {
            wire::READY => Ok(owner),
            wire::CONFLICT if system => Err("desktop_conflict".into()),
            wire::CONFLICT => Err("tunnel_conflict".into()),
            wire::CLEANUP_UNKNOWN => Err(UNCONFIRMED.into()),
            _ if system => Err("desktop_failed".into()),
            _ => Err("tunnel_failed".into()),
        }
    }

    pub(super) async fn ping(&mut self) -> Result<bool> {
        timeout(Duration::from_secs(3), async {
            let _ = self
                .child
                .stdin
                .as_mut()
                .unwrap()
                .write_u8(wire::PING)
                .await;
            match self.child.stdout.as_mut().unwrap().read_u8().await {
                Ok(wire::READY) => Ok(false),
                Ok(wire::RELEASED) => {
                    self.released = true;
                    Err(LOST.into())
                }
                _ => Err(LOST.into()),
            }
        })
        .await
        .map_err(|_| LOST)?
    }

    pub(super) async fn close(&mut self) -> Result<()> {
        timeout(Duration::from_secs(7), async {
            drop(self.child.stdin.take());
            // A cancelled heartbeat may have left a READY in the pipe.
            for _ in 0..2 {
                if self.released {
                    break;
                }
                match self.child.stdout.as_mut().unwrap().read_u8().await {
                    Ok(wire::STOPPED | wire::RELEASED) => self.released = true,
                    Ok(wire::READY) => continue,
                    _ => break,
                }
            }
            let _ = self.child.wait().await;
            self.released
                .then_some(())
                .ok_or_else(|| UNCONFIRMED.into())
        })
        .await
        .map_err(|_| UNCONFIRMED)?
    }
}
