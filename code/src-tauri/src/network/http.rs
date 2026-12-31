use super::{profile::MAX_SUB, region::Regional};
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

fn probe_error(code: Option<i32>) -> &'static str {
    match code {
        Some(5 | 6) => "tun_dns",
        Some(7) => "tun_connect",
        Some(28) => "tun_timeout",
        Some(35 | 51 | 60 | 77) => "tun_tls",
        Some(22) => "tun_http",
        _ => "tun_probe",
    }
}

// The system client uses the platform trust store. No shell, curlrc,
// inherited proxy or credentials in argv. Bound even a chunked response.
async fn fetch(
    url: &str,
    proxy: Option<&str>,
    limit: usize,
    follow: bool,
    tunnel: bool,
) -> Result<String, String> {
    let escape = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"");
    if url.chars().any(char::is_control) {
        return Err("invalid_address".into());
    }
    let mut settings = format!("url = \"{}\"\n", escape(url));
    if let Some(proxy) = proxy {
        settings.push_str(&format!("proxy = \"{}\"\n", escape(proxy)))
    }
    #[cfg(not(windows))]
    let mut cmd = Command::new("/usr/bin/curl");
    #[cfg(windows)]
    let mut cmd = Command::new(crate::system_binary("curl.exe").map_err(|_| "request_failed")?);
    cmd.env_clear();
    #[cfg(windows)]
    cmd.creation_flags(0x08000000).env(
        "SystemRoot",
        std::env::var_os("SystemRoot").ok_or("request_failed")?,
    );
    cmd.kill_on_drop(true).args([
        "-q",
        "--silent",
        "--globoff",
        "--fail",
        "--proto",
        "=http,https",
        "--max-time",
        "12",
        "--connect-timeout",
        if tunnel { "12" } else { "5" },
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
        if bytes.len() > limit {
            return Err("request_failed".to_owned());
        }
        let status = child.wait().await.map_err(|_| "request_failed")?;
        if tunnel && !status.success() {
            return Err(probe_error(status.code()).to_owned());
        }
        if bytes.is_empty() || !status.success() {
            return Err("request_failed".to_owned());
        }
        let text = String::from_utf8(bytes).map_err(|_| "request_failed")?;
        if text.trim().is_empty() {
            return Err("request_failed".into());
        }
        Ok(text)
    };
    timeout(Duration::from_secs(14), work).await.map_err(|_| {
        if tunnel {
            "tun_timeout"
        } else {
            "request_failed"
        }
    })?
}

pub async fn download(url: &str) -> Result<String, String> {
    let parsed = url::Url::parse(url).map_err(|_| "invalid_address")?;
    if !matches!(parsed.scheme(), "http" | "https")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("invalid_address".into());
    }
    fetch(parsed.as_str(), None, MAX_SUB, true, false).await
}

#[derive(Clone)]
pub struct Probe {
    pub regional: Regional,
    pub ip: String,
    pub latency: u64,
}
pub async fn verify(proxy: Option<&str>, expected: &str) -> Result<Probe, String> {
    verify_exit(
        proxy,
        expected,
        cfg!(any(windows, target_os = "linux")) && proxy.is_none(),
    )
    .await
}

pub(super) async fn verify_exit(
    proxy: Option<&str>,
    expected: &str,
    tunnel: bool,
) -> Result<Probe, String> {
    let start = Instant::now();
    let target = if super::isolated() {
        "http://exit.test/ip"
    } else {
        "https://api.ipify.org"
    };
    let invalid = if tunnel {
        "tun_probe"
    } else {
        "verification_failed"
    };
    let text = fetch(target, proxy, 128, false, tunnel)
        .await
        .map_err(|err| {
            if tunnel && err.starts_with("tun_") {
                err
            } else {
                invalid.to_owned()
            }
        })?;
    let ip = text
        .trim()
        .parse::<Ipv4Addr>()
        .map_err(|_| invalid)?
        .to_string();
    if !expected.is_empty() && expected != ip {
        return Err("exit_mismatch".into());
    }
    Ok(Probe {
        regional: Regional::System,
        ip,
        latency: start.elapsed().as_millis() as u64,
    })
}

// A diagnostic identity forces both checks through the same selected exit.
// Region discovery is opt-in and must never replace the independent IP check.
pub(super) async fn verify_route(
    proxy: &str,
    expected: &str,
    setting: &str,
) -> Result<Probe, String> {
    let lookup = async {
        if setting != "exit" {
            return None;
        }
        let url = if super::isolated() {
            "http://exit.test/region"
        } else {
            "https://get.geojs.io/v1/ip/geo.json"
        };
        timeout(
            Duration::from_secs(3),
            fetch(url, Some(proxy), 4096, false, false),
        )
        .await
        .ok()?
        .ok()
    };
    let (mut probe, location) = tokio::try_join!(verify(Some(proxy), expected), async {
        Ok::<_, String>(lookup.await)
    })?;
    #[cfg(any(windows, target_os = "linux"))]
    if setting == "exit" {
        let ip = probe.ip.clone();
        probe.regional =
            tokio::task::spawn_blocking(move || resolve_region("exit", &ip, location.as_deref()))
                .await
                .unwrap_or(Regional::Unresolved);
        return Ok(probe);
    }
    probe.regional = resolve_region(setting, &probe.ip, location.as_deref());
    Ok(probe)
}

fn resolve_region(setting: &str, expected: &str, response: Option<&str>) -> Regional {
    #[derive(serde::Deserialize)]
    struct Location {
        ip: String,
        timezone: String,
    }
    let zone = response
        .and_then(|text| serde_json::from_str::<Location>(text).ok())
        .filter(|data| data.ip == expected)
        .map(|data| data.timezone);
    Regional::resolve(setting, zone.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tunnel_diagnostics_keep_timeout_dns_tls_and_http_separate() {
        assert_eq!(probe_error(Some(28)), "tun_timeout");
        assert_eq!(probe_error(Some(6)), "tun_dns");
        assert_eq!(probe_error(Some(60)), "tun_tls");
        assert_eq!(probe_error(Some(22)), "tun_http");
        assert_eq!(probe_error(None), "tun_probe");
    }

    #[test]
    fn verify_exit_before_applying_location() {
        let ip = "192.0.2.5";
        let data = r#"{"ip":"192.0.2.5","timezone":"America/Los_Angeles","extra":1}"#;
        assert_eq!(resolve_region("exit", ip, Some(data)).id(), "usw");
        assert_eq!(
            resolve_region("exit", "192.0.2.6", Some(data)),
            Regional::Unresolved
        );
        assert_eq!(resolve_region("jp", ip, Some(data)).id(), "jp");
        assert_eq!(resolve_region("auto", ip, Some(data)), Regional::System);
        for value in [
            None,
            Some(""),
            Some("[]"),
            Some(r#"{"ip":"192.0.2.5","timezone":"../etc"}"#),
            Some(r#"{"ip":"192.0.2.5","timezone":"Asia/Tokyo","timezone":"Asia/Seoul"}"#),
            Some(r#"{"ip":"192.0.2.5","timezone":"Invalid/City"}"#),
        ] {
            assert_eq!(resolve_region("exit", ip, value), Regional::Unresolved);
        }
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    fn verified_exit_can_choose_a_tzdata_zone_without_guessing_locale() {
        let data = r#"{"ip":"192.0.2.5","timezone":"America/Chicago"}"#;
        let region = resolve_region("exit", "192.0.2.5", Some(data));
        assert_eq!(region.timezone(), "America/Chicago");
        assert_eq!(region.locale(), "");
        assert_eq!(region.key(true), "proxy:America/Chicago");
        let mut env = Vec::new();
        region.apply(|k, v| env.push((k.to_owned(), v.to_owned())));
        assert_eq!(env, vec![("TZ".to_owned(), "America/Chicago".to_owned())]);
        assert_eq!(
            resolve_region("exit", "192.0.2.6", Some(data)),
            Regional::Unresolved
        );
    }
}
