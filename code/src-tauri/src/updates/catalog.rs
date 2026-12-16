use super::{Result, Updates};
use semver::Version;
use serde::{Deserialize, Serialize};

pub const MAX_BYTES: u64 = 512 << 20;
const INVALID: &str = "invalid_catalog";
const REPO: &str = "grant-ge/TitoraCode";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Asset {
    pub version: String,
    pub size: u64,
    pub sha256: String,
}

pub fn version(text: &str) -> Option<Version> {
    if text.len() > 32 {
        return None;
    }
    let v = Version::parse(text).ok()?;
    (v.pre.is_empty() && v.build.is_empty()).then_some(v)
}

impl Asset {
    pub fn valid(&self) -> bool {
        version(&self.version).is_some()
            && (1..=MAX_BYTES).contains(&self.size)
            && self.sha256.len() == 64
            && self
                .sha256
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    }
    pub fn filename(&self) -> String {
        format!("{}_{}.dmg", self.version, self.sha256)
    }
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Upload>,
}
#[derive(Deserialize)]
struct Upload {
    name: String,
    size: u64,
    digest: Option<String>,
    state: String,
}

#[derive(Serialize, Debug)]
pub struct Catalog {
    pub latest: Option<Asset>,
    pub backup: Option<Asset>,
}

impl Updates {
    pub fn endpoint(&self) -> String {
        match self.channel {
            "stable" => format!("https://api.github.com/repos/{REPO}/releases?per_page=20"),
            _ => format!("https://api.github.com/repos/{REPO}/releases/tags/tauri-preview"),
        }
    }
    pub fn download_url(&self, asset: &Asset) -> String {
        let tag = if self.channel == "stable" {
            format!("macos-v{}", asset.version)
        } else {
            "tauri-preview".to_owned()
        };
        format!(
            "https://github.com/{REPO}/releases/download/{tag}/TitoraCode-{}-{}-arm64.dmg",
            self.channel, asset.version
        )
    }

    // Never use release body text, remote URLs or renderer-provided locations.
    pub fn catalog(&self, bytes: &[u8]) -> Result<Catalog> {
        let releases: Vec<Release> = if self.channel == "stable" {
            serde_json::from_slice(bytes).map_err(|_| INVALID)?
        } else {
            vec![serde_json::from_slice(bytes).map_err(|_| INVALID)?]
        };
        let prefix = format!("TitoraCode-{}-", self.channel);
        let mut found = std::collections::BTreeMap::new();
        for release in releases {
            let tagged = if self.channel == "stable" {
                if release.draft || release.prerelease {
                    continue;
                }
                let Some(v) = release.tag_name.strip_prefix("macos-v").and_then(version) else {
                    continue;
                };
                Some(v)
            } else {
                if release.draft || release.tag_name != "tauri-preview" {
                    return Err(INVALID.into());
                }
                None
            };
            if release.assets.len() > 100 {
                return Err(INVALID.into());
            }
            for upload in release.assets {
                let Some(name) = upload
                    .name
                    .strip_prefix(&prefix)
                    .and_then(|s| s.strip_suffix("-arm64.dmg"))
                else {
                    continue;
                };
                let number = version(name).ok_or(INVALID)?;
                if tagged.as_ref().is_some_and(|v| *v != number) {
                    return Err(INVALID.into());
                }
                let digest = upload
                    .digest
                    .as_deref()
                    .and_then(|d| d.strip_prefix("sha256:"))
                    .ok_or(INVALID)?;
                let asset = Asset {
                    version: name.to_owned(),
                    sha256: digest.to_owned(),
                    size: upload.size,
                };
                if upload.state != "uploaded"
                    || !asset.valid()
                    || found.insert(number, asset).is_some()
                {
                    return Err(INVALID.into());
                }
            }
        }
        if found.is_empty() {
            return Err("release_missing".into());
        }
        let backup = found.remove(&self.current);
        let latest = found
            .pop_last()
            .filter(|(v, _)| v > &self.current)
            .map(|(_, asset)| asset);
        Ok(Catalog { latest, backup })
    }
}

impl Catalog {
    pub fn offers(&self, asset: &Asset) -> bool {
        self.latest.as_ref() == Some(asset) || self.backup.as_ref() == Some(asset)
    }
}
