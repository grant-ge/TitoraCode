use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{BufRead, BufReader, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, SyncSender},
        Arc, Mutex, Weak,
    },
    time::Duration,
};
use tauri::State;
use uuid::Uuid;

const LIMIT: u64 = 10 * 1024 * 1024;
const TOTAL: u64 = 500 * 1024 * 1024;
const PAGE: u64 = 64 * 1024;

const PENDING: usize = 512 * 1024;
struct Log {
    pending: Mutex<String>,
    failed: AtomicBool,
    file: Mutex<File>,
    partial: AtomicBool,
}
enum Job {
    Flush(Arc<Log>),
    Close(Arc<Log>),
    Drain(mpsc::Sender<()>),
}
pub struct Recording {
    log: Arc<Log>,
    tx: SyncSender<Job>,
}
impl Recording {
    pub fn output(&self, data: &str) {
        if self.log.failed.load(Ordering::Relaxed) || data.is_empty() {
            return;
        }
        // Coalesce small reads. There is only one queued flush per writer.
        // The worker never holds the pending lock while doing file I/O.
        let mut pending = self.log.pending.lock().unwrap();
        if pending.len() + data.len() > PENDING {
            self.log.partial.store(true, Ordering::Relaxed);
            return;
        }
        let schedule = pending.is_empty();
        pending.push_str(data);
        if schedule && self.tx.try_send(Job::Flush(self.log.clone())).is_err() {
            pending.clear();
            self.log.partial.store(true, Ordering::Relaxed);
        }
    }
}
impl Drop for Recording {
    fn drop(&mut self) {
        let _ = self.tx.try_send(Job::Close(self.log.clone()));
    }
}

pub struct History {
    dir: PathBuf,
    tx: SyncSender<Job>,
    generation: AtomicU64,
    maintenance: Mutex<HashMap<Uuid, Weak<Log>>>,
    searching: Mutex<()>,
}

fn files(dir: &Path) -> Vec<(Uuid, PathBuf, fs::Metadata)> {
    let mut files = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().is_none_or(|s| s != "jsonl") {
                continue;
            }
            let Some(id) = path
                .file_stem()
                .and_then(|s| s.to_str())
                .and_then(|s| s.parse::<Uuid>().ok())
            else {
                continue;
            };
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() {
                    files.push((id, path, meta));
                }
            }
        }
    }
    files.sort_by_key(|(_, _, meta)| std::cmp::Reverse(meta.modified().ok()));
    files
}

impl History {
    pub fn new(dir: PathBuf) -> Self {
        // At most 128 control messages across all sessions. A slow disk must
        // never suspend interactive output or create a thread per recording.
        let (tx, rx) = mpsc::sync_channel(128);
        std::thread::spawn(move || {
            while let Ok(job) = rx.recv() {
                match job {
                    Job::Flush(log) => {
                        let batch = std::mem::take(&mut *log.pending.lock().unwrap());
                        if log.failed.load(Ordering::Relaxed) {
                            continue;
                        }
                        let mut file = log.file.lock().unwrap();
                        let mut data = batch.as_str();
                        while !data.is_empty() {
                            let mut end = data.len().min(PAGE as usize);
                            while !data.is_char_boundary(end) {
                                end -= 1
                            }
                            let mut bytes = serde_json::to_vec(&json!({"d":&data[..end]})).unwrap();
                            bytes.push(b'\n');
                            if file.stream_position().unwrap_or(LIMIT) + bytes.len() as u64 > LIMIT
                                || file.write_all(&bytes).is_err()
                            {
                                log.failed.store(true, Ordering::Relaxed);
                                log.partial.store(true, Ordering::Relaxed);
                                break;
                            }
                            data = &data[end..];
                        }
                    }
                    Job::Close(log) => {
                        let _ = writeln!(
                            log.file.lock().unwrap(),
                            "{}",
                            json!({"closedAt":crate::now(),"incomplete":log.partial.load(Ordering::Relaxed)})
                        );
                    }
                    Job::Drain(done) => {
                        let _ = done.send(());
                    }
                }
            }
        });
        Self {
            dir,
            tx,
            generation: AtomicU64::new(0),
            maintenance: Mutex::new(HashMap::new()),
            searching: Mutex::new(()),
        }
    }

    pub fn drain(&self) {
        let (tx, rx) = mpsc::channel();
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        let mut job = Job::Drain(tx);
        loop {
            match self.tx.try_send(job) {
                Ok(()) => {
                    let _ = rx.recv_timeout(
                        deadline.saturating_duration_since(std::time::Instant::now()),
                    );
                    return;
                }
                Err(mpsc::TrySendError::Full(pending)) if std::time::Instant::now() < deadline => {
                    job = pending;
                    std::thread::sleep(Duration::from_millis(5));
                }
                Err(_) => return,
            }
        }
    }

    fn path(&self, id: Uuid) -> PathBuf {
        self.dir.join(format!("{id}.jsonl"))
    }

    pub fn start(&self, cwd: &Path) -> std::io::Result<Recording> {
        let mut active = self.maintenance.lock().unwrap();
        active.retain(|_, log| log.strong_count() > 0);
        crate::private_dir(&self.dir)?;
        // Never evict a live session to make space for another. Reserve a
        // full recording for every open writer, including pending close jobs.
        let mut size = (active.len() as u64 + 1) * LIMIT;
        if size > TOTAL {
            return Err(std::io::Error::other("Recording budget exhausted"));
        }
        for (i, (id, path, meta)) in files(&self.dir).into_iter().enumerate() {
            if active.contains_key(&id) {
                continue;
            }
            if size + meta.len() > TOTAL || i >= 999 {
                fs::remove_file(path)?
            } else {
                size += meta.len();
            }
        }
        let id = Uuid::new_v4();
        let mut options = File::options();
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.create_new(true).write(true).open(self.path(id))?;
        writeln!(
            file,
            "{}",
            json!({"id":id,"title":cwd.file_name().unwrap_or(cwd.as_os_str()).to_string_lossy(),"cwd":cwd,"createdAt":crate::now()})
        )?;
        let log = Arc::new(Log {
            file: Mutex::new(file),
            pending: Mutex::new(String::new()),
            failed: AtomicBool::new(false),
            partial: AtomicBool::new(false),
        });
        active.insert(id, Arc::downgrade(&log));
        Ok(Recording {
            log,
            tx: self.tx.clone(),
        })
    }
    fn list(&self) -> Vec<Value> {
        files(&self.dir)
            .into_iter()
            .filter_map(|(id, path, meta)| {
                let mut file = File::open(path).ok()?;
                let mut first = String::new();
                BufReader::new((&mut file).take(PAGE))
                    .read_line(&mut first)
                    .ok()?;
                let mut info: Value = serde_json::from_str(&first).ok()?;
                if info["id"] != id.to_string()
                    || !info["cwd"].is_string()
                    || !info["title"].is_string()
                    || !info["createdAt"].is_u64()
                {
                    return None;
                }
                info["size"] = json!(meta.len());
                // An interrupted close or full queue may leave no footer.
                info["incomplete"] = json!(self
                    .maintenance
                    .lock()
                    .unwrap()
                    .get(&id)
                    .and_then(Weak::upgrade)
                    .is_none_or(|log| log.partial.load(Ordering::Relaxed)));
                file.seek(SeekFrom::Start(meta.len().saturating_sub(128)))
                    .ok()?;
                let mut tail = Vec::new();
                file.take(128).read_to_end(&mut tail).ok()?;
                if let Some(last) = tail
                    .split(|b| *b == b'\n')
                    .rev()
                    .find(|s| !s.is_empty())
                    .and_then(|s| serde_json::from_slice::<Value>(s).ok())
                {
                    if last["closedAt"].is_u64() {
                        info["closedAt"] = last["closedAt"].clone();
                        info["incomplete"] = last["incomplete"].clone();
                    }
                }
                Some(info)
            })
            .collect()
    }
    fn page(&self, id: Uuid, offset: u64, end: Option<u64>) -> Option<Vec<u8>> {
        let path = self.path(id);
        if !fs::symlink_metadata(&path).ok()?.is_file() {
            return None;
        }
        let mut file = File::open(path).ok()?;
        let len = file.metadata().ok()?.len().min(LIMIT + 128);
        let end = end.unwrap_or(len).min(len);
        if offset >= end {
            return None;
        }
        file.seek(SeekFrom::Start(offset)).ok()?;
        // Little-endian snapshot length followed by raw UTF-8 JSONL. Avoid a
        // JSON number and multiple allocations for every output byte.
        let mut bytes = (end as u32).to_le_bytes().to_vec();
        file.take(PAGE.min(end - offset))
            .read_to_end(&mut bytes)
            .ok()?;
        (bytes.len() > 4).then_some(bytes)
    }

    fn search(&self, query: String) -> Vec<Value> {
        let key = self.generation.fetch_add(1, Ordering::Relaxed) + 1;
        let _guard = self.searching.lock().unwrap();
        if self.generation.load(Ordering::Relaxed) != key {
            return vec![];
        }
        let query = query.trim().to_lowercase();
        let mut hits = vec![];
        if query.is_empty() || query.len() > 512 {
            return hits;
        }
        for (id, path, _) in files(&self.dir).into_iter().take(50) {
            let Ok(file) = File::open(path) else { continue };
            let mut matches = vec![];
            let mut carry = String::new();
            for line in BufReader::new(file.take(LIMIT))
                .lines()
                .map_while(Result::ok)
            {
                if self.generation.load(Ordering::Relaxed) != key {
                    return vec![];
                }
                let Ok(row) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                let Some(data) = row["d"].as_str() else {
                    continue;
                };
                carry.push_str(&data.to_lowercase());
                if let Some(i) = carry.find(&query) {
                    matches.push(carry[i..].chars().take(120).collect::<String>());
                    if matches.len() >= 10 {
                        break;
                    }
                }
                let mut cut = carry.len().saturating_sub(query.len() - 1);
                while !carry.is_char_boundary(cut) {
                    cut += 1
                }
                carry.drain(..cut);
            }
            if !matches.is_empty() {
                hits.push(json!({"id":id,"matches":matches}));
            }
        }
        hits
    }
}

#[tauri::command]
pub async fn session_list(state: State<'_, Arc<History>>) -> Result<Vec<Value>, String> {
    let store = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.list())
        .await
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn session_page(
    state: State<'_, Arc<History>>,
    id: Uuid,
    offset: u64,
    end: Option<u64>,
) -> Result<tauri::ipc::Response, String> {
    let store = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        tauri::ipc::Response::new(store.page(id, offset, end).unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn session_search(
    state: State<'_, Arc<History>>,
    query: String,
) -> Result<Vec<Value>, String> {
    let store = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.search(query))
        .await
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn session_delete(
    state: State<'_, Arc<History>>,
    id: Option<Uuid>,
    all: bool,
) -> Result<(), String> {
    let _guard = state.maintenance.lock().unwrap();
    if all {
        for (_, file, _) in files(&state.dir) {
            fs::remove_file(file).map_err(|e| e.to_string())?
        }
    } else {
        fs::remove_file(state.path(id.ok_or("Missing id")?)).map_err(|e| e.to_string())?
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn snapshots_are_bounded_and_deleted_files_do_not_reappear() {
        let dir = tempfile::tempdir().unwrap();
        let h = History::new(dir.path().to_owned());
        let log = h.start(dir.path()).unwrap();
        log.output("hello中");
        log.output("文🌱");
        h.drain();
        let id = files(dir.path())[0].0;
        assert_eq!(h.search("中文🌱".into()).len(), 1);
        let first = h.page(id, 0, None).unwrap();
        let end = u32::from_le_bytes(first[..4].try_into().unwrap()) as u64;
        log.output("later");
        h.drain();
        assert_eq!(first, h.page(id, 0, Some(end)).unwrap());
        assert!(h.page(id, end, Some(end)).is_none());
        fs::remove_file(h.path(id)).unwrap();
        log.output("after-delete");
        drop(log);
        h.drain();
        assert!(h.list().is_empty());
    }

    #[test]
    fn broken_record_does_not_hide_valid_recordings() {
        let dir = tempfile::tempdir().unwrap();
        let h = History::new(dir.path().to_owned());
        fs::write(h.path(Uuid::new_v4()), b"partial").unwrap();
        let mut log = h.start(dir.path()).unwrap();
        let (tx, _rx) = mpsc::sync_channel(0);
        let original = std::mem::replace(&mut log.tx, tx);
        log.output("not delivered");
        assert!(log.log.partial.load(Ordering::Relaxed));
        log.tx = original;
        log.output("after overflow");
        drop(log);
        h.drain();
        let items = h.list();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["incomplete"], true);
        assert_eq!(h.search("after overflow".into()).len(), 1);
    }
}
