// Keep the supervisor and all its children in a private kill-on-close job.
// The supervisor cannot spawn the core until we send the configuration.
use std::{
    io::{self, Read, Write},
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    path::Path,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{mpsc, Mutex},
    time::{Duration, Instant},
};
use windows_sys::Win32::System::JobObjects::*;

pub struct Supervisor {
    child: Mutex<Child>,
    input: Option<ChildStdin>,
    _job: OwnedHandle,
    _dir: tempfile::TempDir,
}

fn job() -> io::Result<OwnedHandle> {
    // SAFETY: create an unnamed, noninheritable handle. OwnedHandle closes
    // the job even when configuration fails partway through startup.
    unsafe {
        let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let handle = OwnedHandle::from_raw_handle(raw);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            raw,
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            std::mem::size_of_val(&limits) as u32,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(handle)
    }
}

impl Supervisor {
    pub fn spawn(binary: &Path, inputs: [&str; 3]) -> io::Result<Self> {
        let job = job()?;
        let dir = tempfile::Builder::new().prefix("titora-owner-").tempdir()?;
        let mut child = Command::new(std::env::current_exe()?)
            .arg(super::FLAG)
            .arg(binary)
            .env("TEMP", dir.path())
            .env("TMP", dir.path())
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        // SAFETY: both process and job handles remain live during assignment.
        if unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) } == 0 {
            let err = io::Error::last_os_error();
            let _ = child.kill();
            let _ = child.wait();
            return Err(err);
        }
        let mut pipe = child.stdin.take().unwrap();
        let mut data = Vec::new();
        for input in inputs {
            data.extend_from_slice(&(input.len() as u32).to_be_bytes());
            data.extend_from_slice(input.as_bytes());
        }
        let (tx, rx) = mpsc::sync_channel(1);
        std::thread::Builder::new().spawn(move || {
            let _ = tx.send(pipe.write_all(&data).map(|_| pipe));
        })?;
        let input = rx
            .recv_timeout(Duration::from_secs(8))
            .map_err(|_| io::ErrorKind::TimedOut)??;
        Ok(Self {
            child: Mutex::new(child),
            input: Some(input),
            _job: job,
            _dir: dir,
        })
    }
    pub fn running(&self) -> bool {
        matches!(self.child.lock().unwrap().try_wait(), Ok(None))
    }
    #[cfg(debug_assertions)]
    pub fn crash_for_test(&mut self) {
        let _ = self.child.get_mut().unwrap().kill();
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        drop(self.input.take());
        let deadline = Instant::now() + Duration::from_millis(300);
        while self.running() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

pub fn watch(mut output: ChildStdout) {
    let (tx, rx) = mpsc::sync_channel(1);
    let done = tx.clone();
    std::thread::spawn(move || {
        let _ = io::stdin().read(&mut [0]);
        let _ = done.send(());
    });
    std::thread::spawn(move || {
        let _ = io::copy(&mut output, &mut io::sink());
        let _ = tx.send(());
    });
    let _ = rx.recv();
}
