use super::{
    catalog::{version, Asset, MAX_BYTES},
    Result, Updates, IO,
};
use std::{
    fs::{self, File},
    path::Path,
};

impl Updates {
    // Exclusive across instances so recovery cannot delete a live download.
    pub fn lock(&self) -> Result<File> {
        crate::private_dir(&self.dir).map_err(|_| IO)?;
        let lock = File::open(&self.dir).map_err(|_| IO)?;
        lock.try_lock().map_err(|_| "update_busy")?;
        for entry in fs::read_dir(&self.dir).map_err(|_| IO)?.flatten() {
            let path = entry.path();
            if entry.file_name().to_string_lossy().starts_with(".stage-")
                && entry.file_type().is_ok_and(|t| t.is_dir())
            {
                fs::remove_dir_all(path).map_err(|_| IO)?;
            }
        }
        Ok(lock)
    }

    pub fn cached(&self) -> Result<Vec<Asset>> {
        let mut assets = Vec::new();
        for entry in fs::read_dir(&self.dir).map_err(|_| IO)?.flatten() {
            let Ok(filename) = entry.file_name().into_string() else {
                continue;
            };
            let Some((v, hash)) = filename
                .strip_suffix(".dmg")
                .and_then(|name| name.split_once('_'))
            else {
                continue;
            };
            let Some(size) = size(&entry.path()) else {
                continue;
            };
            let asset = Asset {
                version: v.to_owned(),
                size,
                sha256: hash.to_owned(),
            };
            if asset.valid() {
                assets.push(asset)
            }
        }
        assets.sort_by_cached_key(|a| std::cmp::Reverse(version(&a.version)));
        Ok(assets)
    }

    pub fn commit(&self, file: &Path, asset: &Asset) -> Result<()> {
        let dest = self.dir.join(asset.filename());
        File::open(file)
            .and_then(|f| f.sync_all())
            .map_err(|_| IO)?;
        fs::rename(file, &dest).map_err(|_| IO)?;
        if let Ok(dir) = File::open(&self.dir) {
            let _ = dir.sync_all();
        }
        // Only after committing: retain the installed release, nearest older
        // recovery image and newest candidate. A cleanup error is nonfatal.
        if let Ok(items) = self.cached() {
            let mut seen = std::collections::HashSet::new();
            if let Some(v) = version(&asset.version) {
                seen.insert(v.cmp(&self.current));
            }
            for item in items {
                let Some(v) = version(&item.version) else {
                    continue;
                };
                if item != *asset && !seen.insert(v.cmp(&self.current)) {
                    let _ = fs::remove_file(self.dir.join(item.filename()));
                }
            }
        }
        Ok(())
    }
}

pub fn size(file: &Path) -> Option<u64> {
    let meta = file.symlink_metadata().ok()?;
    (meta.is_file() && (1..=MAX_BYTES).contains(&meta.len())).then_some(meta.len())
}
