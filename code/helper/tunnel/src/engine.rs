use super::{system, Refusal};
use serde_json::{json, Value};
use std::{
    fs::OpenOptions,
    io::{Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::Path,
    process::{Child, Command, Stdio},
    thread::sleep,
    time::{Duration, Instant},
};
use titora_tunnel::{trust, USER_CORE};

// Never execute a user-owned path as root. Validate exactly the bytes copied
// into the private runtime directory, including the release's timestamped signature.
fn copy_pinned(source: &Path, target: &Path, expected: &str) -> Option<()> {
    use ring::digest::{Context, SHA256};
    const LIMIT: u64 = 128 * 1024 * 1024;
    let mut input = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(source)
        .ok()?;
    let meta = input.metadata().ok()?;
    if !meta.is_file() || !(1..=LIMIT).contains(&meta.len()) {
        return None;
    }
    let mut output = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o500)
        .open(target)
        .ok()?;
    let mut digest = Context::new(&SHA256);
    let mut buf = [0u8; 65536];
    let mut remaining = meta.len();
    while remaining > 0 {
        let len = remaining.min(buf.len() as u64) as usize;
        input.read_exact(&mut buf[..len]).ok()?;
        output.write_all(&buf[..len]).ok()?;
        digest.update(&buf[..len]);
        remaining -= len as u64;
    }
    let hash = digest
        .finish()
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    (hash == expected).then_some(())
}

fn config(port: u16, password: &str) -> Value {
    // Only the user core parses subscriptions and exposes a controller. Its
    // outgoing connections must bypass our TUN to avoid recursive forwarding.
    json!({
        "mode": "rule", "log-level": "silent", "allow-lan": false, "ipv6": true,
        "profile": {"store-selected": false, "store-fake-ip": false},
        "tun": {"enable": true, "stack": "mixed", "auto-route": true, "strict-route": true,
            "inet6-address":["fdfe:dcba:9876::1/126"],"auto-detect-interface": true, "dns-hijack": ["any:53", "tcp://any:53"]},
        "dns": {"enable": true, "ipv6": true, "enhanced-mode": "redir-host",
            "nameserver": ["https://223.5.5.5/dns-query", "https://1.1.1.1/dns-query"]},
        "proxies": [{"name": "Workspace", "type":"socks5","udp":true, "server": "127.0.0.1",
            "port": port, "username": "titora", "password": password}],
        "rules": [
            format!("PROCESS-PATH,{USER_CORE},DIRECT"),
            "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve", "IP-CIDR,::1/128,DIRECT,no-resolve",
            "MATCH,Workspace","MATCH,REJECT"
        ]
    })
}

fn interface(output: &str) -> Option<&str> {
    output
        .lines()
        .find_map(|line| line.trim().strip_prefix("interface:"))
        .map(str::trim)
        .filter(|name| !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric()))
}

// Query the kernel only. The two addresses exercise both halves of IPv4.
#[derive(Debug, PartialEq)]
enum Lookup {
    Interface(String),
    Missing,
}

fn parsed_route(stdout: &str, stderr: &str) -> Option<Lookup> {
    if stderr.trim().is_empty() {
        return interface(stdout).map(|v| Lookup::Interface(v.to_owned()));
    }
    // On macOS an absent IPv6 route may return exit status zero.
    (stdout.trim().is_empty() && stderr.trim() == "route: writing to routing socket: not in table")
        .then_some(Lookup::Missing)
}

fn route(ip: &str) -> Option<Lookup> {
    let mut task = Command::new("/sbin/route")
        .env_clear()
        .args([
            "-n",
            "get",
            if ip.contains(':') { "-inet6" } else { "-inet" },
            ip,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .ok()?;
    let until = Instant::now() + Duration::from_millis(400);
    loop {
        match task.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return None,
            Ok(None) if Instant::now() < until => sleep(Duration::from_millis(15)),
            _ => {
                let _ = task.kill();
                let _ = task.wait();
                return None;
            }
        }
    }
    let mut text = String::new();
    task.stdout
        .take()?
        .take(4096)
        .read_to_string(&mut text)
        .ok()?;
    let mut error = String::new();
    task.stderr
        .take()?
        .take(4096)
        .read_to_string(&mut error)
        .ok()?;
    parsed_route(&text, &error)
}

const CHECKS: [&str; 4] = [
    "9.9.9.9",
    "208.67.222.222",
    "2606:4700:4700::1111",
    "2001:4860:4860::8888",
];
fn paths() -> Option<Vec<String>> {
    CHECKS
        .iter()
        .map(|ip| match route(ip)? {
            Lookup::Interface(name) => Some(name),
            Lookup::Missing => None,
        })
        .collect()
}

fn safe_path(index: usize, path: Option<Lookup>) -> bool {
    match path {
        Some(Lookup::Interface(name)) => !["utun", "tun", "tap", "ppp", "ipsec", "gif"]
            .iter()
            .any(|prefix| name.starts_with(prefix)),
        Some(Lookup::Missing) => index >= 2,
        None => false,
    }
}

pub(super) fn available() -> bool {
    CHECKS
        .iter()
        .enumerate()
        .all(|(i, ip)| safe_path(i, route(ip)))
}

fn tunnel(paths: &[String]) -> Option<&str> {
    let name = paths.first()?.as_str();
    let n = name.strip_prefix("utun")?;
    (n.parse::<u32>().is_ok() && paths.len() == CHECKS.len() && paths.iter().all(|s| s == name))
        .then_some(name)
}

pub struct Engine {
    child: Child,
    _dir: tempfile::TempDir,
    device: String,
}

impl Engine {
    fn prepare(port: u16, password: &str) -> Option<tempfile::TempDir> {
        let dir = tempfile::Builder::new()
            .prefix("titora-tun-")
            .permissions(std::os::unix::fs::PermissionsExt::from_mode(0o700))
            .tempdir_in("/private/var/run")
            .ok()?;
        let engine_path = dir.path().join("mihomo");
        copy_pinned(
            Path::new(USER_CORE),
            &engine_path,
            option_env!("TT_SIGNED_ENGINE_SHA256")?,
        )?;
        trust::engine(&engine_path)?;
        let path = dir.path().join("config.json");
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&path)
            .ok()?;
        file.write_all(config(port, password).to_string().as_bytes())
            .ok()?;
        drop(file);
        Some(dir)
    }

    pub fn start(port: u16, password: &str, current: impl Fn() -> bool) -> Result<Self, Refusal> {
        let dir = Self::prepare(port, password).ok_or(Refusal::Failed)?;
        let engine_path = dir.path().join("mihomo");
        let path = dir.path().join("config.json");
        // Re-check after the potentially slow copy, immediately before spawning.
        if !available() || !system::available() || !current() {
            return Err(Refusal::Conflict);
        }
        // Keep launchd's process group. A killed service cannot leave a
        // privileged tunnel child in a separate process group.
        let child = Command::new(&engine_path)
            .env_clear()
            .env("HOME", dir.path())
            .current_dir(dir.path())
            .arg("-d")
            .arg(dir.path())
            .arg("-f")
            .arg(&path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| Refusal::Failed)?;
        let mut engine = Self {
            child,
            _dir: dir,
            device: String::new(),
        };
        if std::fs::remove_file(&engine_path).is_ok() {
            let deadline = Instant::now() + Duration::from_secs(5);
            while Instant::now() < deadline && engine.running() && current() {
                if let Some(routes) = paths() {
                    if let Some(device) = tunnel(&routes) {
                        engine.device = device.to_owned();
                        if std::fs::remove_file(&path).is_ok() && current() {
                            return Ok(engine);
                        }
                        break;
                    }
                }
                sleep(Duration::from_millis(120));
            }
        }
        Err(if engine.stop() {
            Refusal::Failed
        } else {
            Refusal::Cleanup
        })
    }

    pub fn running(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
    pub fn routed(&self) -> bool {
        paths().is_some_and(|v| tunnel(&v) == Some(self.device.as_str()))
    }
    fn terminate(&mut self) -> bool {
        if !self.running() {
            return matches!(self.child.try_wait(), Ok(Some(_)));
        }
        // SAFETY: unreaped child owned exclusively by this service.
        unsafe {
            libc::kill(self.child.id() as i32, libc::SIGTERM);
        }
        for _ in 0..40 {
            if !self.running() {
                return matches!(self.child.try_wait(), Ok(Some(_)));
            }
            sleep(Duration::from_millis(50));
        }
        let _ = self.child.kill();
        for _ in 0..20 {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return true;
            }
            sleep(Duration::from_millis(50));
        }
        false
    }
    pub fn stop(mut self) -> bool {
        if !self.terminate() {
            return false;
        }
        if self.device.is_empty() {
            return available();
        }
        CHECKS.iter().enumerate().all(|(i, ip)| match route(ip) {
            Some(Lookup::Interface(name)) => name != self.device,
            Some(Lookup::Missing) => i >= 2,
            None => false,
        })
    }
}
impl Drop for Engine {
    fn drop(&mut self) {
        self.terminate();
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn pin_rejects_substitution_links_and_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("input");
        let link = dir.path().join("link");
        let target = dir.path().join("verified");
        std::fs::write(&path, b"abc").unwrap();
        std::os::unix::fs::symlink(&path, &link).unwrap();
        let hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(copy_pinned(&link, &target, hash).is_none());
        assert!(copy_pinned(&path, &target, hash).is_some());
        assert!(copy_pinned(&path, &target, hash).is_none());
        std::fs::write(&path, b"xyz").unwrap();
        assert!(copy_pinned(&path, &dir.path().join("mismatch"), hash).is_none());
    }

    use super::*;
    #[test]
    fn route_errors_are_not_proof_of_an_absent_ipv6_route() {
        let missing = || parsed_route("", "route: writing to routing socket: not in table\n");
        assert!(safe_path(2, missing()));
        assert!(!safe_path(0, missing()));
        assert!(!safe_path(3, parsed_route("", "operation denied")));
        assert!(!safe_path(2, parsed_route("", "")));
        assert!(safe_path(0, parsed_route("interface: en0", "")));
        for name in ["utun2", "ppp0", "ipsec0", "tun1", "tap0"] {
            assert!(!safe_path(0, Some(Lookup::Interface(name.into()))));
        }
    }

    #[test]
    fn refuses_partial_routes_and_unknown_interfaces() {
        assert_eq!(interface("  interface: utun13\n flags: 0"), Some("utun13"));
        assert!(interface("permission denied").is_none());
        assert!(tunnel(&["utun1".into(), "en0".into()]).is_none());
        assert!(tunnel(&["utun1".into(), "utun2".into()]).is_none());
        assert!(tunnel(&["utun7".into(), "utun7".into()]).is_none());
        assert!(tunnel(&vec!["utun7".into(); 4]).is_some());
    }
    #[test]
    fn privileged_config_is_closed_and_has_no_controller() {
        let cfg = config(52145, "sample");
        assert_eq!(cfg["proxies"][0]["server"], "127.0.0.1");
        assert_eq!(cfg["rules"][0], format!("PROCESS-PATH,{USER_CORE},DIRECT"));
        assert_eq!(cfg["proxies"][0]["udp"], true);
        assert_eq!(cfg["proxies"][0]["type"], "socks5");
        assert_eq!(cfg["dns"]["ipv6"], true);
        for k in [
            "external-controller",
            "mixed-port",
            "proxy-providers",
            "listeners",
            "external-ui",
        ] {
            assert!(cfg.get(k).is_none());
        }
        if let Ok(binary) = std::env::var("TITORA_TEST_MIHOMO") {
            let dir = tempfile::tempdir().unwrap();
            let file = dir.path().join("config.json");
            std::fs::write(&file, cfg.to_string()).unwrap();
            assert!(Command::new(binary)
                .args(["-t", "-d"])
                .arg(dir.path())
                .arg("-f")
                .arg(file)
                .status()
                .unwrap()
                .success());
        }
    }
}
