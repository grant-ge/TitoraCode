pub mod access;
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
pub(crate) mod browser_route;
mod core;
mod gateway;
mod http;
mod library;
mod policy;
mod power;
mod profile;
mod region;
pub mod service;
pub(crate) mod supervisor;
mod system;
mod tunnel;
#[cfg(any(target_os = "linux", test))]
mod uplink;
#[cfg(any(windows, target_os = "linux"))]
pub(crate) use tunnel::route_process::recover_desktop;
mod vault;

use self::library::{Key, Library};
use self::{core::Core, gateway::Gateway, http::Probe, profile::*, vault::Vault};
pub use gateway::Environment;
pub(crate) use gateway::Launch;
use region::Regional;
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, Weak,
    },
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, Emitter, State};
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

fn isolated() -> bool {
    cfg!(debug_assertions) && std::env::var_os("TITORA_TAURI_SMOKE").is_some()
}

const SUPPORTED: bool = cfg!(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(any(windows, target_os = "linux"), target_arch = "x86_64")
));

struct Live {
    core: Arc<Core>,
    #[cfg(target_os = "linux")]
    unbound: Option<Arc<Core>>,
    saved: Saved,
    probe: Option<Probe>,
}

#[derive(Default)]
struct Data {
    power: power::Power,
    access: access::Access,
    live: Option<Live>,
    library: Option<Arc<Library>>,
    draft: Option<Arc<Snapshot>>,
    stage: Option<&'static str>,
    error: Option<String>,
    version: u64,
}

impl Data {
    fn extras(&self) -> bool {
        self.library
            .as_ref()
            .is_some_and(|b| b.settings.policy.extras)
    }
    fn commit_library(&mut self, book: Arc<Library>) {
        // Saved catalogs must be reachable only through the library, so
        // replacing or deleting a profile also retires its old snapshot.
        if self
            .draft
            .as_ref()
            .is_some_and(|s| book.snapshot(s.catalog.id).is_some())
        {
            self.draft = None;
        }
        self.library = Some(book);
    }
}

use crate::lane::Lane;

pub struct Network {
    binary: PathBuf,
    vault: Arc<Vault>,
    data: Mutex<Data>,
    gateway: Gateway,
    tunnel: tunnel::Tunnel,
    work: Lane,
    preview: Lane,
    children: Mutex<Vec<Weak<Core>>>,
    closing: AtomicBool,
}

impl Network {
    pub fn new(binary: PathBuf, root: PathBuf) -> Self {
        Self {
            binary,
            vault: Arc::new(Vault::new(root.join("network-v2.enc"), isolated())),
            data: Mutex::new(Data::default()),
            gateway: Gateway::new(),
            tunnel: tunnel::Tunnel::default(),
            work: Lane::new("network_busy"),
            preview: Lane::new("network_busy"),
            children: Mutex::new(vec![]),
            closing: AtomicBool::new(false),
        }
    }

    pub fn tunnel_capable(&self) -> bool {
        cfg!(all(
            any(windows, target_os = "linux"),
            target_arch = "x86_64"
        )) && self.available()
            || cfg!(target_os = "macos")
                && (isolated()
                    || (self.binary == std::path::Path::new(titora_tunnel::USER_CORE)
                        && std::path::Path::new(titora_tunnel::SERVICE).exists()))
    }

    #[cfg(any(windows, target_os = "linux"))]
    pub(crate) fn browser_needs_choice(&self) -> bool {
        let d = self.data.lock().unwrap();
        d.live.is_none()
            && d.error.is_none()
            && d.stage.is_none()
            && d.library
                .as_ref()
                .map_or_else(|| self.vault.exists(), |book| book.current().is_some())
    }

    pub fn available(&self) -> bool {
        SUPPORTED && self.binary.is_file()
    }
    #[cfg(debug_assertions)]
    pub fn crash_for_test(&self) {
        if let Some(live) = &self.data.lock().unwrap().live {
            live.core.crash_for_test();
        }
    }
    pub fn detach(&self) {
        self.preview.cancel_page();
        self.work.cancel_page()
    }
    fn cancel_all(&self) {
        self.preview.cancel(None);
        self.work.cancel(None)
    }
    pub fn shutdown(&self) {
        self.closing.store(true, Ordering::Release);
        self.data.lock().unwrap().power.sleep();
        self.cancel_all();
        self.tunnel.shutdown();
        self.data.lock().unwrap().access = Default::default();
        self.gateway.close();
        for core in self
            .children
            .lock()
            .unwrap()
            .iter()
            .filter_map(Weak::upgrade)
        {
            core.stop()
        }
        self.data.lock().unwrap().live.take();
    }

    // Browser creation and route changes use the same mutation lane. The
    // renderer never receives the authenticated endpoint or chooses a route.
    pub(crate) fn with_browser_route<T>(
        &self,
        open: impl FnOnce(Launch<'_>) -> Result<T, String>,
    ) -> Result<T, String> {
        self.browser_route(false, open)
    }

    pub(crate) fn with_login_route<T>(
        &self,
        open: impl FnOnce(Launch<'_>) -> Result<T, String>,
    ) -> Result<T, String> {
        self.browser_route(true, open)
    }

    fn browser_route<T>(
        &self,
        auxiliary: bool,
        open: impl FnOnce(Launch<'_>) -> Result<T, String>,
    ) -> Result<T, String> {
        let _job = self.work.begin(Uuid::new_v4())?;
        open(self.launch_context(auxiliary)?)
    }

    pub fn auxiliary_environment(&self) -> Result<Environment, String> {
        self.launch_context(true).map(Launch::environment)
    }
    pub fn environment(&self) -> Result<Environment, String> {
        self.launch_context(false).map(Launch::environment)
    }

    fn launch_context(&self, auxiliary: bool) -> Result<Launch<'_>, String> {
        let d = self.data.lock().unwrap();
        let routed = !auxiliary || d.extras();
        if self.closing.load(Ordering::Acquire)
            || d.power.paused()
            || d.stage.is_some()
            || (routed && d.error.is_some())
        {
            return Err("network_unavailable".into());
        }
        let (proxy, regional) = match d.live.as_ref().filter(|_| routed) {
            Some(live) if live.core.running() => {
                let probe = live.probe.as_ref().ok_or("network_unavailable")?;
                let port = self.gateway.port().ok_or("network_unavailable")?;
                (Some((port, self.gateway.password())), probe.regional)
            }
            Some(_) => return Err("network_unavailable".into()),
            None => (None, Regional::System),
        };
        Ok(Launch {
            version: d.version,
            proxy,
            regional,
        })
    }

    fn state(&self) -> Value {
        let d = self.data.lock().unwrap();
        let live = d.live.as_ref();
        let profile = live.map(|l| &l.saved.profile).or_else(|| {
            d.library
                .as_ref()
                .and_then(|book| book.current())
                .map(|s| &s.profile)
        });
        let stage = if d.power.paused() && live.is_some() {
            Some("verifying")
        } else {
            d.stage
        };
        let phase = if stage.is_some() {
            "connecting"
        } else if live.is_some() {
            "on"
        } else if d.error.is_some() {
            "error"
        } else {
            "off"
        };
        let probe = live
            .filter(|_| !d.power.paused())
            .and_then(|l| l.probe.as_ref());
        let regional = probe.map(|p| p.regional).unwrap_or_default();
        json!({
            "phase": phase, "enabled": live.is_some(), "version": d.version, "stage": stage,
            "error": d.error.as_deref().unwrap_or_default(),
            "hasProfile": d.library.as_ref().map_or_else(|| self.vault.exists(), |book| book.current().is_some()),
            "profiles": d.library.as_ref().map(|book| book.summary()),
            "choice": profile.and_then(|p|p.choice.as_ref()),
            "regional": regional,
            "appProxy": {
                "tunnel": self.tunnel.status(),
                "access":d.access.summary(),
                "mode":d.library.as_ref().map(|b|b.settings.policy.mode),
                "extras":d.extras(),
                "key": regional.key(live.is_some()),
                "actualIp": probe.map(|p|&p.ip), "latencyMs": probe.map(|p|p.latency)
            }
        })
    }
    fn publish(&self, app: &AppHandle) {
        let _ = app.emit("network-changed", self.state());
    }
    // Final states enable more actions in the UI. Finish cleanup and release
    // the mutation lane before notifying listeners that can immediately retry.
    fn finish(&self, app: &AppHandle, job: crate::lane::Job<'_>) {
        drop(job);
        self.publish(app);
    }

    fn stage(&self, app: &AppHandle, stage: &'static str) {
        self.data.lock().unwrap().stage = Some(stage);
        self.publish(app);
    }

    async fn library(&self) -> Result<Arc<Library>, String> {
        if let Some(book) = self.data.lock().unwrap().library.clone() {
            return Ok(book);
        }
        let vault = self.vault.clone();
        let loaded = tauri::async_runtime::spawn_blocking(move || vault.load())
            .await
            .map_err(|_| "storage_error")??
            .unwrap_or_default();
        // Concurrent first reads must never replace a more recent commit.
        Ok(self
            .data
            .lock()
            .unwrap()
            .library
            .get_or_insert_with(|| Arc::new(loaded))
            .clone())
    }

    async fn persist(&self, book: &Arc<Library>) -> Result<(), String> {
        let copy = book.clone();
        let vault = self.vault.clone();
        tauri::async_runtime::spawn_blocking(move || vault.save(&copy))
            .await
            .map_err(|_| "storage_error")?
    }

    fn snapshot(&self, id: Uuid) -> Result<Arc<Snapshot>, String> {
        let d = self.data.lock().unwrap();
        d.draft
            .as_ref()
            .filter(|s| s.catalog.id == id)
            .or_else(|| d.library.as_ref()?.snapshot(id))
            .cloned()
            .ok_or_else(|| "refresh_subscription".into())
    }

    fn resolve(&self, profile: Profile) -> Result<Saved, String> {
        let snapshot = profile
            .choice
            .as_ref()
            .map(|v| self.snapshot(v.id))
            .transpose()?;
        let saved = Saved { profile, snapshot };
        saved.validate()?;
        Ok(saved)
    }

    async fn launch(
        self: &Arc<Self>,
        profile: Profile,
        snapshot: Option<Arc<Snapshot>>,
        active: Option<(String, policy::Settings)>,
    ) -> Result<Arc<Core>, String> {
        self.launch_with_interface(profile, snapshot, active, None)
            .await
    }

    async fn launch_with_interface(
        self: &Arc<Self>,
        profile: Profile,
        snapshot: Option<Arc<Snapshot>>,
        active: Option<(String, policy::Settings)>,
        _uplink: Option<String>,
    ) -> Result<Arc<Core>, String> {
        let with_relay = !profile.tunnel_url.is_empty();
        let owner = self.clone();
        let core = tauri::async_runtime::spawn_blocking(move || {
            if !owner.available() {
                return Err("core_missing".into());
            }
            if owner.closing.load(Ordering::Acquire) {
                return Err("cancelled".to_owned());
            }
            let source = snapshot.as_deref();
            let core = Arc::new(Core::spawn(
                &owner.binary,
                &profile,
                source.and_then(|s| s.nodes.as_deref()),
                source.and_then(|s| s.relay.as_deref()),
                active.as_ref().map(|(password, s)| (password.as_str(), s)),
                #[cfg(target_os = "linux")]
                _uplink.as_deref(),
            )?);
            // Never hold the shutdown registry over process startup or IPC.
            let mut children = owner.children.lock().unwrap();
            if owner.closing.load(Ordering::Acquire) {
                return Err("cancelled".into());
            }
            children.retain(|child| child.strong_count() > 0);
            children.push(Arc::downgrade(&core));
            Ok(core)
        })
        .await
        .map_err(|_| "core_failed")??;
        core.ready(with_relay).await?;
        Ok(core)
    }

    async fn import(self: &Arc<Self>, profile: Profile) -> Result<Catalog, String> {
        profile.validate()?;
        let nodes = if profile.subscription()? {
            Some(http::download(&profile.proxy_url).await?)
        } else {
            None
        };
        let relay = if profile.tunnel_url.is_empty() {
            None
        } else {
            Some(http::download(&profile.tunnel_url).await?)
        };
        if nodes.is_none() && relay.is_none() {
            return Err("invalid_nodes".into());
        }
        let mut source = Arc::new(Snapshot {
            origin: profile.origin(),
            nodes,
            relay,
            catalog: Catalog {
                id: Uuid::new_v4(),
                nodes: vec![],
                relay: vec![],
            },
        });
        let core = self.launch(profile, Some(source.clone()), None).await?;
        let catalog = core
            .catalog(source.nodes.is_some(), source.relay.is_some())
            .await?;
        Arc::get_mut(&mut source).ok_or("network_busy")?.catalog = catalog.clone();
        self.data.lock().unwrap().draft = Some(source);
        Ok(catalog)
    }

    async fn measure(
        self: &Arc<Self>,
        id: Uuid,
        group: Group,
        relay: Option<String>,
        progress: Channel<usize>,
    ) -> Result<Vec<Value>, String> {
        let source = self.snapshot(id)?;
        let profile = Profile {
            key: None,
            name: String::new(),
            proxy_url: source.origin.0.clone(),
            tunnel_url: source.origin.1.clone(),
            region: "auto".into(),
            choice: None,
            exit_ip: String::new(),
        };
        let core = self.launch(profile, Some(source.clone()), None).await?;
        if matches!(group, Group::Nodes) && source.relay.is_some() {
            let via = relay
                .filter(|v| source.catalog.relay.contains(v))
                .ok_or("missing_node")?;
            core.select(RELAY, &via).await?;
        }
        let mut results = vec![];
        let mut workers = JoinSet::new();
        let mut names = group.names(&source.catalog).iter();
        loop {
            while workers.len() < 4 {
                let Some(name) = names.next().cloned() else {
                    break;
                };
                let core = core.clone();
                workers.spawn(async move {
                    let delay = core.delay(group, &name).await;
                    (name, delay)
                });
            }
            let Some(result) = workers.join_next().await else {
                break;
            };
            results.push(result.map_err(|_| "controller")?);
            progress.send(results.len()).map_err(|_| "cancelled")?;
        }
        if !core.running() {
            return Err("core_failed".into());
        }
        let responsive = core.responsive(group).await?;
        for (name, delay) in &mut results {
            if !responsive.contains(name) {
                *delay = None;
            }
        }
        results.sort_by_key(|(_, delay)| delay.unwrap_or(u64::MAX));
        Ok(results
            .into_iter()
            .map(|(name, delay)| json!({"name":name,"delay":delay}))
            .collect())
    }

    async fn check(&self, core: &Core, p: &Profile) -> Result<Probe, String> {
        let probe = http::verify_route(&core.probe_url(), &p.exit_ip, &p.region).await?;
        if !core.running() {
            return Err("core_failed".into());
        }
        Ok(probe)
    }

    // A new subscription runs in isolation. Only a same-source switch may
    // mutate the live selector, with new proxy connections gated until verified.
    async fn connect(
        self: &Arc<Self>,
        app: &AppHandle,
        saved: Saved,
        cancel: &CancellationToken,
        commit: Option<Arc<Library>>,
    ) -> Result<(), String> {
        saved.validate()?;
        if cancel.is_cancelled() {
            return Err("cancelled".into());
        }
        // Keep active browsers and device leases on the old verified route
        // until a separate candidate passes. The work lane prevents new opens.
        let current = self.library().await?;
        let settings = commit.as_ref().unwrap_or(&current).settings.clone();
        let stage_separately = self.tunnel.has_lease()
            || crate::browser::browser_has_windows()
            || settings.revision != current.settings.revision
            || self.data.lock().unwrap().access.active();
        let prior = self
            .data
            .lock()
            .unwrap()
            .live
            .as_ref()
            .filter(|_| !stage_separately)
            .and_then(|l| {
                let current = &l.saved.profile;
                (current.origin() == saved.profile.origin()
                    && current.choice.as_ref().map(|c| c.id)
                        == saved.profile.choice.as_ref().map(|c| c.id)
                    && l.core.running())
                .then(|| (l.core.clone(), current.clone()))
            });
        self.stage(
            app,
            if prior.is_some() {
                "switching"
            } else {
                "preparing"
            },
        );
        if prior.is_some() {
            self.gateway.route(0)
        }
        let candidate = async {
            self.gateway.bind().await?;
            let access = access::Access::prepare(self, &settings.policy).await?;
            let core = match &prior {
                Some((core, _)) => core.clone(),
                None => {
                    self.launch(
                        saved.profile.clone(),
                        saved.snapshot.clone(),
                        Some((self.gateway.password().to_owned(), settings.clone())),
                    )
                    .await?
                }
            };
            if let Some(ports) = &core.exports {
                ports.check(settings.credential).await?
            }
            core.apply(&saved.profile).await?;
            #[cfg(target_os = "linux")]
            let bound = if self.tunnel.has_lease() && !self.tunnel.system() {
                self.quic_core(&core, &saved, &settings).await?
            } else {
                None
            };
            #[cfg(not(target_os = "linux"))]
            let bound: Option<Arc<Core>> = None;
            self.stage(app, "verifying");
            let probe = self
                .check(bound.as_ref().unwrap_or(&core), &saved.profile)
                .await?;
            Ok::<_, String>((core, bound, probe, access))
        };
        let result = tokio::select! {
            biased;
            _=cancel.cancelled()=>Err("cancelled".to_owned()),
            r=candidate=>r,
        };
        if result.is_ok() {
            crate::login::cancel_current();
            crate::versions::cancel_current();
            crate::updates::cancel_current();
            if stage_separately {
                crate::browser::close(app).await?;
            }
        }
        // Persistence is the commit point. Cancellation cannot split the
        // on-disk choice from the verified route.
        let result = match (result, &commit) {
            (Ok(_), _) if cancel.is_cancelled() => Err("cancelled".into()),
            (Ok(pair), Some(book)) => self.persist(book).await.map(|_| pair),
            (other, _) => other,
        };
        match result {
            Ok((base, bound, probe, access)) => {
                let mut d = self.data.lock().unwrap();
                if let Some(book) = commit {
                    d.commit_library(book);
                }
                let (core, _unbound) = match bound {
                    Some(core) if self.tunnel.has_lease() => (core, Some(base)),
                    _ => (base, None),
                };
                d.version += 1;
                d.error = None;
                d.access = access;
                if !d.power.paused() {
                    d.access.activate(&core);
                    self.gateway.route(core.port);
                }
                let previous = d.live.replace(Live {
                    core,
                    #[cfg(target_os = "linux")]
                    unbound: _unbound,
                    saved,
                    probe: Some(probe),
                });
                // The last owner may need to wait for the supervisor. Never
                // hold the UI's snapshot lock during process cleanup.
                drop(d);
                drop(previous);
                Ok(())
            }
            Err(err) => {
                if let Some((core, profile)) = prior {
                    let restore = async {
                        core.apply(&profile).await?;
                        self.check(&core, &profile).await
                    };
                    match tokio::time::timeout(Duration::from_secs(16), restore).await {
                        Ok(Ok(probe)) => {
                            let mut d = self.data.lock().unwrap();
                            if let Some(live) = &mut d.live {
                                live.probe = Some(probe)
                            }
                            if !d.power.paused() {
                                self.gateway.route(core.port);
                            }
                        }
                        _ => {
                            self.tunnel.interrupt().await;
                            let mut d = self.data.lock().unwrap();
                            d.access = Default::default();
                            d.live = None;
                            d.error = Some("rollback_failed".into());
                            return Err("rollback_failed".into());
                        }
                    }
                }
                Err(err)
            }
        }
    }
}

type Host<'a> = State<'a, Arc<Network>>;

fn monitor(app: AppHandle, service: &Arc<Network>, version: u64) {
    let owner = Arc::downgrade(service);
    tauri::async_runtime::spawn(async move {
        let mut recovered = false;
        let mut current = version;
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let Some(net) = owner.upgrade() else { return };
            if net.closing.load(Ordering::Acquire) {
                return;
            }
            // Do not enumerate interfaces while holding the UI snapshot lock.
            let nic = net.data.lock().unwrap().access.interface();
            let missing = nic.filter(|i| !i.present());
            let (job, retired) = {
                let mut d = net.data.lock().unwrap();
                if d.version != current {
                    return;
                }
                if d.access.retire_missing(missing) {
                    drop(d);
                    net.publish(&app);
                    continue;
                }
                let Some(live) = &d.live else { return };
                if d.power.paused() || live.core.running() {
                    continue;
                }
                // Healthy and superseded monitors never occupy the mutation lane.
                let Ok(job) = net.work.begin_host() else {
                    continue;
                };
                d.access = Default::default();
                net.gateway.route(0);
                d.error = Some("core_failed".into());
                (job, d.live.take().unwrap())
            };
            let saved = retired.saved;
            drop(retired.core);
            crate::login::cancel_current();
            crate::versions::cancel_current();
            crate::updates::cancel_current();
            let _ = tokio::join!(net.tunnel.interrupt(), crate::browser::close(&app));
            if recovered {
                net.finish(&app, job);
                return;
            }
            let result = net.connect(&app, saved, &job.1, None).await;
            {
                let mut d = net.data.lock().unwrap();
                d.stage = None;
                current = d.version;
                if let Err(err) = &result {
                    d.error = Some(err.clone())
                }
            }
            net.finish(&app, job);
            if result.is_err() {
                return;
            }
            recovered = true;
        }
    });
}

#[tauri::command]
pub fn network_state(host: Host<'_>) -> Value {
    host.state()
}

#[tauri::command]
pub async fn network_profiles(host: Host<'_>) -> Result<Value, String> {
    Ok(host.library().await?.summary())
}

#[tauri::command]
pub async fn network_profile(host: Host<'_>, id: Option<Uuid>) -> Result<Option<Profile>, String> {
    let book = host.library().await?;
    match id {
        Some(id) => book
            .get(id)
            .map(|s| Some(s.profile.clone()))
            .ok_or_else(|| "stale_profile".into()),
        None => Ok(book.current().map(|s| s.profile.clone())),
    }
}

#[tauri::command]
pub fn network_cancel(host: Host<'_>, job: Option<Uuid>) {
    if job.is_some() {
        host.preview.cancel(job)
    } else {
        host.work.cancel(None)
    }
}

#[tauri::command]
pub fn network_catalog(host: Host<'_>, id: Uuid) -> Result<Catalog, String> {
    Ok(host.snapshot(id)?.catalog.clone())
}

#[tauri::command]
pub async fn network_import(
    host: Host<'_>,
    job: Uuid,
    profile: Profile,
) -> Result<Catalog, String> {
    let op = host.preview.begin(job)?;
    if host.data.lock().unwrap().power.paused() {
        return Err("network_unavailable".into());
    }
    tokio::select! {biased; _=op.1.cancelled()=>Err("cancelled".into()), r=host.import(profile)=>r}
}

#[tauri::command]
pub async fn network_measure(
    host: Host<'_>,
    job: Uuid,
    id: Uuid,
    group: Group,
    relay: Option<String>,
    progress: Channel<usize>,
) -> Result<Vec<Value>, String> {
    let op = host.preview.begin(job)?;
    if host.data.lock().unwrap().power.paused() {
        return Err("network_unavailable".into());
    }
    tokio::select! {biased; _=op.1.cancelled()=>Err("cancelled".into()), r=host.measure(id,group,relay,progress)=>r}
}

#[tauri::command]
pub async fn network_tunnel(
    app: AppHandle,
    host: Host<'_>,
    enabled: bool,
    system: Option<bool>,
    recover_port: Option<u16>,
) -> Result<(), String> {
    if recover_port.is_some() && (!cfg!(target_os = "linux") || !enabled || system != Some(true)) {
        return Err("invalid_address".into());
    }
    let job = host.work.begin(Uuid::new_v4())?;
    let result = if enabled {
        host.inner()
            .start_tunnel(&app, &job.1, system.unwrap_or(false), recover_port)
            .await
    } else {
        host.tunnel.release().await
    };
    host.finish(&app, job);
    result
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Save,
    Remove,
    Switch,
    Enable,
    Select,
    Resume,
    Stop,
    Test,
}

// A node and routing change from the toolbar must be verified together.
// The revision of the live session guards against applying an old draft.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RouteEdit {
    version: u64,
    mode: Option<policy::Mode>,
}

#[tauri::command]
pub async fn network_action(
    app: AppHandle,
    host: Host<'_>,
    action: Action,
    profile: Option<Profile>,
    choice: Option<Choice>,
    key: Option<Key>,
    route: Option<RouteEdit>,
) -> Result<Option<Key>, String> {
    let mut written = None;
    let job = host.work.begin(Uuid::new_v4())?;
    if route.is_some() && !matches!(action, Action::Select | Action::Switch) {
        return Err("invalid_address".into());
    }
    if !matches!(action, Action::Stop) && host.data.lock().unwrap().power.paused() {
        return Err("network_busy".into());
    }
    match action {
        Action::Stop => {
            crate::login::cancel_current();
            crate::versions::cancel_current();
            crate::updates::cancel_current();
            // A stalled window must never prevent release of the system route.
            let (released, closed) =
                tokio::join!(host.tunnel.release(), crate::browser::close(&app));
            host.gateway.route(0);
            let mut d = host.data.lock().unwrap();
            d.access = Default::default();
            let retired = d.live.take();
            d.error = None;
            d.stage = None;
            d.version += 1;
            drop(d);
            drop(retired);
            host.finish(&app, job);
            return released.and(closed).map(|()| None);
        }
        Action::Save | Action::Remove => {
            let mut book = host.library().await?;
            let live = host
                .data
                .lock()
                .unwrap()
                .live
                .as_ref()
                .and_then(|l| l.saved.profile.key)
                .map(|k| k.id);
            if matches!(action, Action::Remove) {
                Arc::make_mut(&mut book).remove(key.ok_or("stale_profile")?, live)?;
            } else {
                let saved = host.resolve(profile.ok_or("invalid_address")?)?;
                if live.is_some() && saved.profile.key.map(|k| k.id) == live {
                    return Err("active_profile".into());
                }
                written = Some(Arc::make_mut(&mut book).put(saved, live.is_none())?);
            }
            if job.1.is_cancelled() {
                return Err("cancelled".into());
            }
            host.persist(&book).await?;
            host.data.lock().unwrap().commit_library(book);
        }
        Action::Test => {
            let (core, profile) = host
                .data
                .lock()
                .unwrap()
                .live
                .as_ref()
                .map(|l| (l.core.clone(), l.saved.profile.clone()))
                .ok_or("network_unavailable")?;
            // Wake must not queue behind a probe issued on the previous network.
            // Dropping the in-flight request also terminates its curl process.
            let result = tokio::select! {
                biased;
                _ = job.1.cancelled() => return Err("cancelled".into()),
                result = host.check(&core, &profile) => result,
            };
            if let Some(l) = &mut host.data.lock().unwrap().live {
                l.probe = result.as_ref().ok().cloned()
            }
            if let Err(err) = result {
                if err == "exit_mismatch" {
                    crate::login::cancel_current();
                    crate::versions::cancel_current();
                    crate::updates::cancel_current();
                    host.gateway.route(0);
                    let _ = tokio::join!(host.tunnel.interrupt(), crate::browser::close(&app));
                    let mut d = host.data.lock().unwrap();
                    d.access = Default::default();
                    d.live = None;
                    d.error = Some(err.clone());
                }
                drop(core);
                host.finish(&app, job);
                return Err(err);
            }
        }
        _ => {
            let mut book = host.library().await?;
            if let Some(edit) = &route {
                let d = host.data.lock().unwrap();
                if d.version != edit.version || d.live.is_none() {
                    return Err("stale_profile".into());
                }
                drop(d);
                if let Some(mode) = edit.mode {
                    let settings = &mut Arc::make_mut(&mut book).settings;
                    settings.policy.mode = mode;
                    settings.policy.compile()?;
                    settings.revision = Uuid::new_v4();
                }
            }
            match action {
                Action::Enable => {
                    let saved = host.resolve(profile.ok_or("invalid_address")?)?;
                    Arc::make_mut(&mut book).put(saved, true)?;
                }
                Action::Select
                    if choice.is_none() && route.as_ref().and_then(|r| r.mode).is_some() => {}
                Action::Select => {
                    let mut saved = host
                        .data
                        .lock()
                        .unwrap()
                        .live
                        .as_ref()
                        .map(|l| l.saved.clone())
                        .ok_or("network_unavailable")?;
                    saved.profile.choice = Some(choice.ok_or("missing_node")?);
                    Arc::make_mut(&mut book).put(saved, true)?;
                }
                Action::Switch => Arc::make_mut(&mut book).choose(key.ok_or("stale_profile")?)?,
                Action::Resume => {}
                _ => unreachable!(),
            }
            let saved = book.current().cloned().ok_or("network_unavailable")?;
            written = saved.profile.key;
            let commit = (!matches!(action, Action::Resume)).then_some(book);
            let result = host.inner().connect(&app, saved, &job.1, commit).await;
            let version = {
                let mut d = host.data.lock().unwrap();
                d.stage = None;
                d.version
            };
            host.finish(&app, job);
            result?;
            monitor(app, host.inner(), version);
            return Ok(written);
        }
    }
    host.finish(&app, job);
    Ok(written)
}

#[cfg(test)]
mod tests;

// Run on the core startup worker. Never accept an interface from a profile.
#[cfg(windows)]
fn windows_adapter() -> Result<String, String> {
    use std::{
        io::Read,
        os::windows::process::CommandExt,
        process::{Command, Stdio},
        time::Instant,
    };
    const ERR: &str = "tun_uplink";
    let mut helper = Command::new(crate::windows_resource("windows/TitoraRoute.exe").ok_or(ERR)?)
        .arg("--uplink")
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| ERR)?;
    let end = Instant::now() + Duration::from_secs(5);
    loop {
        match helper.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(None) if Instant::now() < end => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = helper.kill();
                let _ = helper.wait();
                return Err(ERR.into());
            }
        }
    }
    let mut name = String::new();
    helper
        .stdout
        .take()
        .unwrap()
        .take(1025)
        .read_to_string(&mut name)
        .map_err(|_| ERR)?;
    if name.is_empty() || name.len() > 1024 || name.chars().any(char::is_control) {
        return Err(ERR.into());
    }
    Ok(name)
}
