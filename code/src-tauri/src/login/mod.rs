//! A login owns one short-lived CLI process and one private browser page.
//! The CLI owns its OAuth listener, state, PKCE and credential storage.
//! Neither authorization URLs nor CLI output cross the renderer bridge.
use crate::{
    cli::{self, Engine},
    Network,
};
use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, State};
use tokio::process::{Child, Command};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[cfg(target_os = "macos")]
mod claude;
#[cfg(target_os = "macos")]
mod codex;

const FAILED: &str = "login_failed";
const CANCELLED: &str = "cancelled";
const TIMEOUT: &str = "login_timeout";
type Outcome<T = ()> = Result<T, String>;

// AppKit owns a single login window. This slot also serializes writers to
// the CLI's on-disk profile, including across workspace reloads.
static ACTIVE: Mutex<Option<Arc<Attempt>>> = Mutex::new(None);
struct Attempt {
    id: u64,
    request: Uuid,
    cancel: CancellationToken,
    child: Mutex<Option<Child>>,
}

impl Attempt {
    fn reserve(request: Uuid) -> Outcome<Arc<Self>> {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let mut slot = ACTIVE.lock().unwrap();
        if slot.is_some() {
            return Err("login_busy".into());
        }
        let attempt = Arc::new(Self {
            id: NEXT.fetch_add(1, Ordering::Relaxed),
            request,
            cancel: CancellationToken::new(),
            child: Mutex::new(None),
        });
        *slot = Some(attempt.clone());
        Ok(attempt)
    }

    fn stop(&self) {
        self.cancel.cancel();
        if let Some(child) = self.child.lock().unwrap().as_mut() {
            if let Some(pid) = child.id() {
                cli::stop_group(pid);
                let _ = child.start_kill();
            }
        }
    }

    async fn supervise(
        &self,
        operation: impl std::future::Future<Output = Outcome>,
        limit: Duration,
    ) -> Outcome {
        let result = tokio::select! {
            biased;
            _ = self.cancel.cancelled() => Err(CANCELLED.into()),
            _ = tokio::time::sleep(limit) => Err(TIMEOUT.into()),
            result = operation => result,
        };
        if result.is_err() {
            self.stop();
        }
        self.reap().await;
        result
    }

    async fn reap(&self) {
        // Closing the app-server stdio pipe normally ends the process.
        // Allow buffered profile changes to finish before forcing cleanup.
        for _ in 0..10 {
            let done = self
                .child
                .lock()
                .unwrap()
                .as_mut()
                .is_none_or(|child| matches!(child.try_wait(), Ok(Some(_))));
            if done {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        self.stop();
        let child = self.child.lock().unwrap().take();
        if let Some(mut child) = child {
            let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
        }
    }
}

struct Reservation(Arc<Attempt>);
impl Drop for Reservation {
    fn drop(&mut self) {
        self.0.stop();
        let mut slot = ACTIVE.lock().unwrap();
        if slot.as_ref().is_some_and(|current| current.id == self.0.id) {
            slot.take();
        }
    }
}

fn cancel_if(matches: impl FnOnce(&Attempt) -> bool) {
    let active = ACTIVE.lock().unwrap().clone();
    if let Some(job) = active.filter(|job| matches(job)) {
        job.stop();
    }
}

pub fn cancel_current() {
    cancel_if(|_| true)
}

pub fn shutdown() {
    cancel_current()
}

#[cfg(target_os = "macos")]
pub fn pending(id: u64) -> bool {
    ACTIVE
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|job| job.id == id && !job.cancel.is_cancelled())
}

#[cfg(target_os = "macos")]
pub extern "C" fn closed(id: u64) {
    cancel_if(|job| job.id == id);
}

#[tauri::command]
pub fn cli_cancel_login(request: Uuid) {
    cancel_if(|job| job.request == request)
}

#[cfg(target_os = "macos")]
fn command(engine: Engine, env: &crate::network::Environment) -> Outcome<Command> {
    #[cfg(debug_assertions)]
    if std::env::var_os("TITORA_TAURI_SMOKE").is_some() {
        let mut cmd = cli::command("/usr/bin/env".into());
        cmd.args([
            "node",
            "-e",
            include_str!("../../tests/smoke/login.cjs"),
            engine.name(),
        ]);
        env.apply(|k, v| {
            cmd.env(k, v);
        });
        return Ok(cmd);
    }
    let mut cmd = cli::command(engine.executable()?);
    cmd.current_dir(std::env::home_dir().ok_or(FAILED)?);
    env.apply(|k, v| {
        cmd.env(k, v);
    });
    Ok(cmd)
}

#[cfg(target_os = "macos")]
fn validate(engine: Engine, raw: &str) -> Outcome {
    let url = url::Url::parse(raw).map_err(|_| FAILED)?;
    if raw.len() > 16384
        || raw.chars().any(char::is_control)
        || raw.contains('\\')
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(FAILED.into());
    }
    #[cfg(debug_assertions)]
    if std::env::var_os("TITORA_TAURI_SMOKE").is_some() {
        return (url.scheme() == "http"
            && url.host_str() == Some("127.0.0.1")
            && url.port().is_some()
            && url.path() == "/start")
            .then_some(())
            .ok_or_else(|| FAILED.into());
    }
    // Current CLI releases use distinct endpoints. Never open an arbitrary
    // URL from a subprocess, or a manual-code URL instead of the local flow.
    let trusted = match engine {
        Engine::Codex => matches!(
            (url.host_str(), url.path()),
            (Some("auth.openai.com"), "/oauth/authorize")
        ),
        Engine::Claude => matches!(
            (url.host_str(), url.path()),
            (Some("claude.com"), "/cai/oauth/authorize")
                | (
                    Some("claude.ai" | "console.anthropic.com" | "platform.claude.com"),
                    "/oauth/authorize"
                )
        ),
    };
    if !trusted || url.scheme() != "https" || url.port().is_some() || url.fragment().is_some() {
        return Err(FAILED.into());
    }
    let mut redirects = url.query_pairs().filter(|(key, _)| key == "redirect_uri");
    let (_, redirect) = redirects.next().ok_or(FAILED)?;
    let callback = url::Url::parse(&redirect).map_err(|_| FAILED)?;
    if redirects.next().is_some()
        || callback.scheme() != "http"
        || !matches!(
            callback.host_str(),
            Some("localhost" | "127.0.0.1" | "[::1]")
        )
        || callback.port().is_none_or(|port| port < 1024)
        || !callback.username().is_empty()
        || callback.password().is_some()
    {
        return Err(FAILED.into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
async fn execute(
    job: &Attempt,
    engine: Engine,
    mut cmd: Command,
    app: &AppHandle,
    version: u64,
    chinese: bool,
) -> Outcome {
    // The offline fixture holds this request open until the cancellation test
    // stops it. Background WebViews can throttle timers past a normal login.
    #[cfg(debug_assertions)]
    if job.request.is_nil() && std::env::var_os("TITORA_TAURI_SMOKE").is_some() {
        cmd.env("TITORA_TEST_HOLD_LOGIN", "1");
    }
    let bridge = match engine {
        Engine::Claude => Some(claude::Bridge::prepare(&mut cmd)?),
        Engine::Codex => {
            cmd.args(["app-server", "--listen", "stdio://"])
                .stdin(std::process::Stdio::piped());
            None
        }
    };
    let (stdin, stdout) = {
        let mut slot = job.child.lock().unwrap();
        if job.cancel.is_cancelled() {
            return Err(CANCELLED.into());
        }
        let mut child = cmd.spawn().map_err(|_| FAILED)?;
        let pipes = (child.stdin.take(), child.stdout.take());
        *slot = Some(child);
        pipes
    };
    let mut server = None;
    let start = async {
        match bridge.as_ref() {
            Some(bridge) => bridge.address(job).await,
            None => {
                let mut rpc = codex::Server::new(stdin.ok_or(FAILED)?, stdout.ok_or(FAILED)?);
                let url = rpc.start().await?;
                server = Some(rpc);
                Ok(url)
            }
        }
    };
    let raw = tokio::time::timeout(Duration::from_secs(25), start)
        .await
        .map_err(|_| TIMEOUT)??;
    // Keep the private opener in place until the CLI is finished.
    validate(engine, &raw)?;
    crate::browser::open_login(app, job.id, version, raw, chinese).await?;
    match server {
        Some(mut rpc) => rpc.complete().await,
        None => claude::complete(job).await,
    }
}

#[tauri::command]
pub async fn cli_login(
    app: AppHandle,
    network: State<'_, Arc<Network>>,
    request: Uuid,
    engine: Engine,
    chinese: bool,
) -> Outcome {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, network, request, engine, chinese);
        Err("browser_unavailable".into())
    }
    #[cfg(target_os = "macos")]
    {
        let (job, env) = network.with_login_route(|_| {
            let env = network.auxiliary_environment()?;
            Ok((Reservation(Attempt::reserve(request)?), env))
        })?;
        let job = &job.0;
        let cmd = command(engine, &env)?;
        let result = job
            .supervise(
                execute(job, engine, cmd, &app, env.version, chinese),
                Duration::from_secs(300),
            )
            .await;
        crate::browser::close_login(&app, job.id).await;
        result
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests;
