//! Device routing is an explicit, ephemeral lease layered on a verified app
//! proxy. No persisted profile or recovery task can enable it on its own.
use super::{http, system::WebProxy, Network};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::{
    sync::{Arc, Mutex, Weak},
    time::Duration,
};
use tauri::AppHandle;
use titora_tunnel as wire;
use tokio::{
    sync::{oneshot, watch},
    time::{sleep, timeout},
};
use tokio_util::sync::CancellationToken;

const LOST: &str = "tunnel_lost";
const UNCONFIRMED: &str = "tunnel_cleanup";
const UNAVAILABLE: &str = "tunnel_unavailable";
type Result<T> = std::result::Result<T, String>;

#[derive(Default)]
enum State {
    #[default]
    Off,
    Starting,
    Live {
        stop: Option<oneshot::Sender<()>>,
        done: watch::Receiver<bool>,
        fault: Option<String>,
    },
    Failed(String),
}

#[derive(Default)]
pub struct Tunnel(Mutex<State>, AtomicBool);

impl Tunnel {
    pub fn has_lease(&self) -> bool {
        matches!(*self.0.lock().unwrap(), State::Live { .. })
    }

    pub(super) fn mutable_service(&self) -> bool {
        match &*self.0.lock().unwrap() {
            State::Off => true,
            State::Failed(err) => err != UNCONFIRMED,
            _ => false,
        }
    }

    fn begin_start(&self, system: bool) -> Result<()> {
        let mut state = self.0.lock().unwrap();
        match &*state {
            State::Failed(err) if err == UNCONFIRMED => return Err(err.clone()),
            State::Off | State::Failed(_) => {}
            _ => return Err("network_busy".into()),
        }
        self.1.store(system, Ordering::Release);
        *state = State::Starting;
        Ok(())
    }

    pub fn system(&self) -> bool {
        self.1.load(Ordering::Acquire)
    }
    pub fn status(&self) -> Value {
        let state = self.0.lock().unwrap();
        let (phase, error) = match &*state {
            State::Off => ("off", ""),
            State::Starting => ("starting", ""),
            State::Live { stop: Some(_), .. } => ("on", ""),
            State::Live { stop: None, .. } => ("stopping", ""),
            State::Failed(err) => ("error", err.as_str()),
        };
        json!({"phase": phase, "error":error,"cleanupPending":error==UNCONFIRMED,"system": phase!="off" && self.system()})
    }

    pub fn shutdown(&self) {
        // Dropping the sender also closes the owner connection on runtime shutdown.
        *self.0.lock().unwrap() = State::Off;
    }

    // Only the tracker owns the socket. Dropping stop requests closure.
    // All callers join the same completion, even during an automatic fault.
    fn attach(&self) -> (oneshot::Receiver<()>, watch::Sender<bool>) {
        let (stop, rx) = oneshot::channel();
        let (tx, done) = watch::channel(false);
        *self.0.lock().unwrap() = State::Live {
            stop: Some(stop),
            done,
            fault: None,
        };
        (rx, tx)
    }

    fn begin_stop(
        &self,
        fault: Option<String>,
        lease: Option<&watch::Receiver<bool>>,
    ) -> Result<Option<watch::Receiver<bool>>> {
        let mut state = self.0.lock().unwrap();
        match &mut *state {
            State::Live {
                stop,
                done,
                fault: reason,
            } => {
                if lease.is_some_and(|id| !done.same_channel(id)) {
                    return Ok(None);
                }
                stop.take();
                if reason.is_none() {
                    *reason = fault;
                }
                Ok(Some(done.clone()))
            }
            State::Failed(err) if err == UNCONFIRMED => Err(err.clone()),
            State::Starting => Err("network_busy".into()),
            _ => Ok(None),
        }
    }

    fn finish(&self, lease: &watch::Receiver<bool>, clean: bool) {
        let mut state = self.0.lock().unwrap();
        if let State::Live { done, fault, .. } = &mut *state {
            if done.same_channel(lease) {
                *state = if clean {
                    fault.take().map_or(State::Off, State::Failed)
                } else {
                    State::Failed(UNCONFIRMED.into())
                };
            }
        }
    }

    #[cfg(target_os = "macos")]
    pub(super) fn suspend(&self) {
        let _ = self.begin_stop(None, None);
    }

    pub async fn interrupt(&self) {
        let _ = self.stop(Some(LOST.into())).await;
    }

    pub async fn release(&self) -> Result<()> {
        self.stop(None).await
    }

    async fn stop(&self, fault: Option<String>) -> Result<()> {
        let Some(mut done) = self.begin_stop(fault, None)? else {
            return Ok(());
        };
        if matches!(
            timeout(Duration::from_secs(9), done.changed()).await,
            Ok(Ok(()))
        ) && *done.borrow()
        {
            return Ok(());
        }
        self.finish(&done, false);
        Err(UNCONFIRMED.into())
    }
}

impl Network {
    fn verified(&self) -> Result<(u64, String)> {
        let d = self.data.lock().unwrap();
        if d.power.paused() {
            return Err("network_unavailable".into());
        }
        let live = d
            .live
            .as_ref()
            .filter(|v| v.core.running())
            .ok_or("network_unavailable")?;
        let ip = live.probe.as_ref().ok_or("verification_failed")?.ip.clone();
        Ok((d.version, ip))
    }

    async fn system_probe(&self, expected: &str, web: Option<&WebProxy>) -> Result<()> {
        if let Some(web) = web {
            return web.verify(expected).await;
        }
        #[cfg(debug_assertions)]
        if super::isolated() {
            let address = self.gateway.address().ok_or("network_unavailable")?;
            return http::verify(Some(&address), expected).await.map(|_| ());
        }
        http::verify(None, expected).await.map(|_| ())
    }

    pub(super) async fn start_tunnel(
        self: &Arc<Self>,
        app: &AppHandle,
        cancel: &CancellationToken,
        system: bool,
        recover_port: Option<u16>,
    ) -> Result<()> {
        let (version, ip) = self.verified()?;
        let frame = self
            .gateway
            .port()
            .and_then(|port| wire::request(port, self.gateway.password()))
            .ok_or("network_unavailable")?;
        self.tunnel.begin_start(system)?;
        self.publish(app);
        let connect = async {
            if cancel.is_cancelled() {
                return Err("cancelled".to_owned());
            }
            let web = if system {
                Some(tokio::select! {
                    _=cancel.cancelled()=>return Err("cancelled".into()),
                    result=WebProxy::start(self,&ip)=>result?,
                })
            } else {
                None
            };
            #[cfg(any(windows, target_os = "linux"))]
            let uplink = if system {
                None
            } else {
                tokio::select! {
                    _ = cancel.cancelled() => return Err("cancelled".into()),
                    result = self.stage_uplink(&ip) => result?,
                }
            };
            let frame = if let Some(proxy) = web.as_ref() {
                wire::system_request(proxy.port).ok_or(UNAVAILABLE)?
            } else {
                frame
            };
            #[cfg(any(windows, target_os = "linux"))]
            let mut stream = Transport::open(&frame, cancel, recover_port).await?;
            #[cfg(not(any(windows, target_os = "linux")))]
            let mut stream = {
                let _ = recover_port;
                Transport::open(&frame, cancel).await?
            };
            #[cfg(any(windows, target_os = "linux"))]
            if uplink.is_some() {
                self.swap_uplink(uplink);
            }
            let check = tokio::select! {
                _ = cancel.cancelled() => Err("cancelled".into()),
                result = self.system_probe(&ip,web.as_ref()) => result,
            };
            if let Err(error) = check.and_then(|_| {
                if cancel.is_cancelled() {
                    return Err("cancelled".into());
                }
                self.verified().map(|_| ())
            }) {
                stream.close().await?;
                return Err(error);
            }
            Ok((stream, web))
        };
        let (mut stream, web) = match connect.await {
            Ok(stream) => stream,
            Err(err) => {
                #[cfg(any(windows, target_os = "linux"))]
                self.swap_uplink(None);
                *self.tunnel.0.lock().unwrap() = if err == "cancelled" {
                    State::Off
                } else {
                    State::Failed(err.clone())
                };
                return Err(err);
            }
        };
        // Sleep can race the last verification. Serialize attachment with
        // the power transition and confirm teardown even in this narrow gap.
        let lease = {
            let d = self.data.lock().unwrap();
            (!d.power.paused() && !cancel.is_cancelled()).then(|| self.tunnel.attach())
        };
        let Some((rx, done)) = lease else {
            let closed = stream.close().await;
            #[cfg(any(windows, target_os = "linux"))]
            self.swap_uplink(None);
            *self.tunnel.0.lock().unwrap() = if closed.is_ok() {
                State::Off
            } else {
                State::Failed(UNCONFIRMED.into())
            };
            closed?;
            return Err("cancelled".into());
        };
        tauri::async_runtime::spawn(track(
            Arc::downgrade(self),
            app.clone(),
            stream,
            web,
            rx,
            done,
            version,
        ));
        Ok(())
    }
}

// Heartbeats are independent of the renderer, downloads, and selector work.
// A cancellation racing a ping can leave a response queued. close() drains it.
async fn track(
    owner: Weak<Network>,
    app: AppHandle,
    mut stream: Transport,
    web: Option<WebProxy>,
    mut stop: oneshot::Receiver<()>,
    done: watch::Sender<bool>,
    mut version: u64,
) {
    let mut changed = false;
    let error = loop {
        let tick = async {
            sleep(Duration::from_secs(5)).await;
            if web.as_ref().is_some_and(|p| !p.running()) {
                return Err(LOST.into());
            }
            changed |= stream.ping().await?;
            let net = owner.upgrade().ok_or(LOST)?;
            // Never hold the mutation lane over a public probe. In particular
            // a slow wake-up check must not prevent a user from disconnecting.
            let (next, ip) = {
                let Ok(_job) = net.work.begin(uuid::Uuid::new_v4()) else {
                    return Ok(());
                };
                net.verified()?
            };
            if changed || version != next {
                let result = net.system_probe(&ip, web.as_ref()).await;
                let Ok(_job) = net.work.begin(uuid::Uuid::new_v4()) else {
                    return Ok(());
                };
                if net.verified()? == (next, ip) {
                    result?;
                    changed = false;
                    version = next;
                }
            }
            Ok::<(), String>(())
        };
        tokio::select! {
            biased;
            _ = &mut stop => break None,
            result = tick => if let Err(err) = result {break Some(err);},
        }
    };
    let lease = done.subscribe();
    if let (Some(error), Some(net)) = (error, owner.upgrade()) {
        let _ = net.tunnel.begin_stop(Some(error), Some(&lease));
        net.publish(&app);
    }
    let clean = stream.close().await.is_ok();
    drop(web);
    if let Some(net) = owner.upgrade() {
        #[cfg(any(windows, target_os = "linux"))]
        net.swap_uplink(None);
        net.tunnel.finish(&lease, clean);
        done.send_replace(clean);
        net.publish(&app);
    }
}

#[cfg(any(windows, target_os = "linux"))]
#[path = "route_process.rs"]
pub(super) mod route_process;
#[cfg(any(windows, target_os = "linux"))]
use route_process::Transport;

#[cfg(target_os = "macos")]
struct Transport {
    socket: tokio::net::UnixStream,
    released: bool,
}

#[cfg(target_os = "macos")]
pub(super) async fn health() -> Result<()> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    timeout(Duration::from_secs(5), async {
        let mut socket = Transport::socket().await?;
        socket
            .write_all(&wire::HEALTH)
            .await
            .map_err(|_| UNAVAILABLE)?;
        // Wait for the final acknowledgement so an immediate start cannot
        // race with release of the service's single connection slot.
        let mut reply = [0; 2];
        socket
            .read_exact(&mut reply)
            .await
            .map_err(|_| UNAVAILABLE)?;
        if reply == [wire::READY, wire::STOPPED] {
            Ok(())
        } else {
            Err(UNAVAILABLE.into())
        }
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

#[cfg(target_os = "macos")]
impl Transport {
    fn new(socket: tokio::net::UnixStream) -> Self {
        Self {
            socket,
            released: false,
        }
    }

    async fn socket() -> Result<tokio::net::UnixStream> {
        #[cfg(debug_assertions)]
        if super::isolated() {
            return mock::connect();
        }
        let socket = tauri::async_runtime::spawn_blocking(super::service::connect)
            .await
            .map_err(|_| UNAVAILABLE)??;
        socket.set_nonblocking(true).map_err(|_| UNAVAILABLE)?;
        tokio::net::UnixStream::from_std(socket).map_err(|_| UNAVAILABLE.into())
    }

    async fn open(frame: &[u8; wire::LEN], cancel: &CancellationToken) -> Result<Self> {
        let socket = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err("cancelled".into()),
            result = timeout(Duration::from_secs(4), Self::socket()) => result.map_err(|_| UNAVAILABLE)??,
        };
        Self::request(socket, frame, cancel).await
    }

    // These replies mean that no lease remains. Unknown replies must still
    // block a new takeover until cleanup is confirmed.
    fn refusal(reply: u8) -> Option<&'static str> {
        Some(match reply {
            wire::CONFLICT => "tunnel_conflict",
            wire::FAILURE => "tunnel_failed",
            wire::PROXY_BUSY => "tunnel_proxy",
            wire::PREPARE_FAILED => "tunnel_prepare",
            wire::LAUNCH_FAILED => "tunnel_launch",
            wire::ROUTES_FAILED => "tunnel_routes",
            wire::DNS_FAILED => "tunnel_dns_setup",
            wire::FILES_FAILED => "tunnel_files",
            _ => return None,
        })
    }

    async fn request(
        mut socket: tokio::net::UnixStream,
        frame: &[u8; wire::LEN],
        cancel: &CancellationToken,
    ) -> Result<Self> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        if cancel.is_cancelled() {
            return Err("cancelled".into());
        }
        let start = async {
            socket.write_all(frame).await.map_err(|_| LOST)?;
            // Once a frame is sent, cancellation also needs a terminal reply.
            // STOP can race READY or cause the helper to abort before spawning.
            let reply = tokio::select! {
                biased;
                _ = cancel.cancelled() => {
                    let _ = socket.write_u8(wire::STOP).await;
                    let first = socket.read_u8().await.map_err(|_| UNCONFIRMED)?;
                    let last = if first == wire::READY {
                        socket.read_u8().await.map_err(|_| UNCONFIRMED)?
                    } else {
                        first
                    };
                    return Err(match last {
                        wire::STOPPED | wire::RELEASED => "cancelled",
                        code if Self::refusal(code).is_some() => "cancelled",
                        _ => UNCONFIRMED,
                    }.into());
                }
                result = socket.read_u8() => result.map_err(|_| UNCONFIRMED)?,
            };
            match reply {
                wire::READY => Ok(Self::new(socket)),
                code => Err(Self::refusal(code).unwrap_or(UNCONFIRMED).into()),
            }
        };
        timeout(Duration::from_secs(14), start)
            .await
            .map_err(|_| UNCONFIRMED)?
    }

    async fn ping(&mut self) -> Result<bool> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        timeout(Duration::from_secs(3), async {
            // Even after a failed write the peer may have queued a final reply.
            let sent = self.socket.write_u8(wire::PING).await.is_ok();
            match self.socket.read_u8().await.map_err(|_| LOST)? {
                wire::READY if sent => Ok(false),
                wire::CHANGED if sent => Ok(true),
                wire::RELEASED => {
                    self.released = true;
                    Err(LOST.into())
                }
                _ => Err(LOST.into()),
            }
        })
        .await
        .map_err(|_| LOST)?
    }

    async fn close(&mut self) -> Result<()> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        if self.released {
            return Ok(());
        }
        timeout(Duration::from_secs(7), async {
            let _ = self.socket.write_u8(wire::STOP).await;
            for _ in 0..2 {
                match self.socket.read_u8().await.map_err(|_| UNCONFIRMED)? {
                    wire::STOPPED | wire::RELEASED => return Ok(()),
                    wire::READY | wire::CHANGED => continue,
                    _ => break,
                }
            }
            Err(UNCONFIRMED.into())
        })
        .await
        .map_err(|_| UNCONFIRMED)?
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
struct Transport;
#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
impl Transport {
    async fn open(_: &[u8; wire::LEN], _: &CancellationToken) -> Result<Self> {
        Err(UNAVAILABLE.into())
    }
    async fn ping(&mut self) -> Result<bool> {
        Err(UNAVAILABLE.into())
    }
    async fn close(&mut self) -> Result<()> {
        Ok(())
    }
}

#[cfg(all(debug_assertions, target_os = "macos"))]
#[path = "../../tests/smoke/tunnel.rs"]
mod mock;

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::UnixStream,
    };

    #[test]
    fn uncertain_cleanup_blocks_both_modes_and_service_changes() {
        let service = Tunnel::default();
        *service.0.lock().unwrap() = State::Failed(UNCONFIRMED.into());
        for system in [false, true] {
            assert_eq!(service.begin_start(system).unwrap_err(), UNCONFIRMED);
        }
        assert!(!service.mutable_service());
        assert_eq!(service.status()["cleanupPending"], true);
        *service.0.lock().unwrap() = State::Failed("tunnel_conflict".into());
        service.begin_start(true).unwrap();
        assert!(service.begin_start(false).is_err());
    }

    #[tokio::test]
    async fn cancelled_handshake_does_not_send_a_request() {
        let (client, mut peer) = UnixStream::pair().unwrap();
        let cancel = CancellationToken::new();
        cancel.cancel();
        let result =
            Transport::request(client, &wire::system_request(7897).unwrap(), &cancel).await;
        assert_eq!(result.err().as_deref(), Some("cancelled"));
        assert_eq!(peer.read(&mut [0]).await.unwrap(), 0);
    }

    #[tokio::test]
    async fn cancellation_after_start_waits_for_cleanup() {
        for (reply, expected) in [
            (wire::STOPPED, "cancelled"),
            (wire::ROUTES_FAILED, "cancelled"),
            (wire::CLEANUP_UNKNOWN, UNCONFIRMED),
        ] {
            let (client, mut peer) = UnixStream::pair().unwrap();
            let cancel = CancellationToken::new();
            let frame = wire::system_request(7897).unwrap();
            let server = async {
                let mut sent = [0; wire::LEN];
                peer.read_exact(&mut sent).await.unwrap();
                assert_eq!(sent, frame);
                cancel.cancel();
                assert_eq!(peer.read_u8().await.unwrap(), wire::STOP);
                peer.write_all(&[wire::READY, reply]).await.unwrap();
            };
            let (result, ()) = tokio::join!(Transport::request(client, &frame, &cancel), server);
            assert_eq!(result.err().as_deref(), Some(expected));
        }
    }

    #[tokio::test]
    async fn conflict_is_retryable_but_unknown_reply_is_not() {
        for (reply, expected) in [
            (wire::CONFLICT, "tunnel_conflict"),
            (wire::FAILURE, "tunnel_failed"),
            (wire::PROXY_BUSY, "tunnel_proxy"),
            (wire::PREPARE_FAILED, "tunnel_prepare"),
            (wire::LAUNCH_FAILED, "tunnel_launch"),
            (wire::ROUTES_FAILED, "tunnel_routes"),
            (wire::DNS_FAILED, "tunnel_dns_setup"),
            (wire::FILES_FAILED, "tunnel_files"),
            (wire::CLEANUP_UNKNOWN, UNCONFIRMED),
            (0, UNCONFIRMED),
        ] {
            let (client, mut peer) = UnixStream::pair().unwrap();
            peer.write_u8(reply).await.unwrap();
            let result = Transport::request(
                client,
                &wire::system_request(7897).unwrap(),
                &CancellationToken::new(),
            )
            .await;
            assert_eq!(result.err().as_deref(), Some(expected));
        }
    }

    #[tokio::test]
    async fn external_change_with_confirmed_cleanup_is_not_a_stuck_lease() {
        let (client, mut peer) = UnixStream::pair().unwrap();
        peer.write_u8(wire::RELEASED).await.unwrap();
        drop(peer);
        let mut transport = Transport::new(client);
        assert!(transport.ping().await.is_err());
        assert!(transport.close().await.is_ok());
    }

    #[tokio::test]
    async fn release_requires_explicit_confirmation_even_after_inflight_ping() {
        for (reply, ok) in [
            (wire::STOPPED, true),
            (wire::FAILURE, false),
            (wire::READY, false),
        ] {
            let (client, mut service) = UnixStream::pair().unwrap();
            let reply_task = tokio::spawn(async move {
                service.write_u8(wire::CHANGED).await.unwrap();
                assert_eq!(service.read_u8().await.unwrap(), wire::STOP);
                service.write_u8(reply).await.unwrap();
            });
            assert_eq!(Transport::new(client).close().await.is_ok(), ok);
            reply_task.await.unwrap();
        }
    }

    #[tokio::test]
    async fn simultaneous_fault_and_disconnect_share_one_cleanup() {
        let service = Tunnel::default();
        let (stop, done) = service.attach();
        let tracker = async {
            let lease = service
                .begin_stop(Some(LOST.into()), Some(&done.subscribe()))
                .unwrap()
                .unwrap();
            assert!(stop.await.is_err());
            tokio::task::yield_now().await;
            assert_eq!(service.status()["phase"], "stopping");
            service.finish(&lease, true);
            done.send_replace(true);
        };
        let (_, a, b) = tokio::join!(tracker, service.release(), service.release());
        assert!(a.is_ok() && b.is_ok());
        assert_eq!(service.status()["error"], LOST);
    }

    #[tokio::test]
    async fn late_cleanup_cannot_overwrite_a_new_lease() {
        let service = Tunnel::default();
        let (_stop, old) = service.attach();
        let lease = service.begin_stop(None, None).unwrap().unwrap();
        service.finish(&lease, false);
        let (_stop, _done) = service.attach();
        service.finish(&old.subscribe(), true);
        assert!(service
            .begin_stop(Some(LOST.into()), Some(&lease))
            .unwrap()
            .is_none());
        assert_eq!(service.status()["phase"], "on");
    }

    #[tokio::test]
    async fn broken_socket_does_not_report_a_clean_release() {
        let (client, service) = UnixStream::pair().unwrap();
        drop(service);
        assert!(Transport::new(client).close().await.is_err());
        let service = Tunnel::default();
        drop(service.attach());
        assert!(service.release().await.is_err());
        assert_eq!(service.status()["phase"], "error");
        assert_eq!(service.release().await.unwrap_err(), UNCONFIRMED);
    }
}
