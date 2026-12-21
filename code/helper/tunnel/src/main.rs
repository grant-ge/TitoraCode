//! Dedicated macOS socket-activated service. A single live socket owns all
//! state. No global PID registry or recovery file can target a newer session.
mod dns;
mod engine;
mod system;

use dns::Dns;
use engine::Engine;
use std::{
    io::{self, Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::net::{UnixListener, UnixStream},
    },
    path::Path,
    time::{Duration, Instant, SystemTime},
};
use titora_tunnel::*;

fn activated() -> Option<UnixListener> {
    extern "C" {
        fn launch_activate_socket(
            name: *const libc::c_char,
            fds: *mut *mut i32,
            count: *mut usize,
        ) -> i32;
    }
    let mut fds = std::ptr::null_mut();
    let mut n = 0;
    // SAFETY: launchd allocates this array and transfers descriptor ownership.
    // We take the only descriptor and free the array before returning.
    unsafe {
        if libc::geteuid() != 0
            || libc::getppid() != 1
            || launch_activate_socket(c"Tunnel".as_ptr(), &mut fds, &mut n) != 0
            || fds.is_null()
        {
            return None;
        }
        let listener = (n == 1).then(|| UnixListener::from_raw_fd(*fds));
        libc::free(fds.cast());
        listener
    }
}

fn readable(fd: i32, ms: i32) -> bool {
    let mut item = libc::pollfd {
        fd,
        events: libc::POLLIN,
        revents: 0,
    };
    // SAFETY: poll accesses one initialized pollfd for the duration of the call.
    unsafe { libc::poll(&mut item, 1, ms) > 0 }
}

fn console_owner(fd: i32) -> bool {
    use std::os::unix::fs::MetadataExt;
    let (mut uid, mut gid) = (0, 0);
    // SAFETY: uid and gid are live, writable locals.
    let ok = unsafe { libc::getpeereid(fd, &mut uid, &mut gid) } == 0;
    ok && uid != 0 && std::fs::metadata("/dev/console").is_ok_and(|m| m.uid() == uid)
}

fn handshake(socket: &mut UnixStream) -> Option<[u8; LEN]> {
    if !console_owner(socket.as_raw_fd()) {
        return None;
    }
    trust::signed_peer(socket.as_raw_fd())?;
    read_frame(socket, Duration::from_secs(2))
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
    fn changed(&mut self, wake: bool, owner: i32) -> Option<bool>;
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

    fn changed(&mut self, wake: bool, owner: i32) -> Option<bool> {
        // Fast user switching must not carry the old user's route forward.
        if !console_owner(owner) {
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
    listener: &UnixListener,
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
        // Do not queue a takeover behind the current owner. A client that
        // already timed out must never unexpectedly take over later.
        if let Ok((mut other, _)) = listener.accept() {
            let _ = other.write_all(&[BUSY]);
        }
        match socket.read(&mut cmd) {
            Ok(1) if cmd[0] == STOP => return Some(()),
            Ok(1) if cmd[0] == PING && last.elapsed() < lease_timeout => {
                let wake = wall.elapsed().map_or(true, |t| t > Duration::from_secs(12));
                let changed = active.changed(wake, socket.as_raw_fd())?;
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

fn run_route(
    listener: &UnixListener,
    socket: &mut UnixStream,
    mut active: impl Route,
) -> Option<()> {
    let clean = session(listener, socket, &mut active, Duration::from_secs(25)).is_some();
    (active.finish() && clean).then_some(())
}

fn serve(listener: &UnixListener, socket: &mut UnixStream) -> Option<()> {
    let frame = handshake(socket)?;
    if frame == HEALTH {
        trust::engine(Path::new(ENGINE))?;
        socket.write_all(&[READY]).ok()?;
        return Some(());
    }
    if let Some(port) = system_port(&frame) {
        if readable(socket.as_raw_fd(), 0) {
            return None;
        }
        let proxy = system::Proxy::install(port)?;
        return run_route(listener, socket, proxy);
    }
    let (port, password) = decode(&frame)?;
    if readable(socket.as_raw_fd(), 0) {
        return None;
    }
    let engine = Engine::start(port, password)?;
    // Never install a DNS override for a vanished client or a missing route.
    if readable(socket.as_raw_fd(), 0) || !console_owner(socket.as_raw_fd()) {
        return None;
    }
    let dns = Dns::install()?;
    run_route(listener, socket, Active { dns, engine })
}

fn main() {
    if std::env::current_exe().ok().as_deref() != Some(Path::new(SERVICE)) {
        std::process::exit(1);
    }
    let Some(listener) = activated() else {
        std::process::exit(1)
    };
    if listener.set_nonblocking(true).is_err() {
        return;
    }
    while readable(listener.as_raw_fd(), 10000) {
        let Ok((mut socket, _)) = listener.accept() else {
            break;
        };
        let result = serve(&listener, &mut socket);
        let _ = socket.write_all(&[if result.is_some() { STOPPED } else { FAILURE }]);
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
        fn changed(&mut self, _: bool, _: i32) -> Option<bool> {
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
    fn idle_owner_expires_and_a_competing_socket_cannot_inherit_the_lease() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("lease");
        let listener = UnixListener::bind(&path).unwrap();
        listener.set_nonblocking(true).unwrap();
        let (mut client, mut server) = UnixStream::pair().unwrap();
        let mut competing = UnixStream::connect(&path).unwrap();
        competing
            .set_read_timeout(Some(Duration::from_secs(1)))
            .unwrap();
        let exits = Arc::new(AtomicUsize::new(0));
        let mut route = Fake {
            exits: exits.clone(),
            alive: true,
            restored: true,
            change: Some(false),
        };
        client.write_all(&[PING]).unwrap();
        let start = Instant::now();
        assert!(session(
            &listener,
            &mut server,
            &mut route,
            Duration::from_millis(80)
        )
        .is_none());
        assert!(start.elapsed() >= Duration::from_millis(80));
        assert!(start.elapsed() < Duration::from_secs(2));
        assert!(route.finish());
        assert_eq!(exits.load(Ordering::SeqCst), 1);
        let mut reply = [0; 2];
        client.read_exact(&mut reply).unwrap();
        assert_eq!(reply, [READY, READY]);
        let mut reply = vec![];
        competing.read_to_end(&mut reply).unwrap();
        assert_eq!(reply, [BUSY]);
    }

    fn exercise(
        input: &[u8],
        alive: bool,
        restored: bool,
        change: Option<bool>,
        expected: &[u8],
    ) -> bool {
        let root = tempfile::tempdir().unwrap();
        let listener = UnixListener::bind(root.path().join("mock")).unwrap();
        listener.set_nonblocking(true).unwrap();
        let (mut client, mut server) = UnixStream::pair().unwrap();
        client.write_all(input).unwrap();
        client.shutdown(std::net::Shutdown::Write).unwrap();
        let exits = Arc::new(AtomicUsize::new(0));
        let ok = run_route(
            &listener,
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
        ok.is_some()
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
