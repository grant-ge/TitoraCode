//! The renderer supplies only an engine and an optional stable version.
//! All network destinations, archive paths and signing identities live here.
use super::{valid, Engine, Result, IO};
use crate::network::Environment;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use flate2::read::GzDecoder;
use ring::digest::{Context, SHA512};
use serde::Deserialize;
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::Path,
    time::Duration,
};
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

const REGISTRY: &str = "https://registry.npmjs.org";
const BAD: &str = "invalid_release";
const UNTRUSTED: &str = "invalid_signature";
const MAX: u64 = 256 << 20;
const EXPANDED: u64 = 640 << 20;

use crate::transfer::{fetch, tool, Source};

#[derive(Deserialize)]
struct Metadata {
    version: String,
    dist: Dist,
}
#[derive(Deserialize)]
struct Dist {
    integrity: String,
    tarball: String,
}

async fn metadata(env: &Environment, name: &str, tag: &str, out: &Path) -> Result<Metadata> {
    let url = format!("{REGISTRY}/{}/{tag}", name.replace('/', "%2f"));
    fetch(Source::Registry, env, &url, out, 1 << 20, 20).await?;
    serde_json::from_reader(File::open(out).map_err(|_| IO)?).map_err(|_| BAD.into())
}

pub async fn latest(engine: Engine, env: &Environment, dir: &Path) -> Result<String> {
    let name = match engine {
        Engine::Claude => "@anthropic-ai/claude-code",
        Engine::Codex => "@openai/codex",
    };
    let version = metadata(env, name, "latest", &dir.join("latest.json"))
        .await?
        .version;
    valid(&version).then_some(version).ok_or_else(|| BAD.into())
}

fn source(engine: Engine, version: &str) -> (&'static str, String) {
    match engine {
        Engine::Claude => ("@anthropic-ai/claude-code-darwin-arm64", version.to_owned()),
        Engine::Codex => ("@openai/codex", format!("{version}-darwin-arm64")),
    }
}
fn release(meta: Metadata, engine: Engine, version: &str) -> Result<(String, Vec<u8>)> {
    let (name, tag) = source(engine, version);
    let file = name.split_once('/').unwrap().1;
    let url = format!("{REGISTRY}/{name}/-/{file}-{tag}.tgz");
    let hash = STANDARD
        .decode(meta.dist.integrity.strip_prefix("sha512-").ok_or(BAD)?)
        .map_err(|_| BAD)?;
    if !valid(version) || meta.version != tag || url != meta.dist.tarball || hash.len() != 64 {
        return Err(BAD.into());
    }
    Ok((url, hash))
}

pub async fn download(
    engine: Engine,
    version: &str,
    env: &Environment,
    dir: &Path,
) -> Result<Vec<u8>> {
    let (name, tag) = source(engine, version);
    let meta = metadata(env, name, &tag, &dir.join("release.json")).await?;
    let (url, hash) = release(meta, engine, version)?;
    fetch(Source::Registry, env, &url, &dir.join("archive"), MAX, 1200).await?;
    Ok(hash)
}

// Never unpack archive-selected names, permissions, links, scripts or symlinks.
fn target(engine: Engine, path: &[u8]) -> Option<&'static str> {
    match (engine, path) {
        (Engine::Claude, b"package/claude") => Some("bin/claude"),
        (
            Engine::Codex,
            b"package/vendor/aarch64-apple-darwin/bin/codex"
            | b"package/vendor/aarch64-apple-darwin/codex/codex",
        ) => Some("bin/codex"),
        (Engine::Codex, b"package/vendor/aarch64-apple-darwin/bin/codex-code-mode-host") => {
            Some("bin/codex-code-mode-host")
        }
        (Engine::Codex, b"package/vendor/aarch64-apple-darwin/bin/codex-exec-server") => {
            Some("bin/codex-exec-server")
        }
        (
            Engine::Codex,
            b"package/vendor/aarch64-apple-darwin/codex-path/rg"
            | b"package/vendor/aarch64-apple-darwin/path/rg",
        ) => Some("codex-path/rg"),
        _ => None,
    }
}

pub fn extract(
    engine: Engine,
    archive: &Path,
    hash: &[u8],
    dir: &Path,
    cancel: &CancellationToken,
) -> Result<()> {
    let mut buf = vec![0u8; 128 * 1024];
    let mut digest = Context::new(&SHA512);
    let mut input = File::open(archive).map_err(|_| IO)?;
    loop {
        super::check(cancel)?;
        let n = input.read(&mut buf).map_err(|_| IO)?;
        if n == 0 {
            break;
        }
        digest.update(&buf[..n]);
    }
    if digest.finish().as_ref() != hash {
        return Err("invalid_checksum".into());
    }
    use std::io::Seek;
    input.rewind().map_err(|_| IO)?;
    let mut tar = tar::Archive::new(GzDecoder::new(input).take(EXPANDED));
    for (index, entry) in tar.entries().map_err(|_| BAD)?.raw(true).enumerate() {
        super::check(cancel)?;
        if index >= 512 {
            return Err(BAD.into());
        }
        let mut entry = entry.map_err(|_| BAD)?;
        let Some(name) = target(engine, &entry.path_bytes()) else {
            continue;
        };
        if !entry.header().entry_type().is_file() || !(1..=EXPANDED).contains(&entry.size()) {
            return Err(BAD.into());
        }
        let path = dir.join(name);
        crate::private_dir(path.parent().unwrap()).map_err(|_| IO)?;
        let mut file = File::create_new(&path).map_err(|_| IO)?;
        loop {
            super::check(cancel)?;
            let n = entry.read(&mut buf).map_err(|_| BAD)?;
            if n == 0 {
                break;
            }
            file.write_all(&buf[..n]).map_err(|_| IO)?;
        }
        if file.metadata().map_err(|_| IO)?.len() != entry.size() {
            return Err(BAD.into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o500))
                .map_err(|_| IO)?;
        }
        file.sync_all().map_err(|_| IO)?;
    }
    Ok(())
}

pub fn regular(path: &Path) -> bool {
    path.parent()
        .is_some_and(|dir| dir.symlink_metadata().is_ok_and(|m| m.is_dir()))
        && path.symlink_metadata().is_ok_and(|m| {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if m.permissions().mode() & 0o100 == 0 {
                    return false;
                }
            }
            m.is_file() && m.len() > 0
        })
}

async fn signed(path: &Path, team: &str, id: &str) -> Result<()> {
    let rule = format!(
        r#"-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "{team}" and identifier "{id}""#
    );
    if !regular(path)
        || !timeout(
            Duration::from_secs(20),
            tool("/usr/bin/codesign")
                .args(["--verify", "--strict", &rule])
                .arg(path)
                .status(),
        )
        .await
        .is_ok_and(|r| r.is_ok_and(|s| s.success()))
    {
        return Err(UNTRUSTED.into());
    }
    Ok(())
}

const CODEX_HELPERS: [(&str, &str); 3] = [
    ("bin/codex-code-mode-host", "codex-code-mode-host"),
    ("bin/codex-exec-server", "codex-exec-server"),
    ("codex-path/rg", "com.openai.codex.rg"),
];

// Cheap accidental damage detection on launch. Never use this in place
// of the signature and version checks performed on every activation.
pub fn stamp(engine: Engine, dir: &Path) -> Option<Vec<u8>> {
    let mut files = vec![dir.join("bin").join(engine.name())];
    if engine == Engine::Codex {
        for (rel, _) in CODEX_HELPERS {
            let file = dir.join(rel);
            if file.symlink_metadata().is_ok() {
                files.push(file)
            }
        }
    }
    let mut items = Vec::new();
    for file in files {
        if !regular(&file) {
            return None;
        }
        let meta = file.symlink_metadata().ok()?;
        items.push((
            file.file_name()?.to_str()?.to_owned(),
            meta.len(),
            meta.modified().ok()?,
        ));
    }
    serde_json::to_vec(&items).ok()
}

pub async fn verify(engine: Engine, version: &str, dir: &Path) -> Result<()> {
    let main = dir.join("bin").join(engine.name());
    let expected = match engine {
        Engine::Claude => {
            signed(&main, "Q6L2SF6YDW", "com.anthropic.claude-code").await?;
            format!("{version} (Claude Code)")
        }
        Engine::Codex => {
            signed(&main, "2DC432GLL2", "codex").await?;
            for (rel, id) in CODEX_HELPERS {
                let path = dir.join(rel);
                if path.symlink_metadata().is_ok() {
                    signed(&path, "2DC432GLL2", id).await?
                }
            }
            format!("codex-cli {version}")
        }
    };
    // macOS first-launch checks on a newly downloaded executable can
    // exceed the short timeout used by a status-bar hover.
    if crate::cli::probe_with_timeout(&main, Duration::from_secs(30))
        .await
        .as_deref()
        != Some(&expected)
    {
        return Err("probe_failed".into());
    }
    Ok(())
}
