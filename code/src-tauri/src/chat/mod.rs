mod runner;
mod store;
use crate::cli::{self, Engine};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use store::{Meta, Store};
use tauri::{ipc::Channel, State};
use tokio::sync::watch;
use uuid::Uuid;

struct Job {
    cancel: watch::Sender<bool>,
    pid: Mutex<Option<u32>>,
}
pub struct Chats {
    store: Store,
    active: Mutex<HashMap<Uuid, Arc<Job>>>,
}
struct Lease<'a> {
    chats: &'a Chats,
    id: Uuid,
    job: Arc<Job>,
}
impl Drop for Lease<'_> {
    fn drop(&mut self) {
        self.chats.active.lock().unwrap().remove(&self.id);
    }
}

impl Chats {
    #[cfg(target_os = "macos")]
    pub fn running(&self) -> usize {
        self.active.lock().unwrap().len()
    }
    pub fn new(path: PathBuf) -> Self {
        Self {
            store: Store(path),
            active: Mutex::new(HashMap::new()),
        }
    }
    fn acquire(&self, id: Uuid) -> Result<Lease<'_>, String> {
        let mut active = self.active.lock().unwrap();
        if active.contains_key(&id) {
            return Err("busy".into());
        }
        if active.len() >= 5 {
            return Err("too_many_concurrent_chats".into());
        }
        let job = Arc::new(Job {
            cancel: watch::channel(false).0,
            pid: Mutex::new(None),
        });
        active.insert(id, job.clone());
        Ok(Lease {
            chats: self,
            id,
            job,
        })
    }
    pub fn stop_all(&self, exiting: bool) {
        for job in self.active.lock().unwrap().values() {
            job.cancel.send_replace(true);
            if exiting {
                if let Some(pid) = *job.pid.lock().unwrap() {
                    cli::stop_group(pid)
                }
            }
        }
    }
    async fn disk<T: Send + 'static>(
        self: &Arc<Self>,
        f: impl FnOnce(&Store) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let owner = self.clone();
        tauri::async_runtime::spawn_blocking(move || f(&owner.store))
            .await
            .map_err(|_| "storage_error")?
    }
}
type Shared<'a> = State<'a, Arc<Chats>>;

#[tauri::command]
pub async fn chat_list(state: Shared<'_>) -> Result<Vec<Meta>, String> {
    state.disk(|store| Ok(store.list())).await
}
#[tauri::command]
pub async fn chat_create(state: Shared<'_>, cwd: PathBuf, engine: Engine) -> Result<Meta, String> {
    state.disk(move |store| store.create(cwd, engine)).await
}
#[tauri::command]
pub async fn chat_history(
    state: Shared<'_>,
    id: Uuid,
    before: Option<usize>,
) -> Result<Value, String> {
    state.disk(move |store| store.history(id, before)).await
}
#[tauri::command]
pub async fn chat_rename(state: Shared<'_>, id: Uuid, title: String) -> Result<(), String> {
    let _lease = state.acquire(id)?;
    state.disk(move |store| store.rename(id, title)).await
}
#[tauri::command]
pub async fn chat_delete(state: Shared<'_>, id: Uuid) -> Result<(), String> {
    let _lease = state.acquire(id)?;
    state.disk(move |store| store.delete(id)).await
}
#[tauri::command]
pub fn chat_cancel(state: Shared<'_>, id: Uuid) {
    if let Some(job) = state.active.lock().unwrap().get(&id) {
        job.cancel.send_replace(true);
    }
}
#[tauri::command]
pub async fn chat_send(
    state: Shared<'_>,
    id: Uuid,
    text: String,
    output: Channel<Value>,
    network: State<'_, Arc<crate::Network>>,
) -> Result<(), String> {
    if text.trim().is_empty() || text.len() > 100 * 1024 {
        return Err("invalid_text".into());
    }
    let lease = state.acquire(id)?;
    let meta = state.disk(move |store| store.prepare(id)).await?;
    let (session, answer) = runner::run(
        &meta,
        &text,
        network.auxiliary_environment()?,
        lease.job.cancel.subscribe(),
        &lease.job.pid,
        |delta| {
            output
                .send(json!({"delta":delta}))
                .map_err(|_| "cancelled".into())
        },
    )
    .await?;
    state
        .disk(move |store| store.commit(id, session, text, answer))
        .await?;
    drop(lease);
    // Use the same ordered channel as the deltas, including the completion
    // marker. Tauri may deliver large channel payloads after an invoke returns.
    output
        .send(json!({"done":true}))
        .map_err(|_| "cancelled".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn one_turn_per_chat_and_bounded_global_concurrency() {
        let chats = Chats::new(PathBuf::new());
        let id = Uuid::new_v4();
        let lease = chats.acquire(id).unwrap();
        assert!(matches!(chats.acquire(id),Err(e) if e=="busy"));
        let others: Vec<_> = (0..4)
            .map(|_| chats.acquire(Uuid::new_v4()).unwrap())
            .collect();
        assert!(chats.acquire(Uuid::new_v4()).is_err());
        chats.stop_all(false);
        assert!(*lease.job.cancel.borrow());
        drop(others);
        drop(lease);
        assert!(chats.acquire(id).is_ok());
    }
}
