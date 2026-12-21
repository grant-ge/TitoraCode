//! User-initiated macOS disk image updates. Never replace a running app,
//! stop terminals, elevate the host, or install a helper from renderer input.
mod cache;
mod catalog;
mod verify;

use crate::{
    lane::Lane,
    network::{Environment, Network},
    transfer::{self, Source},
};
use catalog::{Asset, Catalog};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::{ipc::Channel, State};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

pub const SUPPORTED: bool = cfg!(all(target_os = "macos", target_arch = "aarch64"));
const IO: &str = "install_io";
type Result<T> = std::result::Result<T, String>;
static WORK: Lane = Lane::new("update_busy");

pub struct Updates {
    dir: PathBuf,
    channel: &'static str,
    current: Version,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Action {
    Inspect,
    Check,
    Download { asset: Asset },
    Open { asset: Asset },
}

#[derive(Serialize)]
#[serde(tag = "stage", rename_all = "lowercase")]
pub enum Progress {
    Checking,
    Downloading { bytes: u64 },
    Verifying,
}

#[derive(Serialize)]
pub struct Snapshot {
    channel: &'static str,
    current: String,
    cached: Vec<Asset>,
    catalog: Option<Catalog>,
}

impl Updates {
    pub fn new(dir: PathBuf, id: &str, current: Version) -> Self {
        let channel = match id {
            "com.titora.code.preview" => "preview",
            "com.titora.code" => "stable",
            _ => "unsupported",
        };
        Self {
            dir,
            channel,
            current,
        }
    }

    async fn check(&self, env: &Environment, folder: &Path) -> Result<Catalog> {
        let path = folder.join("catalog.json");
        transfer::fetch(Source::GitHub, env, &self.endpoint(), &path, 1 << 20, 20).await?;
        self.catalog(&fs::read(path).map_err(|_| IO)?)
    }

    async fn run(
        &self,
        action: Action,
        env: Option<Environment>,
        cancel: &CancellationToken,
        report: impl Fn(Progress),
    ) -> Result<Snapshot> {
        if !SUPPORTED || self.channel == "unsupported" {
            return Err("update_unsupported".into());
        }
        let _lock = self.lock()?;
        let mut catalog = None;
        match action {
            Action::Inspect => {}
            Action::Open { asset } => {
                if !asset.valid() || !self.cached()?.contains(&asset) {
                    return Err("update_corrupt".into());
                }
                let path = self.dir.join(asset.filename());
                report(Progress::Verifying);
                tokio::select! {
                    biased;
                    _=cancel.cancelled()=>return Err("cancelled".into()),
                    result=self.verify(&path,&asset,cancel)=>result?
                }
                if cancel.is_cancelled() {
                    return Err("cancelled".into());
                }
                verify::open(&path).await?;
            }
            Action::Check | Action::Download { .. } => {
                let stage = tempfile::Builder::new()
                    .prefix(".stage-")
                    .tempdir_in(&self.dir)
                    .map_err(|_| IO)?;
                let env = env.as_ref().ok_or("network_unavailable")?;
                report(Progress::Checking);
                let releases = tokio::select! {
                    _=cancel.cancelled()=>return Err("cancelled".into()),
                    result=self.check(env,stage.path())=>result?
                };
                if let Action::Download { asset } = action {
                    // Pin exactly the candidate previously shown to the user.
                    if !releases.offers(&asset) {
                        return Err("release_changed".into());
                    }
                    let path = stage.path().join("candidate.dmg");
                    report(Progress::Downloading { bytes: 0 });
                    let url = self.download_url(&asset);
                    let download =
                        transfer::fetch(Source::GitHub, env, &url, &path, asset.size, 1200);
                    tokio::select! {
                        _=cancel.cancelled()=>return Err("cancelled".into()),
                        result=transfer::observe(&path,download,|bytes|report(Progress::Downloading{bytes}))=>result?
                    }
                    report(Progress::Verifying);
                    tokio::select! {
                        _=cancel.cancelled()=>return Err("cancelled".into()),
                        result=self.verify(&path,&asset,cancel)=>result?
                    }
                    if cancel.is_cancelled() {
                        return Err("cancelled".into());
                    }
                    self.commit(&path, &asset)?;
                }
                catalog = Some(releases);
            }
        }
        Ok(Snapshot {
            channel: self.channel,
            current: self.current.to_string(),
            cached: self.cached()?,
            catalog,
        })
    }
}

pub fn cancel_current() {
    WORK.cancel(None)
}
#[tauri::command]
pub fn cancel_release(request: Uuid) {
    WORK.cancel(Some(request))
}

#[tauri::command]
pub async fn app_release(
    host: State<'_, Updates>,
    network: State<'_, Arc<Network>>,
    request: Uuid,
    action: Action,
    progress: Channel<Progress>,
) -> Result<Snapshot> {
    let job = WORK.begin(request)?;
    let env = if matches!(action, Action::Check | Action::Download { .. }) {
        Some(network.auxiliary_environment()?)
    } else {
        None
    };
    host.run(action, env, &job.1, |s| {
        let _ = progress.send(s);
    })
    .await
}

#[cfg(test)]
mod tests;
