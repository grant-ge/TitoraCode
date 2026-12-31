//! A small host mode with no WebView or async runtime. The app owns the only
//! writer of our stdin stream. EOF, including SIGKILL of the app, ends the core.
//! We also watch the core output pipe so a crash is visible to the app.
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

pub const FLAG: &str = "--supervise-mihomo";

fn write(path: PathBuf, bytes: &[u8]) -> Result<(), String> {
    let mut opts = fs::File::options();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.create_new(true)
        .write(true)
        .open(path)
        .and_then(|mut f| f.write_all(bytes))
        .map_err(|_| "storage_error".into())
}

#[cfg(unix)]
mod owner;
#[cfg(windows)]
mod windows;
#[cfg(unix)]
pub use owner::Supervisor;
#[cfg(windows)]
pub use windows::{watch, Supervisor};

#[cfg(not(any(unix, windows)))]
pub struct Supervisor;
#[cfg(not(any(unix, windows)))]
impl Supervisor {
    pub fn spawn(_: &Path, _: [&str; 3]) -> io::Result<Self> {
        Err(io::ErrorKind::Unsupported.into())
    }
    pub fn running(&self) -> bool {
        false
    }
}

fn copy_rules(binary: &Path, dir: &Path) -> Result<(), String> {
    let root = binary.parent().ok_or("rules_missing")?;
    let manifest: serde_json::Value =
        serde_json::from_str(super::core::MANIFEST).map_err(|_| "rules_missing")?;
    for name in ["geoip-cn.mrs", "geosite-cn.mrs"] {
        let expected = manifest[name].as_str().ok_or("rules_missing")?;
        let path = root.join(name);
        if !path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 4 * 1024 * 1024)
        {
            return Err("rules_missing".into());
        }
        let bytes = fs::read(path).map_err(|_| "rules_missing")?;
        let hash = ring::digest::digest(&ring::digest::SHA256, &bytes);
        let digest: String = hash.as_ref().iter().map(|b| format!("{b:02x}")).collect();
        if digest != expected {
            return Err("rules_missing".into());
        }
        write(dir.join(name), &bytes)?;
    }
    Ok(())
}

pub fn run() -> Result<(), String> {
    let binary = std::env::args_os().nth(2).ok_or("core_missing")?;
    super::core::check_binary(Path::new(&binary))?;
    let dir = tempfile::Builder::new()
        .prefix("titora-net-")
        .tempdir()
        .map_err(|_| "storage_error")?;
    let path = dir.path();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))
            .map_err(|_| "storage_error")?;
    }
    let mut pipe = io::stdin().lock();
    for file in ["config.json", "nodes.txt", "relay.txt"] {
        let mut header = [0; 4];
        pipe.read_exact(&mut header).map_err(|_| "cancelled")?;
        let len = u32::from_be_bytes(header) as usize;
        if len > super::profile::MAX_SUB || (len == 0 && file == "config.json") {
            return Err("invalid_snapshot".into());
        }
        if len > 0 {
            let mut bytes = vec![0; len];
            pipe.read_exact(&mut bytes).map_err(|_| "cancelled")?;
            if file == "config.json"
                && serde_json::from_slice::<serde_json::Value>(&bytes)
                    .is_ok_and(|v| v.get("rule-providers").is_some())
            {
                copy_rules(Path::new(&binary), path)?;
            }
            write(path.join(file), &bytes)?;
        }
    }
    drop(pipe);
    let mut command = Command::new(binary);
    command.env_clear();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command
            .creation_flags(0x08000000)
            .env(
                "SystemRoot",
                std::env::var_os("SystemRoot").ok_or("core_failed")?,
            )
            .env("TEMP", path)
            .env("TMP", path);
    }
    let mut core = command
        .env("HOME", path)
        .current_dir(path)
        .arg("-d")
        .arg(path)
        .arg("-f")
        .arg(path.join("config.json"))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "core_failed")?;
    watch(core.stdout.take().unwrap());
    let _ = core.kill();
    let _ = core.wait();
    Ok(())
}

#[cfg(unix)]
fn watch(mut output: std::process::ChildStdout) {
    use std::os::fd::AsRawFd;
    let poll_fd = |fd| libc::pollfd {
        fd,
        events: libc::POLLIN,
        revents: 0,
    };
    let mut fds = [poll_fd(libc::STDIN_FILENO), poll_fd(output.as_raw_fd())];
    let mut buf = [0; 4096];
    loop {
        // SAFETY: poll only accesses this live two-element array. Both pipe
        // descriptors stay open until watch returns.
        if unsafe { libc::poll(fds.as_mut_ptr(), 2, -1) } < 0 {
            if io::Error::last_os_error().kind() == io::ErrorKind::Interrupted {
                continue;
            }
            break;
        }
        if fds[0].revents != 0 || !matches!(output.read(&mut buf), Ok(1..)) {
            break;
        }
    }
}

// Never run a core unsupervised.
#[cfg(not(any(unix, windows)))]
fn watch(_: std::process::ChildStdout) {}
