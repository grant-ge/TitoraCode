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
use titora_tunnel::{trust, ENGINE, USER_CORE};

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
fn route(ip: &str) -> Option<String> {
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
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let until = Instant::now() + Duration::from_millis(700);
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
    interface(&text).map(str::to_owned)
}

const CHECKS: [&str; 4] = [
    "9.9.9.9",
    "208.67.222.222",
    "2606:4700:4700::1111",
    "2001:4860:4860::8888",
];
fn paths() -> Option<Vec<String>> {
    CHECKS.iter().map(|ip| route(ip)).collect()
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
    pub fn start(port: u16, password: &str) -> Option<Self> {
        trust::engine(Path::new(ENGINE))?;
        if CHECKS
            .iter()
            .enumerate()
            .any(|(i, ip)| route(ip).map_or(i < 2, |s| s.starts_with("utun")))
        {
            return None;
        }
        let dir = tempfile::Builder::new()
            .prefix("titora-tun-")
            .permissions(std::os::unix::fs::PermissionsExt::from_mode(0o700))
            .tempdir_in("/private/var/run")
            .ok()?;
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
        // Keep launchd's process group. A killed service cannot leave a
        // privileged tunnel child in a separate process group.
        let child = Command::new(ENGINE)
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
            .ok()?;
        let mut engine = Self {
            child,
            _dir: dir,
            device: String::new(),
        };
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline && engine.running() {
            if let Some(routes) = paths() {
                if let Some(device) = tunnel(&routes) {
                    engine.device = device.to_owned();
                    std::fs::remove_file(path).ok()?;
                    return Some(engine);
                }
            }
            sleep(Duration::from_millis(120));
        }
        None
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
        self.terminate()
            && CHECKS
                .iter()
                .enumerate()
                .all(|(i, ip)| route(ip).map_or(i >= 2, |s| s != self.device))
    }
}
impl Drop for Engine {
    fn drop(&mut self) {
        self.terminate();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
