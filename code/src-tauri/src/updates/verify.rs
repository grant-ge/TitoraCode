use super::{cache, catalog::Asset, Result, Updates};
use crate::transfer::tool;
use ring::digest::{Context, SHA256};
use std::{fs::File, io::Read, path::Path, time::Duration};
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

const CORRUPT: &str = "update_corrupt";

pub fn checksum(path: &Path, asset: &Asset, cancel: &CancellationToken) -> Result<()> {
    if !asset.valid() || cache::size(path) != Some(asset.size) {
        return Err(CORRUPT.into());
    }
    let mut file = File::open(path).map_err(|_| CORRUPT)?;
    let mut digest = Context::new(&SHA256);
    let mut buf = vec![0u8; 128 * 1024];
    let mut count = 0;
    loop {
        if cancel.is_cancelled() {
            return Err("cancelled".into());
        }
        let n = file.read(&mut buf).map_err(|_| CORRUPT)?;
        if n == 0 {
            break;
        }
        count += n as u64;
        if count > asset.size {
            return Err(CORRUPT.into());
        }
        digest.update(&buf[..n]);
    }
    let hex: String = digest
        .finish()
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if count != asset.size || hex != asset.sha256 {
        return Err(CORRUPT.into());
    }
    Ok(())
}

async fn run(program: &str, args: &[&str], file: &Path) -> bool {
    timeout(
        Duration::from_secs(45),
        tool(program).args(args).arg(file).status(),
    )
    .await
    .is_ok_and(|r| r.is_ok_and(|s| s.success()))
}

impl Updates {
    pub async fn verify(
        &self,
        path: &Path,
        asset: &Asset,
        cancel: &CancellationToken,
    ) -> Result<()> {
        let (p, a, token) = (path.to_owned(), asset.clone(), cancel.clone());
        tokio::task::spawn_blocking(move || checksum(&p, &a, &token))
            .await
            .map_err(|_| CORRUPT)??;
        // The signed disk image identity binds channel, architecture AND
        // version, independently of the filename and the GitHub digest.
        let requirement = format!(
            r#"-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "3X5DVPNRS7" and identifier "com.titora.code.update.{}.arm64.{}""#,
            self.channel, asset.version
        );
        if !run(
            "/usr/bin/codesign",
            &["--verify", "--strict", &requirement],
            path,
        )
        .await
        {
            return Err("update_signature".into());
        }
        if !run(
            "/usr/sbin/spctl",
            &[
                "--assess",
                "--type",
                "open",
                "--context",
                "context:primary-signature",
            ],
            path,
        )
        .await
        {
            return Err("update_policy".into());
        }
        Ok(())
    }
}

pub async fn open(file: &Path) -> Result<()> {
    if !run(
        "/usr/bin/open",
        &["-a", "/System/Library/CoreServices/DiskImageMounter.app"],
        file,
    )
    .await
    {
        return Err("update_open".into());
    }
    Ok(())
}
