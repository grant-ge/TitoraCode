//! XPC rendezvous shared with the inert signed launchd probe. Own at most
//! one session, including the gap between acceptance and the first frame.
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc::SyncSender,
    OnceLock,
};
use std::{
    io::Write,
    os::{fd::FromRawFd, unix::net::UnixStream},
    path::Path,
    time::Duration,
};

static INBOX: OnceLock<SyncSender<(UnixStream, u32)>> = OnceLock::new();
static BUSY: AtomicBool = AtomicBool::new(false);

extern "C" fn receive(fd: i32, uid: u32) -> bool {
    // SAFETY: the XPC bridge transfers a fresh, owned socket even on rejection.
    let socket = unsafe { UnixStream::from_raw_fd(fd) };
    if BUSY.swap(true, Ordering::AcqRel) {
        return false;
    }
    if INBOX
        .get()
        .is_some_and(|tx| tx.try_send((socket, uid)).is_ok())
    {
        return true;
    }
    BUSY.store(false, Ordering::Release);
    false
}

pub fn run(path: &str, build: &str, serve: fn(u32, &mut UnixStream) -> u8) {
    extern "C" {
        fn tt_listen(
            callback: extern "C" fn(i32, u32) -> bool,
            build: *const std::ffi::c_char,
        ) -> bool;
        fn geteuid() -> u32;
        fn getppid() -> i32;
    }
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let build = std::ffi::CString::new(build).expect("build must not contain NUL");
    let executable = std::env::current_exe().and_then(std::fs::canonicalize).ok();
    if executable.as_deref() != Some(Path::new(path))
        || INBOX.set(tx).is_err()
        // SAFETY: tt_listen copies the string and retains a process-lifetime callback.
        || unsafe { geteuid() != 0 || getppid() != 1 || !tt_listen(receive, build.as_ptr()) }
    {
        std::process::exit(1);
    }
    while let Ok((mut socket, uid)) = rx.recv_timeout(Duration::from_secs(10)) {
        let reply = serve(uid, &mut socket);
        BUSY.store(false, Ordering::Release);
        let _ = socket.write_all(&[reply]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    #[test]
    fn concurrent_lease_is_rejected_and_closed() {
        use std::os::fd::IntoRawFd;
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        INBOX.set(tx).unwrap();
        let (first, _client) = UnixStream::pair().unwrap();
        assert!(receive(first.into_raw_fd(), 501));
        let _active = rx.recv().unwrap();
        let (second, mut peer) = UnixStream::pair().unwrap();
        assert!(!receive(second.into_raw_fd(), 501));
        assert_eq!(peer.read(&mut [0]).unwrap(), 0);
        BUSY.store(false, Ordering::Release);
    }
}
