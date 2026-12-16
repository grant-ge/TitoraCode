use super::{Outcome, FAILED};
use serde_json::{json, Value};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{ChildStdin, ChildStdout},
};

const LIMIT: u64 = 256 * 1024;

// A private stdio client. Only account/login is used. No desktop command,
// workspace path or token is sent to the app server.
pub(super) struct Server {
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    login_id: String,
    remaining: u64,
}
impl Server {
    pub fn new(input: ChildStdin, output: ChildStdout) -> Self {
        Self {
            input,
            output: BufReader::new(output),
            login_id: String::new(),
            remaining: 2 * 1024 * 1024,
        }
    }

    async fn send(&mut self, data: Value) -> Outcome {
        self.input
            .write_all(format!("{data}\n").as_bytes())
            .await
            .map_err(|_| FAILED.into())
    }

    async fn next(&mut self) -> Outcome<Value> {
        let mut bytes = Vec::new();
        let n = (&mut self.output)
            .take(LIMIT)
            .read_until(b'\n', &mut bytes)
            .await
            .map_err(|_| FAILED)?;
        self.remaining = self.remaining.checked_sub(n as u64).ok_or(FAILED)?;
        if bytes.last() != Some(&b'\n') {
            return Err(FAILED.into());
        }
        serde_json::from_slice(&bytes).map_err(|_| FAILED.into())
    }

    async fn reply(&mut self, id: u64) -> Outcome<Value> {
        loop {
            let mut row = self.next().await?;
            if row["id"] == id && row.get("method").is_none() {
                if row.get("error").is_some() || !row["result"].is_object() {
                    return Err(FAILED.into());
                }
                return Ok(row["result"].take());
            }
        }
    }

    pub async fn start(&mut self) -> Outcome<String> {
        self.send(json!({"id":1,"method":"initialize","params":{
            "clientInfo":{"name":"titora_code","title":"TitoraCode","version":env!("CARGO_PKG_VERSION")}
        }})).await?;
        self.reply(1).await?;
        self.send(json!({"method":"initialized"})).await?;
        self.send(json!({"id":2,"method":"account/login/start","params":{"type":"chatgpt"}}))
            .await?;
        let result = self.reply(2).await?;
        if result["type"] != "chatgpt" {
            return Err(FAILED.into());
        }
        self.login_id = result["loginId"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 256)
            .ok_or(FAILED)?
            .to_owned();
        Ok(result["authUrl"].as_str().ok_or(FAILED)?.to_owned())
    }

    pub async fn complete(&mut self) -> Outcome {
        loop {
            let row = self.next().await?;
            if row["method"] == "account/login/completed"
                && row["params"]["loginId"] == self.login_id
            {
                return (row["params"]["success"] == true)
                    .then_some(())
                    .ok_or_else(|| FAILED.into());
            }
        }
    }
}
