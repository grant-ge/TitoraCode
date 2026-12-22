use super::profile::EXIT;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashSet, net::IpAddr};
use uuid::Uuid;

#[derive(Default, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Rules,
    Global,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    pub mode: Mode,
    pub extras: bool,
    pub fixed: bool,
    pub port: u16,
    pub rules: String,
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            mode: Mode::Rules,
            extras: false,
            fixed: false,
            port: 17897,
            rules: String::new(),
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Settings {
    pub policy: Policy,
    pub credential: Uuid,
    pub revision: Uuid,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            policy: Policy::default(),
            credential: Uuid::new_v4(),
            revision: Uuid::new_v4(),
        }
    }
}

const PRIVATE: &[&str] = &[
    "0.0.0.0/8",
    "10.0.0.0/8",
    "100.64.0.0/10",
    "169.254.0.0/16",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "224.0.0.0/4",
    "::/128",
    "fc00::/7",
    "fe80::/10",
    "ff00::/8",
];

fn target(value: &str) -> Option<String> {
    if let Some((host, bits)) = value.split_once('/') {
        let ip = host.parse::<IpAddr>().ok()?;
        let prefix = bits.parse::<u32>().ok()?;
        let (number, width) = match ip {
            IpAddr::V4(a) => (u32::from(a) as u128, 32),
            IpAddr::V6(a) => (u128::from(a), 128),
        };
        if prefix > width || number.trailing_zeros() < width - prefix {
            return None;
        }
        return Some(format!("IP-CIDR,{ip}/{prefix}"));
    }
    if let Ok(ip) = value.parse::<IpAddr>() {
        return Some(format!(
            "IP-CIDR,{ip}/{}",
            if ip.is_ipv4() { 32 } else { 128 }
        ));
    }
    let (kind, domain) = value
        .strip_prefix("*.")
        .map_or(("DOMAIN", value), |s| ("DOMAIN-SUFFIX", s));
    let domain = domain.strip_suffix('.').unwrap_or(domain);
    if domain.len() > 253
        || domain.bytes().all(|c| c.is_ascii_digit() || c == b'.')
        || !domain.split('.').all(|s| {
            (1..=63).contains(&s.len())
                && !s.starts_with('-')
                && !s.ends_with('-')
                && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
    {
        return None;
    }
    Some(format!("{kind},{}", domain.to_ascii_lowercase()))
}

impl Policy {
    pub fn compile(&self) -> Result<Vec<String>, String> {
        if self.port < 1024 {
            return Err("invalid_port".into());
        }
        if self.rules.len() > 16384 || self.rules.lines().count() > 256 {
            return Err("rule_limit".into());
        }
        let mut unique = HashSet::new();
        let mut deny = vec![];
        let mut allow = vec![];
        for (i, line) in self.rules.lines().enumerate() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            let invalid = || format!("invalid_rule:{}", i + 1);
            let mut words = line.split_ascii_whitespace();
            let action = match words.next() {
                Some("reject") => "REJECT",
                Some("direct") => "DIRECT",
                Some("proxy") => EXIT,
                _ => return Err(invalid()),
            };
            let key = words.next().and_then(target).ok_or_else(invalid)?;
            if words.next().is_some() || !unique.insert(key.clone()) {
                return Err(invalid());
            }
            let flag = if key.starts_with("IP-CIDR,") {
                ",no-resolve"
            } else {
                ""
            };
            let output = if action == "REJECT" {
                &mut deny
            } else {
                &mut allow
            };
            output.push(format!("{key},{action}{flag}"));
            // Mihomo skips a matched outbound when it cannot carry UDP.
            // Do not let a forced proxy fall through to CN or private DIRECT.
            if action == EXIT {
                output.push(format!("{key},REJECT{flag}"));
            }
        }
        // Diagnostics have a separate authenticated identity. Shared clients
        // can never choose DIRECT to reach services on the host's network.
        let mut rules = vec![format!("IN-USER,probe,{EXIT}")];
        // Never forward the browser's proxy authentication check.
        rules.push("DOMAIN,proxy-check.titora.invalid,REJECT".into());
        for cidr in ["127.0.0.0/8", "::1/128"].iter().chain(PRIVATE) {
            rules.push(format!(
                "AND,((IN-NAME,share),(IP-CIDR,{cidr},no-resolve)),REJECT"
            ));
        }
        rules.push("AND,((IN-NAME,share),(DOMAIN-SUFFIX,localhost)),REJECT".into());
        rules.extend(
            [
                "DOMAIN-SUFFIX,localhost,DIRECT",
                "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve",
                "IP-CIDR,::1/128,DIRECT,no-resolve",
            ]
            .map(str::to_owned),
        );
        rules.extend(deny);
        rules.push(format!("IN-NAME,share,{EXIT}"));
        rules.push("IN-NAME,share,REJECT".into());
        rules.extend(allow);
        rules.push("DOMAIN-SUFFIX,local,DIRECT".into());
        rules.extend(
            PRIVATE
                .iter()
                .map(|s| format!("IP-CIDR,{s},DIRECT,no-resolve")),
        );
        if matches!(self.mode, Mode::Rules) {
            rules.extend(
                [
                    "RULE-SET,geosite-cn,DIRECT",
                    "RULE-SET,geoip-cn,DIRECT,no-resolve",
                ]
                .map(str::to_owned),
            );
        }
        rules.push(format!("MATCH,{EXIT}"));
        rules.push("MATCH,REJECT".into());
        Ok(rules)
    }

    pub fn apply(&self, cfg: &mut Value) -> Result<(), String> {
        cfg["rules"] = json!(self.compile()?);
        cfg["ipv6"] = json!(true);
        if matches!(self.mode, Mode::Rules) {
            cfg["rule-providers"] = json!({
                "geosite-cn":{"type":"file","format":"mrs","behavior":"domain","path":"./geosite-cn.mrs"},
                "geoip-cn":{"type":"file","format":"mrs","behavior":"ipcidr","path":"./geoip-cn.mrs"}
            });
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deterministic_precedence_and_mode() {
        let mut p=Policy{rules:"direct *.EXAMPLE.org\nreject ad.example.org\nproxy 10.0.0.0/8\nreject 2001:db8::/32".into(),..Default::default()};
        let rules = p.compile().unwrap();
        let at = |s: &str| rules.iter().position(|r| r == s).unwrap();
        assert!(
            at("DOMAIN,proxy-check.titora.invalid,REJECT") < at("DOMAIN-SUFFIX,example.org,DIRECT")
        );
        assert!(at("DOMAIN,ad.example.org,REJECT") < at("DOMAIN-SUFFIX,example.org,DIRECT"));
        assert!(
            at("IP-CIDR,10.0.0.0/8,Titora Exit,no-resolve")
                < at("IP-CIDR,10.0.0.0/8,DIRECT,no-resolve")
        );
        assert!(
            at("IP-CIDR,2001:db8::/32,REJECT,no-resolve")
                < at("RULE-SET,geoip-cn,DIRECT,no-resolve")
        );
        p.mode = Mode::Global;
        let rules = p.compile().unwrap();
        assert!(rules.iter().all(|r| !r.contains("RULE-SET")));
        assert_eq!(rules.last().unwrap(), "MATCH,REJECT");
        assert!(rules.windows(2).any(|r| r
            == [
                "IP-CIDR,10.0.0.0/8,Titora Exit,no-resolve",
                "IP-CIDR,10.0.0.0/8,REJECT,no-resolve"
            ]));
        assert!(rules.iter().any(|r| r.contains("ad.example.org")));
    }
    #[test]
    fn rejects_ambiguous_or_injected_destinations() {
        for rule in [
            "proxy a,b",
            "direct EXAMPLE.org\nreject example.org.",
            "direct 1.2.3.4/24",
            "reject ::1/129",
            "direct 999.999.999.999",
            "proxy https://a",
            "reject a extra",
            "direct *",
            "proxy 1.2.3.4\nreject 1.2.3.4/32",
        ] {
            assert!(
                Policy {
                    rules: rule.into(),
                    ..Default::default()
                }
                .compile()
                .is_err(),
                "{rule}"
            );
        }
        assert!(Policy {
            port: 1023,
            ..Default::default()
        }
        .compile()
        .is_err());
    }
}
