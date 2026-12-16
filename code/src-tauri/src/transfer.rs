//! Fixed HTTPS sources only. The caller builds the URL, enforces its
//! publisher policy and owns the private staging directory.
use crate::network::Environment;
use std::{fs::File, path::Path, process::Stdio, time::Duration};
use tokio::{process::Command, time::timeout};

pub fn tool(path: &str) -> Command {
    let mut c = Command::new(path);
    c.env_clear()
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    c
}

pub enum Source {
    Registry,
    GitHub,
}

pub async fn fetch(
    source: Source,
    env: &Environment,
    url: &str,
    out: &Path,
    limit: u64,
    seconds: u64,
) -> Result<(), String> {
    let mut cmd = tool("/usr/bin/curl");
    if let Some(proxy) = &env.address {
        cmd.env("https_proxy", proxy);
    }
    // GitHub release assets redirect to a time-limited HTTPS URL. Registry
    // artifacts must still match their canonical URL without any redirect.
    cmd.args([
        "-q",
        "--silent",
        "--fail",
        "--globoff",
        "--proto",
        "=https",
        "--connect-timeout",
        "10",
        "--max-time",
        &seconds.to_string(),
        "--speed-time",
        "25",
        "--speed-limit",
        "1024",
        "--max-filesize",
        &limit.to_string(),
        "--write-out",
        "%{stderr}%{response_code}",
    ]);
    if matches!(source, Source::GitHub) {
        cmd.args([
            "--user-agent",
            "TitoraCode",
            "--location",
            "--max-redirs",
            "3",
            "--proto-redir",
            "=https",
        ]);
    }
    let file = File::create_new(out).map_err(|_| "install_io")?;
    let child = cmd
        .arg(url)
        .stdout(file)
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "download_failed")?;
    let result = timeout(Duration::from_secs(seconds + 2), child.wait_with_output())
        .await
        .map_err(|_| "download_failed")?
        .map_err(|_| "download_failed")?;
    if result.status.code() == Some(23) {
        return Err("install_io".into());
    }
    if matches!(source, Source::GitHub) && result.stderr == b"404" {
        return Err("release_missing".into());
    }
    if !result.status.success()
        || result.stderr != b"200"
        || !(1..=limit).contains(&out.metadata().map_err(|_| "install_io")?.len())
    {
        return Err("download_failed".into());
    }
    Ok(())
}

// Observe only an active transfer. No UI timers or event per received chunk.
pub async fn observe<T>(
    path: &Path,
    download: impl std::future::Future<Output = T>,
    report: impl Fn(u64),
) -> T {
    tokio::pin!(download);
    let mut last = 0;
    loop {
        tokio::select! {
            result=&mut download=>return result,
            _=tokio::time::sleep(Duration::from_secs(1))=>{
                let bytes=path.metadata().map_or(0,|m|m.len());
                if bytes>last{report(bytes);last=bytes;}
            }
        }
    }
}
