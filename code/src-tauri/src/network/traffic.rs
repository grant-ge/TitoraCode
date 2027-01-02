//! One authenticated, loopback-only Mihomo stream per visible active core.
//! Pull from the renderer so a slow or reloading page never accumulates events.
use super::{Core, Host};
use http_body_util::{BodyExt, Full};
use hyper::{body::Bytes, client::conn::http1, Request};
use hyper_util::rt::TokioIo;
use serde::{Deserialize, Serialize};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    net::TcpStream,
    sync::{mpsc, oneshot},
    time::{timeout, timeout_at, Instant},
};

#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub(crate) struct Rate {
    up: u64,
    down: u64,
}

type Reply = oneshot::Sender<Rate>;
#[derive(Default)]
pub(super) struct Meter(Mutex<Option<mpsc::Sender<Reply>>>);

impl Meter {
    fn next(&self, core: &Core) -> Option<oneshot::Receiver<Rate>> {
        let mut slot = self.0.lock().unwrap();
        if slot.as_ref().is_none_or(|tx| tx.is_closed()) {
            let request = core.request("/traffic", None).ok()?;
            let port = core.control;
            let (tx, rx) = mpsc::channel(1);
            *slot = Some(tx);
            // No Arc<Core> crosses this boundary. Closing the controller or
            // replacing the core must not prolong the proxy process.
            tokio::spawn(stream(port, request, rx));
        }
        let (send, receive) = oneshot::channel();
        slot.as_ref()?.try_send(send).ok()?;
        Some(receive)
    }
}

#[tauri::command]
pub async fn network_traffic(host: Host<'_>, version: u64) -> Result<Option<Rate>, ()> {
    Ok(sample(&host, version).await)
}

async fn sample(host: &super::Network, version: u64) -> Option<Rate> {
    let (owner, sample) = {
        let data = host.data.lock().unwrap();
        if data.version != version || data.stage.is_some() || data.power.paused() {
            return None;
        }
        let core = &data.live.as_ref()?.core;
        (Arc::downgrade(core), core.traffic.next(core)?)
    };
    let value = timeout(Duration::from_secs(4), sample).await.ok()?.ok()?;
    let data = host.data.lock().unwrap();
    let core = &data.live.as_ref()?.core;
    (data.version == version
        && !data.power.paused()
        && data.stage.is_none()
        && owner.ptr_eq(&Arc::downgrade(core)))
    .then_some(value)
}

const DEADLINE: Duration = Duration::from_secs(3);
const MAX_LINE: usize = 512;

async fn stream(
    port: u16,
    request: Request<Full<Bytes>>,
    mut requests: mpsc::Receiver<Reply>,
) -> Option<()> {
    let mut deadline = Instant::now() + DEADLINE;
    let connect = async {
        let socket = TcpStream::connect(("127.0.0.1", port)).await.ok()?;
        http1::handshake(TokioIo::new(socket)).await.ok()
    };
    let (mut tx, connection) = timeout_at(deadline, connect).await.ok()??;
    let read = async {
        let response = timeout_at(deadline, tx.send_request(request))
            .await
            .ok()?
            .ok()?;
        if !response.status().is_success() {
            return None;
        }
        let mut body = response.into_body();
        let mut line = Vec::new();
        let mut idle = 0;
        loop {
            let frame = timeout_at(deadline, body.frame()).await.ok()??.ok()?;
            let bytes = frame.data_ref()?;
            for byte in bytes {
                if *byte != b'\n' {
                    if line.len() == MAX_LINE {
                        return None;
                    }
                    line.push(*byte);
                    continue;
                }
                let rate = serde_json::from_slice::<Rate>(&line).ok()?;
                line.clear();
                deadline = Instant::now() + DEADLINE;
                // Mihomo emits one line per second. Discard missed ticks and
                // close after two unobserved samples (hidden window or reload).
                match requests.try_recv() {
                    Ok(reply) => {
                        let _ = reply.send(rate);
                        idle = 0;
                    }
                    Err(mpsc::error::TryRecvError::Empty) if idle == 0 => idle += 1,
                    Err(_) => return None,
                }
            }
        }
    };
    tokio::pin!(read);
    tokio::select! {
        biased;
        result = &mut read => result,
        _ = connection => read.await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    async fn fixture(lines: &[&[u8]]) -> Option<Rate> {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let request = Request::get("/traffic")
            .header("host", "127.0.0.1")
            .body(Full::new(Bytes::new()))
            .unwrap();
        let (tx, rx) = mpsc::channel(1);
        let (reply, response) = oneshot::channel();
        tx.try_send(reply).unwrap();
        assert!(tx.try_send(oneshot::channel().0).is_err());
        let serve = async {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut data = [0; 1024];
            let n = socket.read(&mut data).await.unwrap();
            assert!(data[..n].starts_with(b"GET /traffic "));
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n")
                .await
                .unwrap();
            for part in lines {
                let mut chunk = format!("{:x}\r\n", part.len()).into_bytes();
                chunk.extend_from_slice(part);
                chunk.extend_from_slice(b"\r\n");
                socket.write_all(&chunk).await.unwrap();
            }
            // A complete response does not require the server to close the stream.
            if lines.len() > 1 {
                assert_eq!(socket.read(&mut data).await.unwrap(), 0);
            }
        };
        tokio::join!(stream(port, request, rx), serve);
        response.await.ok()
    }

    #[tokio::test]
    async fn partial_chunks_ignore_totals_and_close_after_two_idle_ticks() {
        let value = fixture(&[
            b"{\"up\":19,",
            b"\"down\":812,\"downTotal\":9123}\n{\"up\":1,\"down\":2}\n{\"up\":3,\"down\":4}\n",
        ])
        .await
        .unwrap();
        assert_eq!(
            serde_json::to_value(value).unwrap(),
            serde_json::json!({"up":19,"down":812})
        );
    }

    #[tokio::test]
    async fn bad_or_truncated_samples_do_not_report_zero() {
        for line in [
            &[b' '; MAX_LINE + 1][..],
            b"{\"up\":0,\"down\":0}",
            b"{\"up\":-1,\"down\":1}\n",
            b"{}\n",
        ] {
            assert!(fixture(&[line]).await.is_none());
        }
    }
}
