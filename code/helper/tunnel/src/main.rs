//! Dedicated macOS XPC-activated service. A single live socket owns all
//! state. No global PID registry or recovery file can target a newer session.
mod activation;
mod dns;
mod engine;
mod system;

use dns::Dns;
use engine::Engine;
use std::{
    io::{self, Read, Write},
    os::{fd::AsRawFd, unix::net::UnixStream},
    time::{Duration, Instant, SystemTime},
};
use titora_tunnel::*;

#[derive(Debug, PartialEq)]
enum Refusal {
    Released,
    Failed,
    Conflict,
    Proxy,
    Prepare,
    Launch,
    Routes,
    Dns,
    Files,
    Cleanup,
}

fn idle(fd: i32) -> bool {
    let mut item = libc::pollfd {
        fd,
        events: libc::POLLIN,
        revents: 0,
    };
    // SAFETY: poll accesses one initialized pollfd for the duration of the call.
    unsafe { libc::poll(&mut item, 1, 0) == 0 }
}

fn console_owner(uid: u32) -> bool {
    use std::os::unix::fs::MetadataExt;
    uid != 0 && std::fs::metadata("/dev/console").is_ok_and(|m| m.uid() == uid)
}

fn read_frame(socket: &mut UnixStream, budget: Duration) -> Option<[u8; LEN]> {
    socket.set_nonblocking(false).ok()?;
    socket
        .set_write_timeout(Some(Duration::from_secs(1)))
        .ok()?;
    let deadline = Instant::now() + budget;
    let mut request = [0; LEN];
    let mut offset = 0;
    while offset < LEN {
        socket
            .set_read_timeout(Some(deadline.checked_duration_since(Instant::now())?))
            .ok()?;
        let count = socket.read(&mut request[offset..]).ok()?;
        if count == 0 {
            return None;
        }
        offset += count;
    }
    Some(request)
}

trait Route {
    fn running(&mut self) -> bool;
    fn changed(&mut self, wake: bool, owner: u32) -> Option<bool>;
    fn finish(self) -> bool;
}

struct Active {
    dns: Dns,
    engine: Engine,
}
impl Route for Active {
    fn running(&mut self) -> bool {
        self.engine.running()
    }

    fn changed(&mut self, wake: bool, owner: u32) -> Option<bool> {
        // Fast user switching must not carry the old user's route forward.
        if !console_owner(owner) || !system::available() {
            return None;
        }
        let changed = self.dns.changed()? || wake;
        if changed && !self.engine.routed() {
            return None;
        }
        Some(changed)
    }

    fn finish(self) -> bool {
        // Both actions are required even when DNS read-back fails.
        let restored = self.dns.release();
        self.engine.stop() && restored
    }
}

fn session(
    owner: u32,
    socket: &mut UnixStream,
    active: &mut impl Route,
    lease_timeout: Duration,
) -> Option<()> {
    socket.write_all(&[READY]).ok()?;
    let mut last = Instant::now();
    let mut wall = SystemTime::now();
    let mut cmd = [0];
    while active.running() {
        let remaining = lease_timeout.checked_sub(last.elapsed())?;
        socket
            .set_read_timeout(Some(remaining.min(Duration::from_secs(1))))
            .ok()?;
        match socket.read(&mut cmd) {
            Ok(1) if cmd[0] == STOP => return Some(()),
            Ok(1) if cmd[0] == PING && last.elapsed() < lease_timeout => {
                let wake = wall.elapsed().map_or(true, |t| t > Duration::from_secs(12));
                let changed = active.changed(wake, owner)?;
                socket
                    .write_all(&[if changed { CHANGED } else { READY }])
                    .ok()?;
                last = Instant::now();
                wall = SystemTime::now();
            }
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::WouldBlock
                        | io::ErrorKind::TimedOut
                        | io::ErrorKind::Interrupted
                ) => {}
            _ => return None,
        }
    }
    None
}

fn run_route(owner: u32, socket: &mut UnixStream, mut active: impl Route) -> Result<(), Refusal> {
    let clean = session(owner, socket, &mut active, Duration::from_secs(25)).is_some();
    match (active.finish(), clean) {
        (false, _) => Err(Refusal::Cleanup),
        (true, false) => Err(Refusal::Released),
        (true, true) => Ok(()),
    }
}

fn serve(owner: u32, socket: &mut UnixStream) -> Result<(), Refusal> {
    let frame = read_frame(socket, Duration::from_secs(2)).ok_or(Refusal::Failed)?;
    let fd = socket.as_raw_fd();
    let current = || console_owner(owner) && idle(fd);
    if !current() {
        return Err(Refusal::Failed);
    }
    if frame == HEALTH {
        return socket.write_all(&[READY]).map_err(|_| Refusal::Failed);
    }
    if !system::available() {
        return Err(Refusal::Proxy);
    }
    if let Some(port) = system_port(&frame) {
        if !engine::available() {
            return Err(Refusal::Conflict);
        }
        let proxy = system::Proxy::install(port, current)?;
        return run_route(owner, socket, proxy);
    }
    let (port, password) = decode(&frame).ok_or(Refusal::Failed)?;
    let engine = Engine::start(port, password, current)?;
    // The user, the client and other network software can change during launch.
    if !current() || !system::available() {
        return Err(if engine.stop() {
            Refusal::Conflict
        } else {
            Refusal::Cleanup
        });
    }
    let Some(dns) = Dns::install() else {
        return Err(if engine.stop() && Dns::absent() {
            Refusal::Dns
        } else {
            Refusal::Cleanup
        });
    };
    let active = Active { dns, engine };
    if !current() || !system::available() {
        return Err(if active.finish() {
            Refusal::Conflict
        } else {
            Refusal::Cleanup
        });
    }
    run_route(owner, socket, active)
}

fn main() {
    if trust::service().is_none() {
        std::process::exit(1);
    }
    if let Some(build) = option_env!("TT_SERVICE_BUILD") {
        activation::run(SERVICE, build, |uid, socket| match serve(uid, socket) {
            Ok(()) => STOPPED,
            Err(Refusal::Released) => RELEASED,
            Err(Refusal::Conflict) => CONFLICT,
            Err(Refusal::Proxy) => PROXY_BUSY,
            Err(Refusal::Prepare) => PREPARE_FAILED,
            Err(Refusal::Launch) => LAUNCH_FAILED,
            Err(Refusal::Routes) => ROUTES_FAILED,
            Err(Refusal::Dns) => DNS_FAILED,
            Err(Refusal::Files) => FILES_FAILED,
            Err(Refusal::Cleanup) => CLEANUP_UNKNOWN,
            Err(Refusal::Failed) => FAILURE,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    struct Fake {
        exits: Arc<AtomicUsize>,
        alive: bool,
        restored: bool,
        change: Option<bool>,
    }
    impl Route for Fake {
        fn running(&mut self) -> bool {
            self.alive
        }
        fn changed(&mut self, _: bool, _: u32) -> Option<bool> {
            self.change
        }
        fn finish(self) -> bool {
            self.exits.fetch_add(1, Ordering::SeqCst);
            self.restored
        }
    }
    #[test]
    fn incomplete_handshake_has_one_deadline_for_the_entire_frame() {
        let (mut client, mut server) = UnixStream::pair().unwrap();
        let frame = request(8080, "1234567890abcdef1234567890abcdef").unwrap();
        client.write_all(&frame[..LEN - 1]).unwrap();
        let start = Instant::now();
        assert!(read_frame(&mut server, Duration::from_millis(60)).is_none());
        assert!(start.elapsed() < Duration::from_secs(2));
        let (mut client, mut server) = UnixStream::pair().unwrap();
        client.write_all(&frame).unwrap();
        assert_eq!(read_frame(&mut server, Duration::from_secs(1)), Some(frame));
    }

    #[test]
    fn idle_owner_expires() {
        let (mut client, mut server) = UnixStream::pair().unwrap();
        let exits = Arc::new(AtomicUsize::new(0));
        let mut route = Fake {
            exits: exits.clone(),
            alive: true,
            restored: true,
            change: Some(false),
        };
        client.write_all(&[PING]).unwrap();
        let start = Instant::now();
        assert!(session(501, &mut server, &mut route, Duration::from_millis(80)).is_none());
        assert!(start.elapsed() >= Duration::from_millis(80));
        assert!(start.elapsed() < Duration::from_secs(2));
        assert!(route.finish());
        assert_eq!(exits.load(Ordering::SeqCst), 1);
        let mut reply = [0; 2];
        client.read_exact(&mut reply).unwrap();
        assert_eq!(reply, [READY, READY]);
    }

    fn exercise(
        input: &[u8],
        alive: bool,
        restored: bool,
        change: Option<bool>,
        expected: &[u8],
    ) -> bool {
        let (mut client, mut server) = UnixStream::pair().unwrap();
        client.write_all(input).unwrap();
        client.shutdown(std::net::Shutdown::Write).unwrap();
        let exits = Arc::new(AtomicUsize::new(0));
        let ok = run_route(
            501,
            &mut server,
            Fake {
                exits: exits.clone(),
                alive,
                restored,
                change,
            },
        );
        drop(server);
        let mut got = vec![];
        client.read_to_end(&mut got).unwrap();
        assert_eq!(got, expected);
        assert_eq!(exits.load(Ordering::SeqCst), 1);
        if let Err(reason) = &ok {
            assert_eq!(
                *reason,
                if restored {
                    Refusal::Released
                } else {
                    Refusal::Cleanup
                }
            );
        }
        ok.is_ok()
    }
    #[test]
    fn release_checks_cleanup_and_preserves_network_change_signal() {
        assert!(exercise(b"?-", true, true, Some(true), b"+~"));
        assert!(exercise(b"?-", true, true, Some(false), b"++"));
        assert!(!exercise(b"-", true, false, None, b"+"));
    }
    #[test]
    fn child_death_eof_bad_frame_and_lost_dns_release_once() {
        assert!(!exercise(b"", false, true, None, b"+"));
        assert!(!exercise(b"", true, true, None, b"+"));
        assert!(!exercise(b"X", true, true, None, b"+"));
        assert!(!exercise(b"?", true, true, None, b"+"));
    }
}
