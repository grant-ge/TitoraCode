use serde::{Deserialize, Serialize};
use std::{ffi::OsString, path::PathBuf, process::Stdio, time::Duration};
use tokio::{io::AsyncReadExt, process::Command};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    Claude,
    Codex,
}

fn system_path() -> OsString {
    let mut paths: Vec<_> = std::env::var_os("PATH")
        .map(|value| {
            std::env::split_paths(&value)
                .filter(|p| p.is_absolute())
                .collect()
        })
        .unwrap_or_default();
    #[cfg(unix)]
    {
        paths.extend(
            [
                "/usr/bin",
                "/bin",
                "/usr/sbin",
                "/sbin",
                "/opt/homebrew/bin",
                "/usr/local/bin",
            ]
            .map(PathBuf::from),
        );
        if let Some(home) = std::env::home_dir() {
            paths.push(home.join(".local/bin"));
            paths.push(home.join(".cargo/bin"));
        }
    }
    let mut seen = std::collections::HashSet::new();
    paths.retain(|path| seen.insert(path.clone()));
    std::env::join_paths(paths).unwrap_or_default()
}

impl Engine {
    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
        }
    }

    pub fn executable(self) -> Result<PathBuf, String> {
        crate::versions::selected(self)
            .map(Ok)
            .unwrap_or_else(|| self.system_executable())
    }

    pub fn system_executable(self) -> Result<PathBuf, String> {
        let name = if cfg!(windows) {
            format!("{}.exe", self.name())
        } else {
            self.name().to_owned()
        };
        std::env::split_paths(&system_path())
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join(&name))
            .find(|path| {
                let Ok(meta) = path.metadata() else {
                    return false;
                };
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    if meta.permissions().mode() & 0o111 == 0 {
                        return false;
                    }
                }
                meta.is_file()
            })
            .ok_or_else(|| "cli_missing".into())
    }
}

// Resolve the selected binary once per launch so that a concurrent switch
// cannot redirect the child or its helpers to a different release.
pub fn launch_environment(
    executable: Option<&std::path::Path>,
    mut set: impl FnMut(&str, &std::ffi::OsStr),
) {
    let mut paths = Vec::new();
    for engine in [Engine::Claude, Engine::Codex] {
        let managed = match executable {
            Some(path) if path.file_name() == Some(engine.name().as_ref()) => {
                crate::versions::managed(path).then(|| path.to_owned())
            }
            Some(_) => None,
            None => crate::versions::selected(engine),
        };
        if let Some(path) = managed {
            let bin = path.parent().unwrap();
            paths.push(bin.to_owned());
            if engine == Engine::Claude {
                set("DISABLE_AUTOUPDATER", "1".as_ref());
            } else {
                paths.push(bin.join("../codex-path"));
            }
        }
    }
    let system = system_path();
    paths.extend(std::env::split_paths(&system));
    set("PATH", &std::env::join_paths(paths).unwrap_or(system));
}

// No shell, no project-local executable lookup. Only forward the CLI's own
// configuration and the environment needed by the OS and the Node launcher.
pub fn command(path: PathBuf) -> Command {
    let mut cmd = Command::new(&path);
    cmd.env_clear();
    launch_environment(Some(&path), |k, v| {
        cmd.env(k, v);
    });
    for key in [
        "HOME",
        "USER",
        "LOGNAME",
        "LANG",
        "LC_ALL",
        "TMPDIR",
        "SHELL",
        "CODEX_HOME",
        "CLAUDE_CONFIG_DIR",
        "USERPROFILE",
        "SYSTEMROOT",
        "APPDATA",
        "LOCALAPPDATA",
        "TEMP",
        "TMP",
    ] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    #[cfg(unix)]
    cmd.process_group(0);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    cmd
}

pub fn stop_group(pid: u32) {
    #[cfg(unix)]
    if pid > 1 && pid <= i32::MAX as u32 {
        // Each managed non-interactive CLI is launched as its own group.
        unsafe {
            libc::killpg(pid as i32, libc::SIGKILL);
        }
    }
    #[cfg(not(unix))]
    let _ = pid;
}

#[tauri::command]
pub async fn cli_info(engine: Engine, probe: Option<bool>) -> serde_json::Value {
    let path = engine.executable().ok();
    let version = match path.as_ref() {
        Some(exe) if probe.unwrap_or(true) => probe_version(exe).await,
        _ => None,
    };
    serde_json::json!({"engine":engine,"installed":path.is_some(),"path":path.unwrap_or_default(),"version":version})
}

pub async fn probe_version(exe: &std::path::Path) -> Option<String> {
    probe_with_timeout(exe, Duration::from_secs(4)).await
}

pub async fn probe_with_timeout(exe: &std::path::Path, deadline: Duration) -> Option<String> {
    let mut version = None;
    let home = tempfile::tempdir().ok()?;
    let mut cmd = command(exe.to_owned());
    cmd.current_dir(home.path())
        .env("HOME", home.path())
        .env("CFFIXED_USER_HOME", home.path())
        .env("CODEX_HOME", home.path())
        .env("CLAUDE_CONFIG_DIR", home.path())
        .env("DISABLE_AUTOUPDATER", "1");
    if let Ok(mut child) = cmd.arg("--version").spawn() {
        let mut stdout = child.stdout.take().unwrap().take(4096);
        let mut data = Vec::new();
        let result = tokio::time::timeout(deadline, async {
            stdout.read_to_end(&mut data).await?;
            child.wait().await
        })
        .await;
        match result {
            Ok(Ok(status)) if status.success() => {
                version = String::from_utf8_lossy(&data)
                    .lines()
                    .next()
                    .map(|s| s.chars().take(100).collect::<String>());
            }
            _ => {
                if let Some(pid) = child.id() {
                    stop_group(pid);
                }
                let _ = child.kill().await;
            }
        }
    }
    version
}
