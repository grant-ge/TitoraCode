//! Private immutable CLI releases. No polling, global package manager or shell scripts.
mod package;
mod store;
use crate::{
    cli::Engine,
    lane::Lane,
    network::{Environment, Network},
};
use serde::Deserialize;
use std::{
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
};
use store::Store;
use tauri::{ipc::Channel, State};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

pub const SUPPORTED: bool = cfg!(all(target_os = "macos", target_arch = "aarch64"));
const IO: &str = "install_io";
type Result<T> = std::result::Result<T, String>;
static ROOT: OnceLock<PathBuf> = OnceLock::new();
static WORK: Lane = Lane::new("install_busy");
const ENGINES: [Engine; 2] = [Engine::Claude, Engine::Codex];

pub fn initialize(root: PathBuf) {
    if !SUPPORTED {
        return;
    }
    let root = ROOT.get_or_init(|| root);
    for engine in ENGINES {
        let store = Store::new(root, engine);
        if store.dir.is_dir() {
            tauri::async_runtime::spawn_blocking(move || {
                let _ = store.lock();
            });
        }
    }
}

pub fn managed(path: &Path) -> bool {
    ROOT.get().is_some_and(|root| path.starts_with(root))
}

pub fn selected(engine: Engine) -> Option<PathBuf> {
    let store = Store::new(ROOT.get()?, engine);
    store.selected()
}

fn valid(version: &str) -> bool {
    let mut parts = version.split('.');
    version.len() <= 23
        && (0..3).all(|_| {
            parts.next().is_some_and(|s| {
                (1..=7).contains(&s.len())
                    && (s == "0" || !s.starts_with('0'))
                    && s.bytes().all(|c| c.is_ascii_digit())
            })
        })
        && parts.next().is_none()
}

fn check(token: &CancellationToken) -> Result<()> {
    if token.is_cancelled() {
        Err("cancelled".into())
    } else {
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Change {
    Install { version: Option<String> },
    Activate { version: String },
    System,
}

#[derive(Debug, serde::Serialize)]
#[serde(tag = "stage", rename_all = "lowercase")]
pub enum Progress {
    Resolving,
    Downloading { bytes: u64 },
    Extracting,
    Verifying,
}

async fn change(
    store: Store,
    action: Change,
    env: Option<Environment>,
    cancel: &CancellationToken,
    report: impl Fn(Progress),
) -> Result<()> {
    check(cancel)?;
    let _lock = store.lock()?;
    let engine = store.engine;
    let stage = tempfile::Builder::new()
        .prefix(".stage-")
        .tempdir_in(&store.dir)
        .map_err(|_| IO)?;
    let version = match &action {
        Change::System => {
            let system = engine.system_executable()?;
            report(Progress::Verifying);
            tokio::select! {
                _=cancel.cancelled()=>return Err("cancelled".into()),
                version=crate::cli::probe_with_timeout(&system,std::time::Duration::from_secs(30))=>{
                    if version.is_none_or(|v|v.trim().is_empty()){return Err("probe_failed".into())}
                }
            }
            check(cancel)?;
            return store.activate(None, None);
        }
        Change::Activate { version }
        | Change::Install {
            version: Some(version),
        } => version.clone(),
        Change::Install { version: None } => {
            report(Progress::Resolving);
            tokio::select! {
                _=cancel.cancelled()=>return Err("cancelled".into()),
                v=package::latest(engine,env.as_ref().ok_or("network_unavailable")?,stage.path())=>v?
            }
        }
    };
    if !valid(&version) {
        return Err("invalid_version".into());
    }
    let mut staged = None;
    let dir = if store.executable(&version).is_some() {
        store.dir.join(&version)
    } else {
        if matches!(action, Change::Activate { .. }) {
            return Err("cli_missing".into());
        }
        let archive = stage.path().join("archive");
        report(Progress::Downloading { bytes: 0 });
        let download = package::download(
            engine,
            &version,
            env.as_ref().ok_or("network_unavailable")?,
            stage.path(),
        );
        let hash = tokio::select! {
            _ = cancel.cancelled() => return Err("cancelled".into()),
            result = crate::transfer::observe(&archive, download, |bytes|report(Progress::Downloading{bytes})) => result?
        };
        report(Progress::Extracting);
        let release = stage.path().join("release");
        let token = cancel.clone();
        let dest = release.clone();
        tokio::task::spawn_blocking(move || {
            package::extract(engine, &archive, &hash, &dest, &token)
        })
        .await
        .map_err(|_| IO)??;
        staged = Some(release.clone());
        release
    };
    report(Progress::Verifying);
    tokio::select! {
        _=cancel.cancelled()=>return Err("cancelled".into()),
        result=package::verify(engine,&version,&dir)=>result?
    };
    check(cancel)?;
    store.activate(Some(version), staged.as_deref())
}

pub fn cancel_current() {
    WORK.cancel(None)
}

#[tauri::command]
pub fn cli_cancel_change(request: Uuid) {
    WORK.cancel(Some(request))
}

#[tauri::command]
pub async fn cli_change(
    network: State<'_, Arc<Network>>,
    request: Uuid,
    engine: Engine,
    action: Change,
    progress: Channel<Progress>,
) -> Result<()> {
    let store = Store::new(ROOT.get().ok_or(IO)?, engine);
    let job = WORK.begin(request)?;
    let env = if matches!(action, Change::Install { .. }) {
        Some(network.auxiliary_environment()?)
    } else {
        None
    };
    change(store, action, env, &job.1, |s| {
        let _ = progress.send(s);
    })
    .await
}

#[tauri::command]
pub async fn cli_versions(engine: Engine) -> Result<serde_json::Value> {
    let store = Store::new(ROOT.get().ok_or(IO)?, engine);
    let system = engine.system_executable().ok();
    let state = store.selection();
    let version = match &system {
        // The current tool is already probed by cli_info. Only probe the
        // alternative here when it can be selected from a managed release.
        Some(path) if state.current.is_some() => crate::cli::probe_version(path).await,
        _ => None,
    };
    Ok(
        serde_json::json!({"system":system,"systemVersion":version,"current":state.current,"previous":state.previous,"installed":store.installed()}),
    )
}

#[cfg(test)]
mod tests;
