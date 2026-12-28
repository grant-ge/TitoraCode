//! Only run status commands at the user's request. No raw output, account
//! identifiers or proxy URLs cross the renderer boundary.
use super::{command, stop_group, Engine};
use crate::network::Environment;
use std::{path::Path, process::Stdio, sync::Arc, time::Duration};
use tokio::io::AsyncReadExt;

static CHECK: crate::lane::Lane = crate::lane::Lane::new("install_busy");
const LIMIT: u64 = 8192;

fn signed_in(engine: Engine, code: i32, out: &[u8], err: &[u8]) -> Option<bool> {
    match engine {
        Engine::Claude => {
            #[derive(serde::Deserialize)]
            struct Status {
                #[serde(rename = "loggedIn")]
                logged_in: bool,
            }
            let status = serde_json::from_slice::<Status>(out).ok()?;
            (code == i32::from(!status.logged_in)).then_some(status.logged_in)
        }
        Engine::Codex => {
            let line = if err.is_empty() { out } else { err };
            let line = std::str::from_utf8(line).ok()?.lines().last()?.trim();
            match code {
                0 if line.starts_with("Logged in") => Some(true),
                1 if line == "Not logged in" => Some(false),
                _ => None,
            }
        }
    }
}

async fn auth(engine: Engine, path: &Path, env: &Environment, dir: &Path) -> Option<bool> {
    let mut cmd = command(path.to_owned());
    cmd.args(match engine {
        Engine::Codex => &["login", "status"][..],
        Engine::Claude => &["auth", "status", "--json"][..],
    });
    cmd.current_dir(dir)
        .stderr(Stdio::piped())
        .env("DISABLE_AUTOUPDATER", "1")
        .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
    env.apply(|k, v| {
        cmd.env(k, v);
    });
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?.take(LIMIT);
    let mut stderr = child.stderr.take()?.take(LIMIT);
    let mut out = Vec::new();
    let mut err = Vec::new();
    let result = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::try_join!(
            stdout.read_to_end(&mut out),
            stderr.read_to_end(&mut err),
            child.wait()
        )
    })
    .await;
    match result {
        Ok(Ok((a, b, status))) if a < LIMIT as usize && b < LIMIT as usize => {
            signed_in(engine, status.code()?, &out, &err)
        }
        _ => {
            if let Some(pid) = child.id() {
                stop_group(pid);
            }
            let _ = child.kill().await;
            None
        }
    }
}

#[tauri::command]
pub async fn cli_diagnose(
    engine: Engine,
    network: tauri::State<'_, Arc<crate::Network>>,
) -> Result<serde_json::Value, String> {
    let _job = CHECK.begin_host()?;
    let env = network.environment()?;
    let path = engine.executable()?;
    let version = super::probe_version(&path)
        .await
        .filter(|v| super::local::matches_engine(engine, v))
        .ok_or("probe_failed")?;
    let dir = tempfile::tempdir().map_err(|_| "cli_config")?;
    let logged_in = auth(engine, &path, &env, dir.path()).await;
    if network.environment()?.version != env.version || engine.executable()? != path {
        return Err("environment_changed".into());
    }
    Ok(
        serde_json::json!({"version":version,"path":path,"loggedIn":logged_in,
        "networkVersion":env.version,"proxied":env.address.is_some(),"timeZone":env.regional.timezone()}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn auth_status_only_accepts_recognized_answers() {
        assert_eq!(
            signed_in(Engine::Codex, 0, b"", b"Logged in using ChatGPT\n"),
            Some(true)
        );
        assert_eq!(
            signed_in(Engine::Codex, 1, b"Not logged in", b""),
            Some(false)
        );
        assert_eq!(signed_in(Engine::Codex, 1, b"", b"network failed"), None);
        assert_eq!(
            signed_in(
                Engine::Claude,
                0,
                br#"{"loggedIn":true,"email":"private"}"#,
                b""
            ),
            Some(true)
        );
        assert_eq!(
            signed_in(Engine::Claude, 1, br#"{"loggedIn":false}"#, b""),
            Some(false)
        );
        assert_eq!(signed_in(Engine::Claude, 0, b"{}", b""), None);
    }
}
