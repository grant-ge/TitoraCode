use super::{Attempt, Outcome, FAILED};
use std::{fs, os::unix::fs::PermissionsExt, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, BufReader},
    net::UnixListener,
    process::Command,
};

// Only the dedicated "claude auth login" child sees this launcher. The
// private socket carries the initial URL, never the browser callback.
const OPENER: &str = r#"#!/bin/sh
for url do
  case "$url" in
    https://*|http://*) printf '%s\n' "$url" | /usr/bin/nc -w 3 -U "$TITORA_OPEN_SOCKET"; exit $? ;;
  esac
done
exit 1
"#;

pub(super) struct Bridge {
    socket: UnixListener,
    _dir: tempfile::TempDir,
}

impl Bridge {
    pub fn prepare(cmd: &mut Command) -> Outcome<Self> {
        let dir = tempfile::Builder::new()
            .prefix("titora-login-")
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in("/private/tmp")
            .map_err(|_| FAILED)?;
        let opener = dir.path().join("open");
        let path = dir.path().join("request");
        let socket = UnixListener::bind(&path).map_err(|_| FAILED)?;
        fs::write(&opener, OPENER).map_err(|_| FAILED)?;
        fs::set_permissions(&opener, fs::Permissions::from_mode(0o700)).map_err(|_| FAILED)?;
        let paths = cmd
            .as_std()
            .get_envs()
            .find_map(|(k, v)| (k == "PATH").then_some(v).flatten())
            .ok_or(FAILED)?;
        let path_env = std::env::join_paths(
            std::iter::once(dir.path().to_path_buf()).chain(std::env::split_paths(paths)),
        )
        .map_err(|_| FAILED)?;
        cmd.args(["auth", "login"])
            .env("BROWSER", opener)
            .env("PATH", path_env)
            .env("TITORA_OPEN_SOCKET", path)
            .stdout(Stdio::null());
        Ok(Self { socket, _dir: dir })
    }

    pub async fn address(&self, job: &Attempt) -> Outcome<String> {
        let (stream, _) = tokio::select! {
            pair = self.socket.accept() => pair.map_err(|_|FAILED)?,
            _ = complete(job) => return Err(FAILED.into()),
        };
        let mut line = String::new();
        BufReader::new(stream.take(16385))
            .read_line(&mut line)
            .await
            .map_err(|_| FAILED)?;
        if !line.ends_with('\n') {
            return Err(FAILED.into());
        }
        line.pop();
        Ok(line)
    }
}

// Poll only during an interactive login. The owner keeps the child handle
// available for synchronous shutdown even when the runtime is exiting.
pub(super) async fn complete(job: &Attempt) -> Outcome {
    loop {
        let status = job
            .child
            .lock()
            .unwrap()
            .as_mut()
            .ok_or(FAILED)?
            .try_wait()
            .map_err(|_| FAILED)?;
        if let Some(status) = status {
            return status.success().then_some(()).ok_or_else(|| FAILED.into());
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}
