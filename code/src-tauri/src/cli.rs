pub mod diagnostics;
pub mod local;
pub use local::initialize;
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
            local::additional_paths(&home, &mut paths);
        }
    }
    #[cfg(windows)]
    {
        if let Some(home) = std::env::home_dir() {
            paths.push(home.join(".local/bin"));
            paths.push(home.join(".cargo/bin"));
        }
        if let Some(data) = std::env::var_os("APPDATA") {
            paths.push(PathBuf::from(data).join("npm"));
        }
        paths.retain(|p| p.is_absolute());
        let mut native = Vec::new();
        for dir in paths.iter().take(128) {
            let modules = dir.join("node_modules");
            for root in [
                "@openai/codex",
                "@openai/codex-win32-x64",
                "@openai/codex/node_modules/@openai/codex-win32-x64",
            ] {
                let vendor = modules.join(root).join("vendor/x86_64-pc-windows-msvc");
                native.push(vendor.join("codex"));
                native.push(vendor.join("path"));
            }
            for root in [
                "@anthropic-ai/claude-code-win32-x64",
                "@anthropic-ai/claude-code/node_modules/@anthropic-ai/claude-code-win32-x64",
            ] {
                native.push(modules.join(root));
            }
        }
        paths.extend(native.into_iter().filter(|d| d.is_dir()));
    }
    let mut seen = std::collections::HashSet::new();
    paths.retain(|path| std::env::join_paths([path]).is_ok() && seen.insert(path.clone()));
    std::env::join_paths(paths).unwrap_or_default()
}

// Keep the origin paired with the exact executable used at spawn time.
// A later version change must not relabel an existing terminal.
#[derive(Clone, Serialize)]
pub(crate) struct Launch {
    pub path: PathBuf,
    source: &'static str,
}

impl Engine {
    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
        }
    }

    pub fn executable(self) -> Result<PathBuf, String> {
        self.resolve_launch().map(|launch| launch.path)
    }

    pub(crate) fn resolve_launch(self) -> Result<Launch, String> {
        if let Some(path) = crate::versions::selected(self) {
            return Ok(Launch {
                path,
                source: "managed",
            });
        }
        Ok(Launch {
            path: self.system_executable()?,
            source: "local",
        })
    }

    pub fn system_executable(self) -> Result<PathBuf, String> {
        local::resolve(self, local::choice(self)?)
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
    // npm launchers need the Node runtime from the same installation.
    #[cfg(unix)]
    if let Some(bin) = executable
        .filter(|path| !crate::versions::managed(path))
        .and_then(|path| path.parent())
    {
        if bin.join("node").is_file() {
            paths.push(bin.to_owned());
        }
    }
    let system = system_path();
    paths.extend(std::env::split_paths(&system));
    set("PATH", &std::env::join_paths(paths).unwrap_or(system));
}

// No shell, no project-local executable lookup. Only forward the CLI's own
// configuration and the environment needed by the OS and the Node launcher.
pub fn command(path: PathBuf) -> Command {
    build_command(path, true)
}

// Linux CLI credentials can live in the current desktop's keyring. Keep
// session bus access out of isolated version probes.
#[cfg(target_os = "linux")]
pub fn desktop_session(mut set: impl FnMut(&str, &std::ffi::OsStr)) {
    for key in ["DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR"] {
        if let Some(value) = std::env::var_os(key) {
            set(key, &value);
        }
    }
}

fn build_command(path: PathBuf, _user_profile: bool) -> Command {
    #[cfg(windows)]
    let mut cmd = if path.extension().is_some_and(|ext| ext == "js") {
        // Launch npm entry points as Node arguments. Do not run .cmd, .ps1
        // or a command assembled from a workspace path.
        let mut node = Command::new(local::node_for(&path).unwrap_or_default());
        node.arg(&path);
        node
    } else {
        Command::new(&path)
    };
    #[cfg(not(windows))]
    let mut cmd = Command::new(&path);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd.env_clear();
    launch_environment(Some(&path), |k, v| {
        cmd.env(k, v);
    });
    for key in [
        "HOME",
        "USER",
        "LOGNAME",
        "LANG",
        "TZ",
        "LC_CTYPE",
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
    #[cfg(target_os = "linux")]
    if _user_profile {
        desktop_session(|key, value| {
            cmd.env(key, value);
        });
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
    let managed = crate::versions::selected(engine);
    let choice = local::choice(engine);
    let configured = choice.as_ref().ok().and_then(|v| v.as_ref()).cloned();
    let source = if managed.is_some() {
        "managed"
    } else if choice.is_err() {
        "invalid"
    } else if configured.is_some() {
        "custom"
    } else {
        "auto"
    };
    let path = managed.or_else(|| choice.and_then(|v| local::resolve(engine, v)).ok());
    let candidates = if probe.unwrap_or(true) {
        tokio::task::spawn_blocking(move || local::candidates(engine))
            .await
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let version = match path.as_ref() {
        Some(exe) if probe.unwrap_or(true) => probe_version(exe).await,
        _ => None,
    };
    serde_json::json!({"engine":engine,"installed":path.is_some(),"path":path.unwrap_or_default(),"version":version,"source":source,"configured":configured,"candidates":candidates})
}

pub async fn probe_version(exe: &std::path::Path) -> Option<String> {
    probe_with_timeout(exe, Duration::from_secs(4)).await
}

pub async fn probe_with_timeout(exe: &std::path::Path, deadline: Duration) -> Option<String> {
    static PROBES: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(6);
    let _permit = PROBES.try_acquire().ok()?;
    let mut version = None;
    let home = tempfile::tempdir().ok()?;
    let mut cmd = build_command(exe.to_owned(), false);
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

#[cfg(test)]
#[tokio::test]
#[ignore = "requires both local CLI executables, probes only their versions"]
async fn desktop_local_tools() {
    for engine in [Engine::Codex, Engine::Claude] {
        let info = cli_info(engine, Some(true)).await;
        let candidates = info["candidates"].as_array().unwrap();
        assert_eq!(candidates.first(), Some(&info["path"]));
        assert!(info["version"]
            .as_str()
            .is_some_and(|v| local::matches_engine(engine, v)));
        println!(
            "{engine:?} detected {} installation(s), selected {} {}",
            candidates.len(),
            info["path"],
            info["version"]
        );
    }
}
