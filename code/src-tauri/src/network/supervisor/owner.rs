//! The desktop owns a private process group until the supervisor is reaped.
//! Its stdin socket provides both a shutdown signal and a peer-death signal.
use super::FLAG;
use std::{
    io::{self, Write},
    net::Shutdown,
    os::{
        fd::{AsRawFd, OwnedFd},
        unix::{net::UnixStream, process::CommandExt},
    },
    path::Path,
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

pub struct Supervisor {
    socket: UnixStream,
    child: Option<Child>,
    // The supervisor removes its own directory on desktop EOF. This outer
    // directory also covers a supervisor killed before its Drop can run.
    _root: tempfile::TempDir,
}

impl Supervisor {
    pub fn spawn(binary: &Path, inputs: [&str; 3]) -> io::Result<Self> {
        let mut command = Command::new(std::env::current_exe()?);
        command.arg(FLAG).arg(binary);
        let mut owner = Self::launch(&mut command)?;
        let deadline = Instant::now() + Duration::from_secs(5);
        for input in inputs {
            owner.send(&(input.len() as u32).to_be_bytes(), deadline)?;
            owner.send(input.as_bytes(), deadline)?;
        }
        Ok(owner)
    }

    fn launch(command: &mut Command) -> io::Result<Self> {
        let root = tempfile::Builder::new()
            .prefix("titora-owner-")
            .permissions(std::os::unix::fs::PermissionsExt::from_mode(0o700))
            .tempdir()?;
        let (socket, stdin) = UnixStream::pair()?;
        let child = command
            .env_clear()
            .env("TMPDIR", root.path())
            .process_group(0)
            .stdin(Stdio::from(OwnedFd::from(stdin)))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        Ok(Self {
            socket,
            child: Some(child),
            _root: root,
        })
    }

    fn send(&mut self, mut bytes: &[u8], deadline: Instant) -> io::Result<()> {
        while !bytes.is_empty() {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(io::ErrorKind::TimedOut.into());
            }
            self.socket.set_write_timeout(Some(remaining))?;
            match self.socket.write(bytes) {
                Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
                Ok(n) => bytes = &bytes[n..],
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            }
        }
        Ok(())
    }

    #[cfg(debug_assertions)]
    pub fn crash_for_test(&mut self) {
        if let Some(child) = self.child.as_mut() {
            let _ = child.kill();
        }
    }

    // Never reap here. Keeping the group leader unreaped prevents its PID
    // from being reused before we clean up a potentially orphaned core.
    pub fn running(&self) -> bool {
        self.peer_open(0)
    }

    fn peer_open(&self, millis: i32) -> bool {
        let mut fd = libc::pollfd {
            fd: self.socket.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        // SAFETY: the socket and the single pollfd are live across poll.
        let result = unsafe { libc::poll(&mut fd, 1, millis) };
        result == 0
            || (result < 0 && io::Error::last_os_error().kind() == io::ErrorKind::Interrupted)
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        let _ = self.socket.shutdown(Shutdown::Write);
        let Some(mut child) = self.child.take() else {
            return;
        };
        let pid = child.id() as i32;
        if self.peer_open(200) {
            // SAFETY: this is our own unreaped child.
            unsafe {
                libc::kill(pid, libc::SIGCONT);
            }
            self.peer_open(400);
        }
        // A dead supervisor can no longer clean up its own child. Only this
        // freshly launched group is targeted, before the first wait call.
        // SAFETY: launch uses process_group(0), and pid is the group leader.
        unsafe {
            libc::killpg(pid, libc::SIGKILL);
        }
        for _ in 0..25 {
            if !matches!(child.try_wait(), Ok(None)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        // Do not block the UI or the async runtime on an uninterruptible task.
        let _ = std::thread::Builder::new()
            .name("network-reaper".into())
            .spawn(move || {
                let _ = child.wait();
            });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(script: &str) -> Supervisor {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", script]);
        Supervisor::launch(&mut cmd).unwrap()
    }

    #[test]
    fn paused_reader_cannot_block_large_configs_or_shutdown() {
        let mut owner = fixture("kill -STOP $$; cat >/dev/null");
        let start = Instant::now();
        let err = owner
            .send(&vec![0; 4 * 1024 * 1024], start + Duration::from_millis(80))
            .unwrap_err();
        assert!(matches!(
            err.kind(),
            io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
        ));
        let root = owner._root.path().to_owned();
        drop(owner);
        assert!(!root.exists());
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn lost_guardian_cannot_leave_a_running_descendant() {
        let owner = fixture("/bin/sleep 30 </dev/null & echo $! > \"$TMPDIR/pid\"; exit");
        let start = Instant::now();
        while owner.running() {
            assert!(start.elapsed() < Duration::from_secs(2));
            std::thread::sleep(Duration::from_millis(10));
        }
        let pid: i32 = std::fs::read_to_string(owner._root.path().join("pid"))
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        // SAFETY: signal zero only checks existence.
        assert_eq!(unsafe { libc::kill(pid, 0) }, 0);
        drop(owner);
        while unsafe { libc::kill(pid, 0) } == 0 {
            assert!(start.elapsed() < Duration::from_secs(3));
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}
