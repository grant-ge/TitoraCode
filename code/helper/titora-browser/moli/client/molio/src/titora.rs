// Titora Browser integration. Keep the host protocol separate from page scripts.
use std::{
    io::{self, BufRead, Read, Write},
    path::PathBuf,
    sync::OnceLock,
};

use anyhow::{Result, ensure};
use moli_core::{ProcessEnvironmentOwner, runtime::BrowserConfig};
use serde::Deserialize;
use tokio::sync::{mpsc, oneshot};
use url::Url;

use crate::cli::Cli;

#[cfg(target_os = "macos")]
mod system_proxy;

pub const NAME: &str = "Titora Browser";
const TEMPLATE: &str = include_str!("../../../../../../src-tauri/src/browser/home.html");
static HOME: OnceLock<Url> = OnceLock::new();
static SETTINGS: OnceLock<Settings> = OnceLock::new();

// The supervisor sends one immutable configuration per child. Never expose
// this type via Debug, the window URL, the command line or a page binding.
#[derive(Deserialize)]
struct Startup {
    profile: PathBuf,
    url: String,
    port: u16,
    password: String,
    locale: String,
    chinese: bool,
    fixture: bool,
    #[serde(default)]
    label: String,
}

struct Settings {
    proxy: Option<String>,
    locale: String,
    zone: String,
    label: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Open {
    #[serde(default, rename = "newWindow")]
    new_window: bool,
    url: String,
}

pub struct Request {
    pub new_window: bool,
    pub url: Option<Url>,
    pub reply: oneshot::Sender<bool>,
}

fn read_message<R: BufRead, T: serde::de::DeserializeOwned>(reader: &mut R) -> Result<T> {
    let mut line = Vec::new();
    reader.take(32768).read_until(b'\n', &mut line)?;
    ensure!(
        line.len() < 32768 && line.last() == Some(&b'\n'),
        "invalid host frame"
    );
    serde_json::from_slice(&line).map_err(|_| anyhow::anyhow!("invalid host message"))
}

fn destination(value: &str) -> Result<Option<Url>> {
    if value.is_empty() {
        return Ok(None);
    }
    let url = Url::parse(value)?;
    ensure!(
        matches!(url.scheme(), "https" | "http")
            && url.has_host()
            && url.username().is_empty()
            && url.password().is_none(),
        "invalid host URL"
    );
    Ok(Some(url))
}

fn home(chinese: bool, route: &str, persistent: bool, fixture: bool) -> Result<Url> {
    let mut html = TEMPLATE
        .replace("TitoraCode", NAME)
        .replace("__LANG__", if chinese { "zh-CN" } else { "en" })
        .replace("__ROUTE__", route)
        .replace(
            "__STORAGE__",
            if persistent { "profile" } else { "ephemeral" },
        );
    if fixture {
        html = html
            .replace("connect-src https://get.geojs.io", "connect-src 'none'")
            .replace(
                "async function lookup(signal) {",
                "async function lookup(signal) { throw Error()",
            );
    }
    let encoded: String = url::form_urlencoded::byte_serialize(html.as_bytes()).collect();
    Ok(Url::parse(&format!(
        "data:text/html;charset=utf-8,{}",
        encoded.replace('+', "%20")
    ))?)
}

pub fn homepage() -> Option<&'static Url> {
    HOME.get()
}

pub fn is_home(url: &str) -> bool {
    HOME.get().is_some_and(|home| home.as_str() == url)
}

pub fn initialize(cli: &mut Cli) -> Result<()> {
    let (chinese, proxy, fixture) = if cli.titora_stdio {
        let msg: Startup = read_message(&mut io::stdin().lock())?;
        ensure!(msg.profile.is_absolute(), "invalid browser profile");
        ensure!(
            cli.remote_debugging_port.is_none() || msg.fixture,
            "debugging disabled"
        );
        let proxy = if msg.port == 0 {
            ensure!(msg.password.is_empty(), "missing proxy port");
            None
        } else {
            ensure!(
                !msg.password.is_empty() && msg.password.bytes().all(|c| c.is_ascii_hexdigit()),
                "invalid local route"
            );
            Some(format!(
                "http://titora:{}@127.0.0.1:{}",
                msg.password, msg.port
            ))
        };
        cli.url = destination(&msg.url)?.map(Into::into);
        cli.profile_dir = Some(msg.profile);
        cli.block_host_file_access = true;
        SETTINGS
            .set(Settings {
                proxy,
                label: msg.label,
                locale: msg.locale,
                zone: std::env::var("TZ").unwrap_or_default(),
            })
            .map_err(|_| anyhow::anyhow!("route already configured"))?;
        (msg.chinese, msg.port != 0, msg.fixture)
    } else {
        (true, false, false)
    };
    let route = if proxy { "proxy" } else { "system" };
    #[cfg(target_os = "macos")]
    let route = if cli.titora_stdio && !proxy {
        moli_curl::install_system_proxy_resolver(system_proxy::resolve)?;
        // This is only a startup hint for the diagnostic endpoint. Each
        // subsequent request makes a fresh decision, including after a change.
        match system_proxy::resolve(&Url::parse("https://get.geojs.io/")?) {
            Ok(moli_curl::ProxyRoute::Direct) => "mac-default",
            Ok(_) => "mac-proxy",
            Err(_) => "mac-unavailable",
        }
    } else {
        route
    };
    HOME.set(home(chinese, route, cli.profile_dir.is_some(), fixture)?)
        .map_err(|_| anyhow::anyhow!("home already configured"))
}

pub fn configure(config: &mut BrowserConfig) -> Result<()> {
    if let Some(settings) = SETTINGS.get() {
        let fetch = config.fetch_mut();
        if let Some(proxy) = &settings.proxy {
            fetch.set_http_proxy(Some(proxy.clone()));
            fetch.set_http_no_proxy(Some(String::new()));
        }
        if !settings.locale.is_empty() {
            fetch
                .set_languages(vec![settings.locale.clone()])
                .map_err(anyhow::Error::msg)?;
        }
    }
    Ok(())
}

// Called after V8 initialization and before the first document. Keep this
// owner alive across tab closes, reloads and new windows.
pub fn environment() -> Result<ProcessEnvironmentOwner> {
    let owner = ProcessEnvironmentOwner::default();
    if let Some(settings) = SETTINGS.get() {
        if !settings.locale.is_empty() {
            owner.set_locale(Some(&settings.locale))?;
        }
        if !settings.zone.is_empty() {
            owner.set_timezone(Some(&settings.zone))?;
        }
    }
    Ok(owner)
}

// One outstanding request, no UI-thread reads or writes. EOF tears down the
// route even when the user still has a window open.
pub fn requests() -> Result<mpsc::Receiver<Request>> {
    let (tx, rx) = mpsc::channel(1);
    std::thread::Builder::new()
        .name("titora-owner".into())
        .spawn(move || {
            let mut input = io::stdin().lock();
            let mut output = io::stdout();
            let mut accepted = true;
            loop {
                let status = if accepted { b"ready\n" } else { b"limit\n" };
                if output
                    .write_all(status)
                    .and_then(|_| output.flush())
                    .is_err()
                {
                    break;
                }
                let Ok(Open { url, new_window }) = read_message(&mut input) else {
                    break;
                };
                let Ok(url) = destination(&url) else { break };
                let (reply, ack) = oneshot::channel();
                if tx
                    .blocking_send(Request {
                        url,
                        reply,
                        new_window,
                    })
                    .is_err()
                {
                    break;
                }
                let Ok(result) = ack.blocking_recv() else {
                    break;
                };
                accepted = result;
            }
        })?;
    Ok(rx)
}

pub fn title(title: String) -> String {
    if let Some(s) = SETTINGS.get().filter(|s| !s.label.is_empty()) {
        format!("[{}] {title}", s.label)
    } else {
        title
    }
}
