//! Region belongs to a verified route, never to a browsing identity.
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

#[derive(Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Definition {
    id: String,
    locale: String,
    time_zone: String,
}

fn catalog() -> &'static [Definition] {
    static CATALOG: OnceLock<Vec<Definition>> = OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("../../../src/shared/regions.json"))
            .expect("invalid embedded region catalog")
    })
}

pub(super) fn valid(id: &str) -> bool {
    matches!(id, "auto" | "exit") || catalog().iter().any(|r| r.id == id)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "source")]
pub(crate) enum Regional {
    #[default]
    System,
    Manual(&'static Definition),
    Exit(&'static Definition),
    #[cfg(any(windows, target_os = "linux"))]
    Zone {
        #[serde(rename = "timeZone")]
        time_zone: &'static str,
    },
    Unresolved,
}

// The remote response can only select a name from the system tzdata catalog.
// Do not use a network-supplied path or intern arbitrary strings.
#[cfg(windows)]
fn platform_zone(name: &str) -> Option<&'static str> {
    include_str!("../../../src/shared/windows-zones.txt")
        .lines()
        .skip(1)
        .find(|line| *line == name)
}

#[cfg(target_os = "linux")]
fn platform_zone(name: &str) -> Option<&'static str> {
    use std::collections::HashSet;
    static ZONES: OnceLock<HashSet<String>> = OnceLock::new();
    ZONES
        .get_or_init(|| {
            std::fs::read_to_string("/usr/share/zoneinfo/zone.tab")
                .unwrap_or_default()
                .lines()
                .filter(|line| !line.starts_with('#'))
                .filter_map(|line| line.split('\t').nth(2))
                .map(str::to_owned)
                .collect()
        })
        .get(name)
        .map(String::as_str)
}

impl Regional {
    pub(super) fn resolve(setting: &str, zone: Option<&str>) -> Self {
        // The existing "auto" choice inherits the system locale.
        match setting {
            "auto" => Self::System,
            "exit" => {
                if let Some(r) = catalog()
                    .iter()
                    .find(|r| Some(r.time_zone.as_str()) == zone)
                {
                    return Self::Exit(r);
                }
                #[cfg(any(windows, target_os = "linux"))]
                if let Some(time_zone) = zone.and_then(platform_zone) {
                    return Self::Zone { time_zone };
                }
                Self::Unresolved
            }
            _ => catalog()
                .iter()
                .find(|r| r.id == setting)
                .map_or(Self::Unresolved, Self::Manual),
        }
    }

    fn definition(self) -> Option<&'static Definition> {
        match self {
            Self::Manual(r) | Self::Exit(r) => Some(r),
            _ => None,
        }
    }

    pub(crate) fn id(self) -> &'static str {
        #[cfg(any(windows, target_os = "linux"))]
        if let Self::Zone { time_zone } = self {
            return time_zone;
        }
        self.definition().map_or("auto", |r| &r.id)
    }

    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    pub(crate) fn locale(self) -> &'static str {
        self.definition().map_or("", |r| &r.locale)
    }

    pub(crate) fn timezone(self) -> &'static str {
        #[cfg(any(windows, target_os = "linux"))]
        if let Self::Zone { time_zone } = self {
            return time_zone;
        }
        self.definition().map_or("", |r| &r.time_zone)
    }

    pub(super) fn key(self, proxied: bool) -> String {
        if proxied {
            format!("proxy:{}", self.id())
        } else {
            "system".into()
        }
    }

    pub(super) fn apply(self, mut set: impl FnMut(&str, &str)) {
        if !self.timezone().is_empty() {
            set("TZ", self.timezone());
        }
        if let Some(r) = self.definition() {
            let posix = format!("{}.UTF-8", r.locale.replace('-', "_"));
            for key in ["LANG", "LC_ALL", "LC_CTYPE"] {
                set(key, &posix)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{HashMap, HashSet};

    #[test]
    fn browser_and_shell_share_the_catalog() {
        let mut ids = HashSet::new();
        let mut zones = HashSet::new();
        for r in catalog() {
            assert!(ids.insert(&r.id) && zones.insert(&r.time_zone));
            assert!(valid(&r.id));
            let manual = Regional::resolve(&r.id, None);
            let inferred = Regional::resolve("exit", Some(&r.time_zone));
            assert_eq!(manual.id(), r.id);
            assert_eq!(manual.key(true), inferred.key(true));
            let mut env = HashMap::new();
            inferred.apply(|k, v| {
                env.insert(k.to_owned(), v.to_owned());
            });
            let posix = format!("{}.UTF-8", r.locale.replace('-', "_"));
            assert_eq!(env["TZ"], r.time_zone);
            for key in ["LANG", "LC_ALL", "LC_CTYPE"] {
                assert_eq!(env[key], posix)
            }
            assert_eq!(
                serde_json::to_value(inferred).unwrap(),
                serde_json::json!({
                    "source":"exit","id":r.id,"locale":r.locale,"timeZone":r.time_zone,
                })
            );
        }
        assert_eq!(ids.len(), 10);
        assert_eq!(Regional::resolve("us", None).timezone(), "America/New_York");
        assert_eq!(
            Regional::resolve("usw", None).timezone(),
            "America/Los_Angeles"
        );
    }

    #[test]
    fn fallback_inherits_system_without_changing_the_proxy() {
        for value in [Regional::System, Regional::Unresolved] {
            value.apply(|_, _| panic!("unexpected override"));
            assert_eq!(value.key(false), "system");
            assert_eq!(value.key(true), "proxy:auto");
            assert_eq!(value.timezone(), "");
        }
    }
}
