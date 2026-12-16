use super::store::Meta;
use crate::cli::{self, Engine};
use serde_json::Value;
use std::{
    process::Stdio,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    sync::watch,
};
use uuid::Uuid;

const MAX_EVENT: u64 = 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(600);

fn command(meta: &Meta) -> Result<tokio::process::Command, String> {
    #[cfg(debug_assertions)]
    let mut cmd = if std::env::var_os("TITORA_TAURI_SMOKE").is_some() {
        if let Ok(port) = std::env::var("TITORA_TEST_MODEL_PORT") {
            let port = port.parse::<u16>().map_err(|_| "invalid_fixture")?;
            let mut cmd = cli::command(meta.engine.executable()?);
            cmd.env(
                "CFFIXED_USER_HOME",
                std::env::var_os("HOME").ok_or("invalid_fixture")?,
            );
            if meta.engine == Engine::Claude {
                cmd.arg("--bare")
                    .env("ANTHROPIC_API_KEY", "local-fixture")
                    .env("ANTHROPIC_BASE_URL", format!("http://127.0.0.1:{port}"))
                    .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
            }
            cmd
        } else {
            let mut cmd = cli::command("/bin/sh".into());
            cmd.args([
                "-c",
                include_str!("../../tests/smoke/engine.sh"),
                meta.engine.name(),
            ]);
            cmd
        }
    } else {
        cli::command(meta.engine.executable()?)
    };
    #[cfg(not(debug_assertions))]
    let mut cmd = cli::command(meta.engine.executable()?);
    cmd.current_dir(&meta.cwd).stdin(Stdio::piped());
    match meta.engine {
        Engine::Claude => {
            cmd.args([
                "--print",
                "--output-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages",
                "--permission-mode",
                "dontAsk",
                "--tools",
                "Read,Glob,Grep",
                "--disable-slash-commands",
                "--strict-mcp-config",
                "--mcp-config",
                r#"{"mcpServers":{}}"#,
                "--setting-sources",
                "user",
            ]);
            if let Some(id) = meta.session() {
                cmd.arg("--resume").arg(id.to_string());
            }
        }
        Engine::Codex => {
            cmd.args([
                "exec",
                "--json",
                "--sandbox",
                "read-only",
                "--skip-git-repo-check",
            ]);
            if let Some(id) = meta.session() {
                cmd.arg("resume").arg(id.to_string());
            }
            cmd.arg("-");
        }
    }
    Ok(cmd)
}

#[derive(Default)]
struct Reply {
    session: Option<Uuid>,
    answer: String,
    partial: bool,
    complete: bool,
}
impl Reply {
    fn push(&mut self, engine: Engine, row: &Value) -> Result<(), String> {
        let kind = row["type"].as_str().unwrap_or_default();
        let session = match engine {
            Engine::Claude => row["session_id"].as_str(),
            Engine::Codex if kind == "thread.started" => row["thread_id"].as_str(),
            _ => None,
        };
        if let Some(id) = session {
            let id = id.parse().map_err(|_| "invalid_session")?;
            // Never silently move a resumed chat onto another CLI thread.
            if self.session.is_some_and(|expected| expected != id) {
                return Err("session_changed".into());
            }
            self.session = Some(id);
        }
        match (engine, kind) {
            (Engine::Claude, "stream_event") if row["event"]["delta"]["type"] == "text_delta" => {
                self.partial = true;
                self.answer
                    .push_str(row["event"]["delta"]["text"].as_str().unwrap_or_default());
            }
            (Engine::Claude, "assistant") => {
                if row.get("error").is_some_and(|v| !v.is_null()) {
                    return Err("claude_failed".into());
                }
                if !self.partial {
                    if let Some(parts) = row["message"]["content"].as_array() {
                        for p in parts.iter().filter(|p| p["type"] == "text") {
                            self.answer.push_str(p["text"].as_str().unwrap_or_default());
                        }
                    }
                }
                self.partial = false;
            }
            (Engine::Claude, "result") => {
                if row["is_error"] == true
                    || row["subtype"].as_str().is_some_and(|t| t != "success")
                {
                    return Err("claude_failed".into());
                }
                if self.answer.is_empty() {
                    self.answer
                        .push_str(row["result"].as_str().unwrap_or_default());
                }
                self.complete = true;
            }
            (Engine::Codex, "item.completed") if row["item"]["type"] == "agent_message" => {
                if !self.answer.is_empty() {
                    self.answer.push('\n')
                }
                self.answer
                    .push_str(row["item"]["text"].as_str().unwrap_or_default());
            }
            (Engine::Codex, "turn.completed") => self.complete = true,
            (Engine::Codex, "turn.failed") => return Err("codex_failed".into()),
            _ => {}
        }
        if self.answer.len() > MAX_EVENT as usize {
            return Err("output_too_large".into());
        }
        Ok(())
    }
}

pub async fn run(
    meta: &Meta,
    prompt: &str,
    env: crate::network::Environment,
    cancel: watch::Receiver<bool>,
    pid: &std::sync::Mutex<Option<u32>>,
    emit: impl Fn(&str) -> Result<(), String>,
) -> Result<(Uuid, String), String> {
    let mut cmd = command(meta)?;
    env.apply(|k, v| {
        cmd.env(k, v);
    });
    execute(cmd, meta, prompt, cancel, pid, emit, TIMEOUT).await
}

async fn execute(
    mut command: tokio::process::Command,
    meta: &Meta,
    prompt: &str,
    mut cancel: watch::Receiver<bool>,
    pid: &std::sync::Mutex<Option<u32>>,
    emit: impl Fn(&str) -> Result<(), String>,
    timeout: Duration,
) -> Result<(Uuid, String), String> {
    let mut child = {
        let mut active = pid.lock().unwrap();
        if *cancel.borrow() {
            return Err("cancelled".into());
        }
        let child = command.spawn().map_err(|_| "spawn_failed")?;
        *active = child.id();
        child
    };
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    let work = async {
        let write = async move {
            stdin
                .write_all(prompt.as_bytes())
                .await
                .map_err(|_| "stdin_failed".to_owned())?;
            stdin
                .shutdown()
                .await
                .map_err(|_| "stdin_failed".to_owned())
        };
        let read = async {
            let mut reply = Reply {
                session: meta.session(),
                ..Default::default()
            };
            let mut line = vec![];
            let mut total = 0;
            let mut sent = 0;
            let mut last = Instant::now();
            loop {
                line.clear();
                let n = (&mut stdout)
                    .take(MAX_EVENT + 1)
                    .read_until(b'\n', &mut line)
                    .await
                    .map_err(|_| "read_failed")?;
                if n == 0 {
                    break;
                }
                total += n;
                if n as u64 > MAX_EVENT || total > 16 * 1024 * 1024 {
                    return Err("output_too_large".to_owned());
                }
                let Ok(row) = serde_json::from_slice(&line) else {
                    continue;
                };
                reply.push(meta.engine, &row)?;
                if reply.answer.len() > sent
                    && (sent == 0 || last.elapsed() >= Duration::from_millis(32) || reply.complete)
                {
                    emit(&reply.answer[sent..])?;
                    last = Instant::now();
                    sent = reply.answer.len();
                }
            }
            if sent < reply.answer.len() {
                emit(&reply.answer[sent..])?
            }
            Ok(reply)
        };
        let (_, reply) = tokio::try_join!(write, read)?;
        let status = child.wait().await.map_err(|_| "wait_failed")?;
        if !status.success() || !reply.complete || reply.answer.is_empty() {
            return Err(if meta.engine == Engine::Claude {
                "claude_failed"
            } else {
                "codex_failed"
            }
            .to_owned());
        }
        Ok((reply.session.ok_or("session_missing")?, reply.answer))
    };
    let result = tokio::select! {
        biased;
        _=cancel.changed()=>Err("cancelled".to_owned()),
        _=tokio::time::sleep(timeout)=>Err("timeout".to_owned()),
        result=work=>result,
    };
    let active = pid.lock().unwrap().take();
    if child.id().is_some() {
        if let Some(pid) = active {
            cli::stop_group(pid)
        }
        let _ = child.kill().await;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[cfg(unix)]
    #[tokio::test]
    async fn timeout_reaps_a_stalled_process_group() {
        let dir = tempfile::tempdir().unwrap();
        let meta = super::super::store::Store(dir.path().join("chats"))
            .create(dir.path().to_owned(), Engine::Claude)
            .unwrap();
        let mut cmd = cli::command("/bin/sh".into());
        cmd.stdin(Stdio::piped())
            .current_dir(dir.path())
            .args(["-c", "echo $$ > pid; cat >/dev/null; sleep 60"]);
        let (_signal, rx) = watch::channel(false);
        let active = std::sync::Mutex::new(None);
        let result = execute(
            cmd,
            &meta,
            "prompt",
            rx,
            &active,
            |_| Ok(()),
            Duration::from_millis(500),
        )
        .await;
        assert_eq!(result.unwrap_err(), "timeout");
        assert!(active.lock().unwrap().is_none());
        let pid: i32 = std::fs::read_to_string(dir.path().join("pid"))
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
        assert_eq!(
            std::io::Error::last_os_error().raw_os_error(),
            Some(libc::ESRCH)
        );
    }

    #[test]
    fn rejects_cross_session_output_before_it_reaches_the_renderer() {
        let original = Uuid::new_v4();
        for (engine, row) in [
            (
                Engine::Claude,
                json!({"type":"result","session_id":Uuid::new_v4(),"result":"unexpected"}),
            ),
            (
                Engine::Codex,
                json!({"type":"thread.started","thread_id":Uuid::new_v4()}),
            ),
        ] {
            let mut reply = Reply {
                session: Some(original),
                ..Reply::default()
            };
            assert_eq!(reply.push(engine, &row).unwrap_err(), "session_changed");
            assert_eq!(reply.session, Some(original));
            assert!(reply.answer.is_empty());
        }
    }

    #[test]
    fn claude_deltas_are_not_duplicated_by_final_messages() {
        let mut reply = Reply::default();
        for row in [
            json!({"type":"stream_event","event":{"delta":{"type":"text_delta","text":"中文"}}}),
            json!({"type":"assistant","message":{"content":[{"type":"text","text":"中文"}]}}),
            json!({"type":"result","result":"中文","is_error":false}),
        ] {
            reply.push(Engine::Claude, &row).unwrap();
        }
        assert_eq!(reply.answer, "中文");
        assert!(reply.complete);
        assert!(reply
            .push(Engine::Codex, &json!({"type":"turn.failed"}))
            .is_err());
        assert!(reply
            .push(
                Engine::Codex,
                &json!({"type":"thread.started","thread_id":"--last"})
            )
            .is_err());
    }
}
