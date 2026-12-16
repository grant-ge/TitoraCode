use super::profile::MAX_SUB;
use std::{
    net::Ipv4Addr,
    process::Stdio,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout,
};

// The macOS system client uses the platform trust store. No shell, curlrc,
// inherited proxy or credentials in argv. Bound even a chunked response.
async fn fetch(
    url: &str,
    proxy: Option<&str>,
    limit: usize,
    follow: bool,
) -> Result<String, String> {
    let escape = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"");
    if url.chars().any(char::is_control) {
        return Err("invalid_address".into());
    }
    let mut settings = format!("url = \"{}\"\n", escape(url));
    if let Some(proxy) = proxy {
        settings.push_str(&format!("proxy = \"{}\"\n", escape(proxy)))
    }
    let mut cmd = Command::new("/usr/bin/curl");
    cmd.env_clear().kill_on_drop(true).args([
        "-q",
        "--silent",
        "--globoff",
        "--fail",
        "--proto",
        "=http,https",
        "--max-time",
        "12",
        "--connect-timeout",
        "5",
        "--user-agent",
        "mihomo/1.19.35",
        "--config",
        "-",
    ]);
    if follow {
        cmd.args(["--location", "--max-redirs", "3", "--proto-redir", "=https"]);
    }
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "request_failed")?;
    let work = async {
        child
            .stdin
            .take()
            .unwrap()
            .write_all(settings.as_bytes())
            .await
            .map_err(|_| "request_failed")?;
        let mut bytes = Vec::new();
        child
            .stdout
            .take()
            .unwrap()
            .take(limit as u64 + 1)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| "request_failed")?;
        if bytes.is_empty() || bytes.len() > limit || !child.wait().await.is_ok_and(|s| s.success())
        {
            return Err("request_failed".to_owned());
        }
        let text = String::from_utf8(bytes).map_err(|_| "request_failed")?;
        if text.trim().is_empty() {
            return Err("request_failed".into());
        }
        Ok(text)
    };
    timeout(Duration::from_secs(14), work)
        .await
        .map_err(|_| "request_failed")?
}

pub async fn download(url: &str) -> Result<String, String> {
    let parsed = url::Url::parse(url).map_err(|_| "invalid_address")?;
    if !matches!(parsed.scheme(), "http" | "https")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("invalid_address".into());
    }
    fetch(parsed.as_str(), None, MAX_SUB, true).await
}

#[derive(Clone)]
pub struct Probe {
    pub ip: String,
    pub latency: u64,
}
pub async fn verify(proxy: Option<&str>, expected: &str) -> Result<Probe, String> {
    let start = Instant::now();
    let target = if super::isolated() {
        "http://exit.test/ip"
    } else {
        "https://api.ipify.org"
    };
    let text = fetch(target, proxy, 128, false)
        .await
        .map_err(|_| "verification_failed")?;
    let ip = text
        .trim()
        .parse::<Ipv4Addr>()
        .map_err(|_| "verification_failed")?
        .to_string();
    if !expected.is_empty() && expected != ip {
        return Err("exit_mismatch".into());
    }
    Ok(Probe {
        ip,
        latency: start.elapsed().as_millis() as u64,
    })
}
