use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{net::Ipv4Addr, sync::Arc};
use url::Url;
use uuid::Uuid;

pub const EXIT: &str = "Titora Exit";
pub const RELAY: &str = "Titora Relay";
pub const FIXED: &str = "Titora Proxy";
pub const MAX_SUB: usize = 2 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub struct Choice {
    pub id: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nodes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relay: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<super::library::Key>,
    #[serde(default)]
    pub name: String,
    pub proxy_url: String,
    pub tunnel_url: String,
    pub exit_ip: String,
    pub region: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub choice: Option<Choice>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Catalog {
    pub id: Uuid,
    pub nodes: Vec<String>,
    pub relay: Vec<String>,
}
#[derive(Serialize, Deserialize)]
pub struct Snapshot {
    pub origin: (String, String),
    pub nodes: Option<String>,
    pub relay: Option<String>,
    pub catalog: Catalog,
}
#[derive(Serialize, Deserialize, Clone)]
pub struct Saved {
    pub profile: Profile,
    pub snapshot: Option<Arc<Snapshot>>,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Group {
    Nodes,
    Relay,
}
impl Group {
    pub fn key(self) -> &'static str {
        match self {
            Self::Nodes => "nodes",
            Self::Relay => "relay",
        }
    }
    pub fn names(self, c: &Catalog) -> &[String] {
        match self {
            Self::Nodes => &c.nodes,
            Self::Relay => &c.relay,
        }
    }
}

pub fn region_env(region: &str) -> Option<(&'static str, &'static str)> {
    Some(match region {
        "us" => ("America/New_York", "en_US.UTF-8"),
        "usw" => ("America/Los_Angeles", "en_US.UTF-8"),
        "gb" => ("Europe/London", "en_GB.UTF-8"),
        "de" => ("Europe/Berlin", "de_DE.UTF-8"),
        "jp" => ("Asia/Tokyo", "ja_JP.UTF-8"),
        "kr" => ("Asia/Seoul", "ko_KR.UTF-8"),
        "sg" => ("Asia/Singapore", "en_SG.UTF-8"),
        "hk" => ("Asia/Hong_Kong", "zh_HK.UTF-8"),
        "tw" => ("Asia/Taipei", "zh_TW.UTF-8"),
        "au" => ("Australia/Sydney", "en_AU.UTF-8"),
        _ => return None,
    })
}

fn parse(raw: &str) -> Result<Url, String> {
    if raw.len() > 8192 || raw.chars().any(char::is_control) {
        return Err("invalid_address".into());
    }
    let url = Url::parse(raw).map_err(|_| "invalid_address")?;
    if url.host().is_none() || !matches!(url.scheme(), "http" | "https" | "socks" | "socks5") {
        return Err("invalid_address".into());
    }
    Ok(url)
}

impl Profile {
    pub fn origin(&self) -> (String, String) {
        (self.proxy_url.clone(), self.tunnel_url.clone())
    }
    pub fn subscription(&self) -> Result<bool, String> {
        let u = parse(&self.proxy_url)?;
        Ok(matches!(u.scheme(), "http" | "https")
            && u.username().is_empty()
            && u.password().is_none()
            && !(u.port().is_some() && u.path() == "/" && u.query().is_none()))
    }

    pub fn validate(&self) -> Result<(), String> {
        if !self.exit_ip.is_empty() && self.exit_ip.parse::<Ipv4Addr>().is_err() {
            return Err("invalid_ip".into());
        }
        if self.region != "auto" && region_env(&self.region).is_none() {
            return Err("invalid_region".into());
        }
        if !self.tunnel_url.is_empty()
            && !matches!(parse(&self.tunnel_url)?.scheme(), "http" | "https")
        {
            return Err("invalid_address".into());
        }
        if !self.subscription()? {
            self.fixed()?;
        }
        Ok(())
    }

    fn fixed(&self) -> Result<Value, String> {
        let u = parse(&self.proxy_url)?;
        let socks = matches!(u.scheme(), "socks5" | "socks");
        if !matches!(u.path(), "" | "/")
            || u.query().is_some()
            || u.fragment().is_some()
            || u.port() == Some(0)
        {
            return Err("invalid_address".into());
        }
        let decode = |s: &str| percent_decode_str(s).decode_utf8_lossy().into_owned();
        let mut node = json!({"name":FIXED,"type":if socks{"socks5"}else{"http"},
            "server":u.host_str().unwrap().trim_matches(['[',']']),
            "port":u.port().unwrap_or(if socks{1080}else if u.scheme()=="https"{443}else{8080}),
            "username":decode(u.username()),"password":decode(u.password().unwrap_or_default())});
        if socks {
            node["udp"] = json!(true)
        } else {
            node["tls"] = json!(u.scheme() == "https")
        }
        Ok(node)
    }
}

impl Saved {
    pub fn validate(&self) -> Result<(), String> {
        let p = &self.profile;
        p.validate()?;
        match (&p.choice, &self.snapshot) {
            (None, None) if !p.subscription()? && p.tunnel_url.is_empty() => Ok(()),
            (Some(choice), Some(snapshot))
                if snapshot.origin == p.origin() && choice.id == snapshot.catalog.id =>
            {
                for (names, name, required) in [
                    (&snapshot.catalog.nodes, &choice.nodes, p.subscription()?),
                    (
                        &snapshot.catalog.relay,
                        &choice.relay,
                        !p.tunnel_url.is_empty(),
                    ),
                ] {
                    if required != name.is_some()
                        || name.as_ref().is_some_and(|n| !names.contains(n))
                    {
                        return Err("missing_node".into());
                    }
                }
                Ok(())
            }
            _ => Err("refresh_subscription".into()),
        }
    }
}

// Only file providers receive the untrusted subscription. Inbounds, groups,
// routing and controller credentials are always generated by the host.
pub fn config(
    profile: &Profile,
    control: u16,
    secret: &str,
    proxy: Option<(u16, &str)>,
) -> Result<Value, String> {
    let via = !profile.tunnel_url.is_empty();
    let mut providers = json!({});
    let file = |name: &str| json!({"type":"file","path":format!("./{name}.txt"),"health-check":{"enable":false}});
    let mut groups = vec![];
    let mut proxies = vec![];
    if via {
        providers["relay"] = file("relay");
        groups.push(json!({"name":RELAY,"type":"select","proxies":["REJECT"],"use":["relay"]}));
    }
    if profile.subscription()? {
        providers["nodes"] = file("nodes");
        if via {
            providers["nodes"]["override"] = json!({"dialer-proxy":RELAY})
        }
        groups.push(json!({"name":EXIT,"type":"select","proxies":["REJECT"],"use":["nodes"]}));
    } else {
        let mut fixed = profile.fixed()?;
        if via {
            fixed["dialer-proxy"] = json!(RELAY)
        }
        proxies.push(fixed);
        groups.push(json!({"name":EXIT,"type":"select","proxies":["REJECT",FIXED]}));
    }
    let mut cfg = json!({"mode":"rule","log-level":"silent","allow-lan":false,"bind-address":"127.0.0.1",
        "ipv6":false,"tun":{"enable":false},"dns":{"enable":false},
        "external-controller":format!("127.0.0.1:{control}"),"secret":secret,
        "profile":{"store-selected":false,"store-fake-ip":false},
        "proxy-providers":providers,"proxy-groups":groups,"proxies":proxies,
        "rules":[format!("MATCH,{EXIT}")]});
    if let Some((port, password)) = proxy {
        cfg["mixed-port"] = json!(port);
        cfg["authentication"] = json!([format!("titora:{password}")]);
    }
    Ok(cfg)
}
