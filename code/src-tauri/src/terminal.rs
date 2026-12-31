use crate::{
    cli::{self, Engine},
    history::{History, Recording},
};
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::{
    borrow::Cow,
    collections::{BTreeMap, VecDeque},
    io::{Read, Write},
    path::PathBuf,
    sync::{mpsc, Arc, Condvar, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::{
    ipc::{Channel, InvokeResponseBody, IpcResponse},
    AppHandle, Emitter, State,
};

// Match xterm's JS string.length acknowledgement, including astral characters.
const HIGH: usize = 128 * 1024;
const LOW: usize = 32 * 1024;
const TAIL: usize = 32 * 1024;

// Small JSON strings use Tauri's direct channel path. Send larger UTF-8
// frames as binary to avoid escaping every control character in a big log.
const BINARY_AT: usize = 8192;
// A short echo should never start a batching window. After bulk output,
// target half a 60 Hz frame, measured from dispatch (not from ACK).
const BULK_BYTES: usize = 512;
// A timed queue must always be below the reader's low-water mark, including
// multibyte text. No paused reader can depend on a timer or a failed send.
const BATCH_BYTES: usize = 24 * 1024;
const _: () = assert!(BATCH_BYTES <= LOW);
const BATCH_WINDOW: Duration = Duration::from_millis(8);
type Output = Channel<InvokeResponseBody>;

fn batch_deadline() -> Option<Instant> {
    // Compare both policies in the same optimized test executable.
    #[cfg(debug_assertions)]
    {
        static IMMEDIATE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        if *IMMEDIATE.get_or_init(|| {
            let benchmark = std::env::var_os("TITORA_TAURI_SMOKE").is_some()
                && std::env::var("TITORA_TEST_LOAD").is_ok_and(|s| s.starts_with("burst:"));
            let bypass = benchmark && std::env::var("TITORA_TEST_IMMEDIATE").as_deref() == Ok("1");
            if benchmark {
                println!(
                    "STEP batching {}",
                    if bypass { 0 } else { BATCH_WINDOW.as_millis() }
                );
            }
            bypass
        }) {
            return None;
        }
    }
    Some(Instant::now() + BATCH_WINDOW)
}

#[derive(Default)]
struct Buffer {
    text: VecDeque<u16>,
    subscriber: Option<(String, Output)>,
    outstanding: usize,
    queued: String,
    queued_units: usize,
    deadline: Option<Instant>,
    armed: bool,
    // While the workspace is hidden keep only its unsent tail. The renderer
    // may be suspended and unable to acknowledge further PTY writes.
    hidden: Option<usize>,
    truncated: bool,
    stopped: bool,
}

impl Buffer {
    // The transport already owns every queued or in-flight frame. Keep one
    // bounded recovery tail, independent of renderer speed. Limit each extend
    // too, including when invalid UTF-8 was expanded into replacement chars.
    fn remember(&mut self, data: &str) -> usize {
        // UTF-8 byte length bounds UTF-16 units. Grow geometrically ourselves:
        // extend() estimates from the iterator and can overshoot the ring size.
        let len = self.text.len();
        let needed = len.saturating_add(data.len()).min(2 * TAIL);
        if needed > self.text.capacity() {
            self.text.reserve_exact(needed.next_power_of_two() - len);
        }
        let mut input = data.encode_utf16();
        let mut units = 0;
        loop {
            let previous = self.text.len();
            self.text.extend(input.by_ref().take(TAIL));
            let added = self.text.len() - previous;
            units += added;
            let mut skip = self.text.len().saturating_sub(TAIL);
            if skip > 0 {
                if matches!(self.text.get(skip), Some(0xdc00..=0xdfff)) {
                    skip += 1;
                }
                self.text.drain(..skip);
                self.truncated = true;
            }
            if added < TAIL {
                return units;
            }
        }
    }

    fn discard_pending(&mut self) {
        self.cancel_batch();
        self.queued = String::new();
        self.queued_units = 0;
    }

    fn detach(&mut self) {
        self.subscriber = None;
        self.outstanding = 0;
        self.discard_pending();
    }

    fn owns(&self, token: &str) -> bool {
        self.subscriber.as_ref().is_some_and(|(t, _)| t == token)
    }

    fn set_hidden(&mut self, hidden: bool) {
        if hidden {
            self.hidden.get_or_insert(self.queued_units);
            self.discard_pending();
        } else if let Some(count) = self.hidden.take().filter(|n| *n > 0) {
            let retained = self.text.make_contiguous();
            let start = retained.len().saturating_sub(count);
            let mut data = String::from_utf16_lossy(&retained[start..]);
            if count > retained.len() {
                data.insert_str(0, "\r\n[Earlier background output truncated]\r\n");
            }
            self.replay(data);
        }
    }

    fn replay(&mut self, data: String) {
        self.cancel_batch();
        let units = data.encode_utf16().count();
        self.send(Cow::Owned(data), units);
    }

    fn cancel_batch(&mut self) {
        self.deadline = None;
        self.armed = false;
    }

    fn flush(&mut self) {
        self.cancel_batch();
        if self.outstanding == 0 && !self.queued.is_empty() {
            let data = std::mem::take(&mut self.queued);
            let units = std::mem::take(&mut self.queued_units);
            self.send(Cow::Owned(data), units);
        }
    }

    fn send(&mut self, data: Cow<'_, str>, units: usize) {
        if let Some((_, output)) = &self.subscriber {
            if let Some(count) = self.hidden.as_mut() {
                *count = count.saturating_add(units);
                return;
            }
            // Only one frame may be in flight, including replay on resume.
            // A slow WebView must not accumulate frames on every show/hide.
            if self.outstanding > 0
                || !self.queued.is_empty()
                || self.deadline.is_some_and(|until| Instant::now() < until)
            {
                if self.queued.is_empty() {
                    self.queued = data.into_owned();
                } else {
                    self.queued.push_str(&data);
                }
                self.queued_units += units;
                return;
            }
            self.outstanding = units;
            self.deadline = if data.len() >= BULK_BYTES {
                batch_deadline()
            } else {
                None
            };
            let frame = if data.len() >= BINARY_AT {
                Ok(InvokeResponseBody::Raw(data.into_owned().into_bytes()))
            } else {
                data.as_ref().body()
            };
            if frame.and_then(|body| output.send(body)).is_err() {
                self.detach();
            }
        }
    }

    fn attach(&mut self, token: String, output: Output) {
        self.discard_pending();
        self.subscriber = Some((token, output));
        if self.hidden.is_some() {
            self.hidden = Some(self.text.len() + usize::from(self.truncated));
            self.outstanding = 0;
            return;
        }
        self.outstanding = 0;
        let mut data = String::from_utf16_lossy(self.text.make_contiguous());
        if self.truncated {
            data.insert_str(0, "[Earlier terminal output truncated]\r\n");
        }
        if !data.is_empty() {
            self.replay(data);
        }
    }
}

#[derive(Default)]
struct Flow {
    buffer: Mutex<Buffer>,
    wake: Condvar,
    recording: Mutex<Option<Recording>>,
}

impl Flow {
    // The reader and the ACK path both advance the same queue. A slow ACK
    // already batched the data; never start a second window on receipt.
    fn dispatch(self: &Arc<Self>, b: &mut Buffer) {
        if b.outstanding != 0 || b.queued.is_empty() {
            return;
        }
        let Some(until) = b
            .deadline
            .filter(|&t| b.queued.len() < BATCH_BYTES && Instant::now() < t)
        else {
            b.flush();
            return;
        };
        if !b.armed {
            b.armed = true;
            let weak = Arc::downgrade(self);
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep_until(until.into()).await;
                if let Some(flow) = weak.upgrade() {
                    flow.expire(until);
                }
            });
        }
    }

    fn expire(&self, until: Instant) {
        let mut b = self.buffer.lock().unwrap();
        // Input, hide, reattach, full batches or shutdown can supersede us.
        if b.armed && b.deadline == Some(until) {
            b.flush();
        }
    }

    fn prioritize(&self) {
        let mut b = self.buffer.lock().unwrap();
        b.flush();
        // Even if we just sent a large batch, allow the next echo immediately.
        b.cancel_batch();
    }

    fn push(self: &Arc<Self>, data: &str) -> bool {
        let mut b = self.buffer.lock().unwrap();
        if b.stopped {
            return false;
        }
        if let Some(log) = self.recording.lock().unwrap().as_ref() {
            log.output(data);
        }
        let units = b.remember(data);
        b.send(Cow::Borrowed(data), units);
        self.dispatch(&mut b);
        if b.outstanding + b.queued.len() >= HIGH {
            b = self
                .wake
                .wait_while(b, |b| {
                    b.outstanding + b.queued.len() > LOW && b.hidden.is_none() && !b.stopped
                })
                .unwrap();
        }
        !b.stopped
    }

    // A dead page cannot acknowledge outstanding bytes. Release blocked
    // readers while leaving the PTY and history recording alive.
    fn detach(&self, token: Option<&str>) {
        let mut buffer = self.buffer.lock().unwrap();
        if token.is_none_or(|t| buffer.owns(t)) {
            buffer.detach();
            self.wake.notify_all();
        }
    }

    fn acknowledge(self: &Arc<Self>, token: &str, count: usize) {
        let mut b = self.buffer.lock().unwrap();
        if b.owns(token) && count <= b.outstanding {
            b.outstanding -= count;
            self.dispatch(&mut b);
            if b.outstanding + b.queued.len() <= LOW || b.subscriber.is_none() {
                self.wake.notify_one();
            }
        }
    }
}

// A PTY can split one UTF-8 character across reads. Preserve only the incomplete suffix.
// portable-pty creates a ConPTY with INHERIT_CURSOR. Its initial cursor
// query must be answered even for background tabs that have no xterm yet.
// Consume only that first query. Subsequent queries belong to the renderer.
#[cfg(any(windows, test))]
fn conpty_start(mut reader: impl Read, input: mpsc::SyncSender<String>) -> impl Read {
    const QUERY: &[u8] = b"\x1b[6n";
    let mut prefix = Vec::with_capacity(QUERY.len());
    for &next in QUERY {
        let mut byte = [0];
        if reader.read_exact(&mut byte).is_err() {
            break;
        }
        prefix.push(byte[0]);
        if byte[0] != next {
            break;
        }
    }
    if prefix == QUERY && input.try_send("\x1b[1;1R".to_owned()).is_ok() {
        prefix.clear();
    }
    std::io::Cursor::new(prefix).chain(reader)
}

fn read_output(mut reader: impl Read, flow: &Arc<Flow>) {
    let mut bytes = [0u8; 16384];
    let mut carry = 0;
    loop {
        let end = match reader.read(&mut bytes[carry..]) {
            Ok(0) => break,
            Ok(n) => carry + n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        };
        // The usual case borrows the read buffer, validating only once.
        let slice = &bytes[..end];
        if let Ok(text) = std::str::from_utf8(slice) {
            if !flow.push(text) {
                return;
            }
            carry = 0;
            continue;
        }

        // Replace malformed input, but never replace an incomplete scalar
        // until we know the next bytes or have reached EOF.
        let mut complete = 0;
        loop {
            match std::str::from_utf8(&slice[complete..]) {
                Ok(_) => {
                    complete = end;
                    break;
                }
                Err(error) => {
                    complete += error.valid_up_to();
                    let Some(n) = error.error_len() else { break };
                    complete += n;
                }
            }
        }
        if complete > 0 && !flow.push(&String::from_utf8_lossy(&slice[..complete])) {
            return;
        }
        carry = end - complete;
        bytes.copy_within(complete..end, 0);
    }
    if carry > 0 {
        flow.push("\u{fffd}");
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metadata {
    pub(crate) id: String,
    cwd: PathBuf,
    environment_key: String,
    region: String,
    time_zone: String,
    pub(crate) exited: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    engine: Option<Engine>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cli: Option<cli::Launch>,
}

struct Device {
    pid: Option<u32>,
    master: Box<dyn MasterPty + Send>,
    input: mpsc::SyncSender<String>,
}

enum Wake {
    OutputClosed,
    Shutdown,
}

struct Session {
    meta: Metadata,
    flow: Arc<Flow>,
    // Natural shell exit must release the native handles even if the user
    // keeps the tab open to read its final output.
    device: Arc<Mutex<Option<Device>>>,
    exit: Arc<std::sync::OnceLock<u32>>,
    stop: mpsc::Sender<Wake>,
    waiter: Option<thread::JoinHandle<()>>,
}

impl Session {
    fn shutdown(&mut self) -> Option<thread::JoinHandle<()>> {
        let waiter = self.waiter.take()?;
        {
            let mut b = self.flow.buffer.lock().unwrap();
            b.stopped = true;
            self.flow.recording.lock().unwrap().take();
            b.detach();
            self.flow.wake.notify_all();
        }
        #[cfg(unix)]
        if let Some(group) = self
            .device
            .lock()
            .unwrap()
            .as_ref()
            .and_then(|d| d.master.process_group_leader())
        {
            // Only signal the foreground job of this owned PTY, never the desktop's group.
            if group > 1 && group != unsafe { libc::getpgrp() } {
                unsafe {
                    libc::killpg(group, libc::SIGHUP);
                }
            }
        }
        let _ = self.stop.send(Wake::Shutdown);
        Some(waiter)
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        if let Some(handle) = self.shutdown() {
            let _ = handle.join();
        }
    }
}

// Sessions disappear from the UI before their child processes finish.
// App exit must also drain those already handed to the blocking pool.
#[derive(Default)]
struct Reapers {
    active: Mutex<usize>,
    drained: Condvar,
}

struct Reaper(Arc<Reapers>);

impl Reapers {
    fn register(self: &Arc<Self>) -> Reaper {
        *self.active.lock().unwrap() += 1;
        Reaper(self.clone())
    }

    fn wait(&self) {
        let active = self.active.lock().unwrap();
        drop(self.drained.wait_while(active, |n| *n != 0).unwrap());
    }
}

impl Drop for Reaper {
    fn drop(&mut self) {
        let mut active = self.0.active.lock().unwrap();
        *active -= 1;
        if *active == 0 {
            self.0.drained.notify_all();
        }
    }
}

#[derive(Default)]
pub struct Terminals {
    reapers: Arc<Reapers>,
    sessions: Mutex<BTreeMap<String, Session>>,
    hidden: std::sync::atomic::AtomicBool,
    generation: std::sync::atomic::AtomicU64,
}

impl Terminals {
    #[cfg(target_os = "macos")]
    pub fn running(&self) -> usize {
        self.sessions
            .lock()
            .unwrap()
            .values()
            .filter(|s| s.exit.get().is_none())
            .count()
    }

    // Numeric diagnostics for isolated WebView failures. Never log terminal text.
    #[cfg(debug_assertions)]
    pub fn report_buffers(&self) {
        for (index, session) in self.sessions.lock().unwrap().values().enumerate() {
            let b = session.flow.buffer.lock().unwrap();
            println!(
                "STEP tab={index} attached={} waiting={} queued={} hidden={:?} exited={}",
                b.subscriber.is_some(),
                b.outstanding,
                b.queued.len(),
                b.hidden,
                session.exit.get().is_some()
            );
        }
    }

    fn stop_all(&self) -> Vec<thread::JoinHandle<()>> {
        let mut sessions = {
            let mut guard = self.sessions.lock().unwrap();
            self.generation
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            std::mem::take(&mut *guard)
        };
        // Signal all owned PTYs before waiting on any single shell's grace period.
        sessions
            .values_mut()
            .filter_map(Session::shutdown)
            .collect()
    }

    // Synchronous only on final app shutdown.
    pub fn clear(&self) {
        for waiter in self.stop_all() {
            let _ = waiter.join();
        }
        self.reapers.wait();
    }

    async fn close_all(&self) -> Result<(), String> {
        // Register before removing sessions, so a concurrent exit cannot miss
        // a child. Never carry the session lock across a join or an await.
        let reaper = self.reapers.register();
        let waiters = self.stop_all();
        if waiters.is_empty() {
            return Ok(());
        }
        tauri::async_runtime::spawn_blocking(move || {
            let _reaper = reaper;
            for waiter in waiters {
                let _ = waiter.join();
            }
        })
        .await
        .map_err(|e| e.to_string())
    }

    #[cfg(target_os = "macos")]
    pub fn set_hidden(&self, hidden: bool) {
        let sessions = self.sessions.lock().unwrap();
        if self
            .hidden
            .swap(hidden, std::sync::atomic::Ordering::Relaxed)
            == hidden
        {
            return;
        }
        for s in sessions.values() {
            s.flow.buffer.lock().unwrap().set_hidden(hidden);
            s.flow.wake.notify_all();
        }
    }

    pub fn detach(&self) {
        let sessions = self.sessions.lock().unwrap();
        // A pending creation must not publish a new shell after its page
        // disappeared. Existing sessions remain available for reattachment.
        self.generation
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        for s in sessions.values() {
            s.flow.detach(None);
        }
    }
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.max(1),
        rows: rows.max(1),
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn shell_environment(cmd: &mut CommandBuilder) {
    cmd.env_clear();
    for name in [
        "HOME",
        "CODEX_HOME",
        "CLAUDE_CONFIG_DIR",
        "SHELL",
        "USER",
        "LOGNAME",
        "TMPDIR",
        "LANG",
        "LC_CTYPE",
        "LC_ALL",
        "TZ",
        "EDITOR",
        "VISUAL",
        "PAGER",
        "JAVA_HOME",
        "GOPATH",
        "CARGO_HOME",
        "RUSTUP_HOME",
        "NVM_DIR",
        "VIRTUAL_ENV",
        "PYENV_ROOT",
        "HOMEBREW_PREFIX",
        "SSH_AUTH_SOCK",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "PROGRAMDATA",
        "SYSTEMROOT",
        "COMSPEC",
        "WINDIR",
        "TEMP",
        "TMP",
        "PATHEXT",
        "USERNAME",
        "HOMEDRIVE",
        "HOMEPATH",
    ] {
        if let Some(value) = std::env::var_os(name) {
            cmd.env(name, value);
        }
    }

    #[cfg(target_os = "linux")]
    cli::desktop_session(|key, value| cmd.env(key, value));
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "TitoraCode");
}

fn start(
    cwd: PathBuf,
    engine: Option<Engine>,
    resume: bool,
    history: Option<&History>,
    env: crate::network::Environment,
    on_exit: impl FnOnce(String, u32) + Send + 'static,
) -> Result<Session, String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    if !cwd.is_absolute() || !cwd.is_dir() {
        return Err("Project folder is unavailable".into());
    }
    let pty = native_pty_system()
        .openpty(size(120, 30))
        .map_err(|e| e.to_string())?;
    let reader = pty.master.try_clone_reader().map_err(|e| e.to_string())?;
    let mut writer = pty.master.take_writer().map_err(|e| e.to_string())?;
    #[cfg(unix)]
    let mut cmd =
        CommandBuilder::new(std::env::var_os("SHELL").unwrap_or_else(|| "/bin/sh".into()));
    #[cfg(windows)]
    let mut cmd = CommandBuilder::new(
        crate::system_binary(r"WindowsPowerShell\v1.0\powershell.exe")
            .map_err(|_| "PowerShell unavailable")?,
    );
    #[cfg(all(windows, debug_assertions))]
    if std::env::var_os("TITORA_TAURI_SMOKE").is_some() {
        cmd.args(["-NoLogo", "-NoProfile"]);
    }
    let cli = engine.map(Engine::resolve_launch).transpose()?;
    let executable = cli.as_ref().map(|launch| launch.path.as_path());
    if resume && engine.is_none() {
        return Err("cli_missing".into());
    }
    if let Some(path) = executable {
        #[cfg(windows)]
        if path.extension().is_some_and(|ext| ext == "js") {
            cmd = CommandBuilder::new(cli::local::node_for(path).ok_or("cli_missing")?);
            cmd.arg(path);
        } else {
            cmd = CommandBuilder::new(path);
        }
        #[cfg(unix)]
        {
            cmd = CommandBuilder::new(path);
        }
        if resume {
            // Always open the CLI picker. Multiple tabs can share the same
            // directory, so automatically resuming the latest session is unsafe.
            cmd.arg(match engine {
                Some(Engine::Claude) => "--resume",
                _ => "resume",
            });
        }
        #[cfg(debug_assertions)]
        if std::env::var_os("TITORA_TAURI_SMOKE").is_some() {
            cmd.arg("--version");
        }
    }
    cmd.cwd(&cwd);
    shell_environment(&mut cmd);
    cli::launch_environment(executable, |k, v| cmd.env(k, v));
    env.apply(|k, v| cmd.env(k, v));
    let id = format!("rust-{:016x}", NEXT.fetch_add(1, Ordering::Relaxed));
    let exit_id = id.clone();
    let recording = history.and_then(|h| {
        h.start(&cwd)
            .map_err(|e| eprintln!("Recording unavailable: {e}"))
            .ok()
    });
    let mut child = pty.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pty.slave);
    let flow = Arc::new(Flow::default());
    let output = flow.clone();
    let (stop, shutdown) = mpsc::channel();
    let eof = stop.clone();
    *flow.recording.lock().unwrap() = recording;
    let (input, rx) = mpsc::sync_channel::<String>(512);
    #[cfg(windows)]
    let cursor = input.clone();
    thread::spawn(move || {
        #[cfg(windows)]
        let reader = conpty_start(reader, cursor);
        let mut reader = reader;
        read_output(&mut reader, &output);
        // ConPTY may flush output synchronously in ClosePseudoConsole.
        // Continue draining during teardown after the UI consumer stops.
        #[cfg(windows)]
        let _ = std::io::copy(&mut reader, &mut std::io::sink());
        output.prioritize();
        output.recording.lock().unwrap().take();
        let _ = eof.send(Wake::OutputClosed);
    });
    let interactive = flow.clone();
    thread::spawn(move || {
        while let Ok(data) = rx.recv() {
            interactive.prioritize();
            if writer.write_all(data.as_bytes()).is_err() {
                break;
            }
        }
    });
    let device = Arc::new(Mutex::new(Some(Device {
        pid: child.process_id(),
        master: pty.master,
        input,
    })));
    let running = device.clone();
    let exit = Arc::new(std::sync::OnceLock::new());
    let result = exit.clone();
    // Normally the PTY wakes us at EOF. Keep a slow fallback in case a
    // descendant inherited the slave, and tolerate EOF arriving before exit.
    let waiter = thread::spawn(move || {
        let mut retries: u8 = 0;
        let code = loop {
            let delay = if retries > 0 {
                Duration::from_millis(25)
            } else {
                Duration::from_secs(3)
            };
            match shutdown.recv_timeout(delay) {
                Ok(Wake::Shutdown) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                    if matches!(child.try_wait(), Ok(None)) {
                        let _ = child.kill();
                    }
                    let _ = child.wait();
                    break None;
                }
                Ok(Wake::OutputClosed) => retries = 8,
                Err(mpsc::RecvTimeoutError::Timeout) => retries = retries.saturating_sub(1),
            }
            match child.try_wait() {
                Ok(None) => continue,
                Ok(Some(status)) => break Some(status.exit_code()),
                Err(_) => break Some(1),
            }
        };
        running.lock().unwrap().take();
        if let Some(code) = code {
            let _ = result.set(code);
            on_exit(exit_id, code)
        }
    });
    Ok(Session {
        meta: Metadata {
            id,
            cwd,
            environment_key: env.key(),
            time_zone: env.regional.timezone().into(),
            region: env.regional.id().into(),
            exited: false,
            engine,
            cli,
        },
        device,
        flow,
        exit,
        stop,
        waiter: Some(waiter),
    })
}

#[tauri::command]
pub async fn pty_create(
    app: AppHandle,
    state: State<'_, Terminals>,
    history: State<'_, Arc<History>>,
    network: State<'_, Arc<crate::Network>>,
    engine: Option<Engine>,
    resume: Option<bool>,
    cwd: PathBuf,
) -> Result<Metadata, String> {
    let generation = state.generation.load(std::sync::atomic::Ordering::Relaxed);
    let env = network.environment()?;
    let history = history.inner().clone();
    let session = tauri::async_runtime::spawn_blocking(move || {
        start(
            cwd,
            engine,
            resume.unwrap_or(false),
            Some(&history),
            env,
            move |id, code| {
                let _ = app.emit("pty-exit", serde_json::json!({"id":id,"exitCode":code}));
            },
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    let meta = session.meta.clone();
    let mut sessions = state.sessions.lock().unwrap();
    if state.generation.load(std::sync::atomic::Ordering::Relaxed) != generation {
        drop(sessions);
        return Err("Workspace closed during terminal creation".into());
    }
    if state.hidden.load(std::sync::atomic::Ordering::Relaxed) {
        session.flow.buffer.lock().unwrap().set_hidden(true);
    }
    sessions.insert(meta.id.clone(), session);
    Ok(meta)
}

#[tauri::command]
pub fn pty_sessions(state: State<Terminals>) -> Vec<Metadata> {
    state
        .sessions
        .lock()
        .unwrap()
        .values()
        .map(|s| {
            let mut meta = s.meta.clone();
            meta.exited = s.device.lock().unwrap().is_none();
            meta
        })
        .collect()
}

#[cfg(target_os = "macos")]
fn process_dir(pid: u32) -> Option<PathBuf> {
    use std::{
        ffi::OsStr,
        mem::{size_of, MaybeUninit},
        os::unix::ffi::OsStrExt,
    };
    let mut info = MaybeUninit::<libc::proc_vnodepathinfo>::zeroed();
    let size = size_of::<libc::proc_vnodepathinfo>() as i32;
    // Only query the live child associated with this tab. The kernel fills a
    // fixed-size vnode record, which we read only after a complete response.
    let written = unsafe {
        libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDVNODEPATHINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        )
    };
    if written != size {
        return None;
    }
    let path = unsafe { info.assume_init() }.pvi_cdir.vip_path;
    let bytes: Vec<u8> = path
        .into_iter()
        .flatten()
        .take_while(|c| *c != 0)
        .map(|c| c as u8)
        .collect();
    let dir = PathBuf::from(OsStr::from_bytes(&bytes));
    dir.is_absolute().then_some(dir)
}

#[cfg(not(target_os = "macos"))]
fn process_dir(_pid: u32) -> Option<PathBuf> {
    None
}

#[tauri::command]
pub fn pty_cwd(state: State<Terminals>, id: String) -> Option<PathBuf> {
    let sessions = state.sessions.lock().unwrap();
    let session = sessions.get(&id)?;
    let current = session
        .device
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|d| d.pid)
        .and_then(process_dir);
    Some(current.unwrap_or_else(|| session.meta.cwd.clone()))
}

#[tauri::command]
pub fn pty_attach(
    state: State<Terminals>,
    id: String,
    token: String,
    output: Output,
) -> Option<u32> {
    if let Some(s) = state.sessions.lock().unwrap().get(&id) {
        s.flow.buffer.lock().unwrap().attach(token, output);
        s.flow.wake.notify_all();
        return s.exit.get().copied();
    }
    None
}

#[tauri::command]
pub fn pty_detach(state: State<Terminals>, id: String, token: String) {
    if let Some(s) = state.sessions.lock().unwrap().get(&id) {
        s.flow.detach(Some(&token));
    }
}

#[tauri::command]
pub fn pty_consumed(state: State<Terminals>, id: String, token: String, count: usize) {
    if let Some(s) = state.sessions.lock().unwrap().get(&id) {
        s.flow.acknowledge(&token, count);
    }
}

#[tauri::command]
pub fn pty_write(state: State<Terminals>, id: String, data: String) -> Result<(), String> {
    if let Some(s) = state.sessions.lock().unwrap().get(&id) {
        let device = s.device.lock().unwrap();
        let input = &device.as_ref().ok_or("Terminal exited")?.input;
        input.try_send(data).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn pty_resize(state: State<Terminals>, id: String, cols: u16, rows: u16) -> Result<(), String> {
    if let Some(s) = state.sessions.lock().unwrap().get(&id) {
        if let Some(device) = s.device.lock().unwrap().as_ref() {
            device
                .master
                .resize(size(cols, rows))
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn pty_kill(state: State<Terminals>, id: String) {
    let reaper = state.reapers.register();
    let removed = state.sessions.lock().unwrap().remove(&id);
    // Signal synchronously. Reaping a child that ignores SIGHUP may take
    // several hundred milliseconds and must not hold up the UI thread.
    if let Some(waiter) = removed.and_then(|mut s| s.shutdown()) {
        tauri::async_runtime::spawn_blocking(move || {
            let _reaper = reaper;
            let _ = waiter.join();
        });
    }
}

#[tauri::command]
pub async fn pty_kill_all(state: State<'_, Terminals>) -> Result<(), String> {
    state.close_all().await
}

#[cfg(test)]
mod tests;
