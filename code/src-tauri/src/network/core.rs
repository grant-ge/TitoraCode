use super::{profile::*, supervisor::Supervisor};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{body::Bytes, client::conn::http1, Request};
use hyper_util::rt::TokioIo;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde_json::{json, Value};
use std::{
    collections::HashSet, fs, io::Read, net::TcpListener, path::Path, sync::Mutex, time::Duration,
};
use tokio::{
    net::TcpStream,
    time::{sleep, timeout},
};
use uuid::Uuid;

pub(super) const MANIFEST: &str = include_str!("../../../build/mihomo-resources.json");

// Developer ID signing changes the pinned binary digest. A signed app
// may use only its own bundled engine. Never broaden the privileged helper's
// private staged copy, digest pin and signing requirements.
#[cfg(target_os = "macos")]
fn signed_bundled_engine(path: &Path) -> Option<()> {
    use core_foundation::url::CFURL;
    use security_framework::os::macos::code_signing::{
        Flags, SecCode, SecRequirement, SecStaticCode,
    };

    let host = std::env::current_exe().ok()?;
    let resource = host.parent()?.parent()?.join("Resources/mihomo/mihomo");
    if !path.symlink_metadata().ok()?.is_file() || path.canonicalize().ok()? != resource {
        return None;
    }
    let requirement = |id: &str| -> Option<SecRequirement> {
        format!(r#"anchor apple generic and certificate leaf[subject.OU] = "3X5DVPNRS7" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and identifier "{id}""#).parse().ok()
    };
    let host_code = SecCode::for_self(Flags::NONE).ok()?;
    let url = CFURL::from_path(&resource, false)?;
    let code = SecStaticCode::from_path(&url, Flags::NONE).ok()?;
    // Bind the engine to its signed host, including the distribution channel.
    for id in ["com.titora.code", "com.titora.code.preview"] {
        if host_code
            .check_validity(Flags::NONE, &requirement(id)?)
            .is_ok()
        {
            return code
                .check_validity(Flags::NONE, &requirement(&format!("{id}.mihomo"))?)
                .ok();
        }
    }
    None
}

pub fn check_binary(path: &Path) -> Result<(), String> {
    let mut file = fs::File::open(path).map_err(|_| "core_missing")?;
    let mut hash = ring::digest::Context::new(&ring::digest::SHA256);
    let mut bytes = [0u8; 65536];
    loop {
        let n = file.read(&mut bytes).map_err(|_| "core_missing")?;
        if n == 0 {
            break;
        }
        hash.update(&bytes[..n]);
    }
    let value: String = hash
        .finish()
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let manifest: Value = serde_json::from_str(MANIFEST).map_err(|_| "core_invalid")?;
    let key = if cfg!(windows) {
        "windows-amd64"
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        "linux-amd64"
    } else {
        "mihomo"
    };
    if !super::SUPPORTED || manifest[key].as_str() != Some(value.as_str()) {
        #[cfg(target_os = "macos")]
        if signed_bundled_engine(path).is_some() {
            return Ok(());
        }
        return Err("core_invalid".into());
    }
    Ok(())
}

fn encode(s: &str) -> String {
    utf8_percent_encode(s, NON_ALPHANUMERIC).to_string()
}

pub struct Core {
    pub(super) traffic: super::traffic::Meter,
    child: Mutex<Option<Supervisor>>,
    pub(super) control: u16,
    secret: String,
    probe_key: String,
    pub port: u16,
    pub exports: Option<super::access::Ports>,
}

// Mihomo's mixed listener binds both protocols on one port. A free TCP
// port alone can still collide with an unrelated UDP listener.
pub(super) fn mixed_sockets() -> Result<(TcpListener, std::net::UdpSocket), String> {
    for _ in 0..8 {
        let tcp = TcpListener::bind(("127.0.0.1", 0)).map_err(|_| "port_unavailable")?;
        let address = tcp.local_addr().map_err(|_| "port_unavailable")?;
        match std::net::UdpSocket::bind(address) {
            Ok(udp) => return Ok((tcp, udp)),
            Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => continue,
            Err(_) => break,
        }
    }
    Err("port_unavailable".into())
}

impl Core {
    pub fn probe_url(&self) -> String {
        format!("http://probe:{}@127.0.0.1:{}", self.probe_key, self.port)
    }
    pub fn stop(&self) {
        let owner = self.child.lock().unwrap().take();
        drop(owner);
    }
    #[cfg(debug_assertions)]
    pub fn crash_for_test(&self) {
        #[cfg(any(unix, windows))]
        if let Some(owner) = self.child.lock().unwrap().as_mut() {
            owner.crash_for_test();
        }
    }

    pub fn running(&self) -> bool {
        self.child
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(Supervisor::running)
    }

    pub fn spawn(
        binary: &Path,
        profile: &Profile,
        nodes: Option<&str>,
        relay: Option<&str>,
        active: Option<(&str, &super::policy::Settings)>,
        #[cfg(any(windows, target_os = "linux"))] uplink: Option<&str>,
    ) -> Result<Self, String> {
        let socket = || TcpListener::bind(("127.0.0.1", 0)).map_err(|_| "port_unavailable");
        let control_socket = socket()?;
        let (proxy_socket, udp_socket) = if active.is_some() {
            let (tcp, udp) = mixed_sockets()?;
            (tcp, Some(udp))
        } else {
            (socket()?, None)
        };
        let control = control_socket
            .local_addr()
            .map_err(|_| "port_unavailable")?
            .port();
        let port = proxy_socket
            .local_addr()
            .map_err(|_| "port_unavailable")?
            .port();
        let secret = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let probe_key = Uuid::new_v4().simple().to_string();
        let mut cfg = config(profile, control, &secret, active.map(|(p, _)| (port, p)))?;
        #[cfg(windows)]
        if let Some(adapter) = uplink {
            cfg["interface-name"] = json!(adapter);
        }
        let mut reserved = vec![];
        let mut exports = None;
        if let Some((password, settings)) = active {
            settings.policy.apply(&mut cfg)?;
            #[cfg(target_os = "linux")]
            if let Some(dev) = uplink {
                super::uplink::configure(&mut cfg, dev);
            }
            cfg["authentication"] =
                json!([format!("titora:{password}"), format!("probe:{probe_key}")]);
            if settings.policy.fixed {
                let mut reserve = || -> Result<u16, String> {
                    let listener = socket()?;
                    let port = listener
                        .local_addr()
                        .map_err(|_| "port_unavailable")?
                        .port();
                    reserved.push(listener);
                    Ok(port)
                };
                let ports = super::access::Ports {
                    local: reserve()?,
                    lan: reserve()?,
                    secret: Uuid::new_v4().simple().to_string(),
                };
                let listener = |name: &str, port: u16, key: &str| json!({"name":name,"type":"mixed","listen":"127.0.0.1","port":port,"udp":false,"users":[{"username":name,"password":key}]});
                cfg["listeners"] = json!([
                    listener(
                        "local",
                        ports.local,
                        &settings.credential.simple().to_string()
                    ),
                    listener("share", ports.lan, &ports.secret)
                ]);
                exports = Some(ports);
            }
        }
        drop(reserved);
        drop((control_socket, proxy_socket, udp_socket));
        let child = Supervisor::spawn(
            binary,
            [
                &cfg.to_string(),
                nodes.unwrap_or_default(),
                relay.unwrap_or_default(),
            ],
        )
        .map_err(|_| "core_failed")?;
        Ok(Self {
            traffic: Default::default(),
            child: Mutex::new(Some(child)),
            control,
            exports,
            probe_key,
            secret,
            port,
        })
    }

    pub(super) fn request(
        &self,
        path: &str,
        body: Option<Value>,
    ) -> Result<Request<Full<Bytes>>, String> {
        Request::builder()
            .method(if body.is_some() { "PUT" } else { "GET" })
            .uri(path)
            .header("Host", format!("127.0.0.1:{}", self.control))
            .header("Authorization", format!("Bearer {}", self.secret))
            .header("Content-Type", "application/json")
            .body(Full::new(Bytes::from(
                body.map(|b| b.to_string()).unwrap_or_default(),
            )))
            .map_err(|_| "controller".into())
    }

    async fn call(&self, path: &str, body: Option<Value>) -> Result<Value, String> {
        let work = async {
            let stream = TcpStream::connect(("127.0.0.1", self.control))
                .await
                .map_err(|_| "controller")?;
            let (mut tx, connection) = http1::handshake(TokioIo::new(stream))
                .await
                .map_err(|_| "controller")?;
            let request = self.request(path, body)?;
            let read = async {
                let res = tx.send_request(request).await.map_err(|_| "controller")?;
                if !res.status().is_success() {
                    return Err("controller".to_owned());
                }
                let body = Limited::new(res.into_body(), 8 * 1024 * 1024)
                    .collect()
                    .await
                    .map_err(|_| "controller")?
                    .to_bytes();
                if body.is_empty() {
                    Ok(Value::Null)
                } else {
                    serde_json::from_slice(&body).map_err(|_| "controller".into())
                }
            };
            tokio::pin!(read);
            tokio::select! {
                biased;
                value = &mut read => value,
                // The last poll of the connection may also deliver the response.
                _ = connection => read.await,
            }
        };
        timeout(Duration::from_secs(6), work)
            .await
            .map_err(|_| "controller")?
    }

    async fn group_ready(&self, name: &str) -> bool {
        self.call(&format!("/proxies/{}", encode(name)), None)
            .await
            .is_ok_and(|v| {
                v["all"].as_array().is_some_and(|members| {
                    members
                        .iter()
                        .any(|s| s.as_str().is_some_and(|n| n != "REJECT"))
                })
            })
    }

    pub async fn ready(&self, relay: bool) -> Result<(), String> {
        // The version endpoint may answer before the initial file providers
        // have populated their selectors. Bound the whole wait, including IPC.
        timeout(Duration::from_secs(6), async {
            loop {
                if !self.running() {
                    return Err("core_failed".into());
                }
                if self.group_ready(EXIT).await && (!relay || self.group_ready(RELAY).await) {
                    return Ok(());
                }
                sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .map_err(|_| "core_failed")?
    }

    async fn names(&self, group: Group) -> Result<Vec<String>, String> {
        let res = self
            .call(&format!("/providers/proxies/{}", group.key()), None)
            .await?;
        let rows = res["proxies"]
            .as_array()
            .filter(|v| !v.is_empty() && v.len() <= 2048)
            .ok_or("invalid_nodes")?;
        let mut names = Vec::new();
        let mut seen = HashSet::new();
        for row in rows {
            let name = row["name"].as_str().ok_or("invalid_nodes")?;
            let kind = row["type"].as_str().ok_or("invalid_nodes")?;
            let invalid = |s: &str| {
                matches!(
                    s.to_ascii_uppercase().replace('-', "").as_str(),
                    "DIRECT"
                        | "COMPATIBLE"
                        | "PASS"
                        | "PASSRULE"
                        | "REJECT"
                        | "REJECTDROP"
                        | "GLOBAL"
                        | "TITORA EXIT"
                        | "TITORA RELAY"
                        | "TITORA PROXY"
                )
            };
            if name.trim().is_empty()
                || name.len() > 512
                || name.chars().any(char::is_control)
                || invalid(name)
                || invalid(kind)
                || !seen.insert(name)
            {
                return Err("invalid_nodes".into());
            }
            names.push(name.to_string());
        }
        Ok(names)
    }

    pub async fn catalog(&self, nodes: bool, relay: bool) -> Result<Catalog, String> {
        let nodes = if nodes {
            self.names(Group::Nodes).await?
        } else {
            vec![]
        };
        let relay = if relay {
            self.names(Group::Relay).await?
        } else {
            vec![]
        };
        let unique: HashSet<_> = nodes.iter().chain(&relay).collect();
        if unique.len() != nodes.len() + relay.len() {
            return Err("invalid_nodes".into());
        }
        Ok(Catalog {
            id: Uuid::new_v4(),
            nodes,
            relay,
        })
    }
    pub async fn select(&self, group: &str, name: &str) -> Result<(), String> {
        let path = format!("/proxies/{}", encode(group));
        let before = self.call(&path, None).await?;
        if !before["all"]
            .as_array()
            .is_some_and(|a| a.iter().any(|n| n == name))
        {
            return Err("missing_node".into());
        }
        self.call(&path, Some(json!({"name":name}))).await?;
        if self.call(&path, None).await?["now"] != name {
            return Err("switch_failed".into());
        }
        Ok(())
    }
    #[cfg(target_os = "linux")]
    pub(super) async fn quic(&self, group: Group, name: &str) -> Result<bool, String> {
        let metadata = self
            .call(&format!("/providers/proxies/{}", group.key()), None)
            .await?;
        let kind = metadata["proxies"]
            .as_array()
            .ok_or("invalid_nodes")?
            .iter()
            .find(|row| row["name"] == name)
            .and_then(|row| row["type"].as_str())
            .ok_or("missing_node")?;
        Ok(matches!(
            kind.to_ascii_lowercase().as_str(),
            "hysteria2" | "hysteria" | "tuic"
        ))
    }

    pub async fn apply(&self, profile: &Profile) -> Result<(), String> {
        let choice = profile.choice.as_ref();
        if let Some(relay) = choice.and_then(|v| v.relay.as_deref()) {
            self.select(RELAY, relay).await?
        }
        self.select(
            EXIT,
            choice.and_then(|v| v.nodes.as_deref()).unwrap_or(FIXED),
        )
        .await
    }
    fn test_url() -> &'static str {
        if super::isolated() {
            "http://delay.test/generate_204"
        } else {
            "https://www.gstatic.com/generate_204"
        }
    }

    // Mihomo can return a nonzero duration even for HTTP 502. Only the
    // per-URL state reflects the expected status. Read it once for all nodes
    // on this isolated core, after every worker has completed.
    pub async fn responsive(&self, group: Group) -> Result<HashSet<String>, String> {
        let provider = self
            .call(&format!("/providers/proxies/{}", group.key()), None)
            .await?;
        let rows = provider["proxies"].as_array().ok_or("controller")?;
        Ok(rows
            .iter()
            .filter(|row| row["extra"][Self::test_url()]["alive"] == true)
            .filter_map(|row| row["name"].as_str().map(str::to_owned))
            .collect())
    }

    pub async fn delay(&self, group: Group, name: &str) -> Option<u64> {
        let path = format!(
            "/providers/proxies/{}/{}/healthcheck?timeout=4000&expected=204&url={}",
            group.key(),
            encode(name),
            encode(Self::test_url())
        );
        self.call(&path, None).await.ok()?["delay"].as_u64()
    }
}
