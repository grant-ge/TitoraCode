use super::{package, valid, Engine, Result, IO};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
};

pub struct Store {
    pub dir: PathBuf,
    pub engine: Engine,
}
#[derive(Default, Serialize, Deserialize)]
pub struct Selection {
    pub current: Option<String>,
    pub previous: Option<String>,
}

fn directory(dir: &Path) -> bool {
    dir.symlink_metadata().is_ok_and(|m| m.is_dir())
}

impl Store {
    pub fn new(root: &Path, engine: Engine) -> Self {
        Self {
            dir: root.join(engine.name()),
            engine,
        }
    }

    // Lock the directory itself across app instances. Never collect another
    // installer's work, even when the WebView is replaced during a download.
    pub fn lock(&self) -> Result<File> {
        crate::private_dir(self.dir.parent().unwrap()).map_err(|_| IO)?;
        crate::private_dir(&self.dir).map_err(|_| IO)?;
        let lock = File::open(&self.dir).map_err(|_| IO)?;
        lock.try_lock().map_err(|_| "install_busy")?;
        for file in fs::read_dir(&self.dir).map_err(|_| IO)?.flatten() {
            if file.file_name().to_string_lossy().starts_with(".stage-") {
                if file.file_type().is_ok_and(|t| t.is_dir()) {
                    fs::remove_dir_all(file.path()).map_err(|_| IO)?;
                } else {
                    fs::remove_file(file.path()).map_err(|_| IO)?;
                }
            }
        }
        Ok(lock)
    }

    pub fn executable(&self, version: &str) -> Option<PathBuf> {
        if !valid(version) || !directory(self.dir.parent()?) || !directory(&self.dir) {
            return None;
        }
        let dir = self.dir.join(version);
        if !directory(&dir) {
            return None;
        }
        let stamp = dir.join("verified.json");
        if !stamp
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 1024)
        {
            return None;
        }
        let mut bytes = Vec::new();
        File::open(stamp)
            .ok()?
            .take(1025)
            .read_to_end(&mut bytes)
            .ok()?;
        (package::stamp(self.engine, &dir)? == bytes)
            .then(|| dir.join("bin").join(self.engine.name()))
    }

    fn read_selection(&self) -> Selection {
        let path = self.dir.join("active.json");
        if !path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 1024)
        {
            return Selection::default();
        }
        File::open(path)
            .ok()
            .and_then(|f| serde_json::from_reader(f.take(1024)).ok())
            .unwrap_or_default()
    }

    // On the launch path only inspect the selected release. A null current
    // is an explicit system choice, even when a previous release is present.
    pub fn selected(&self) -> Option<PathBuf> {
        let state = self.read_selection();
        self.executable(&state.current?)
            .or_else(|| self.executable(&state.previous?))
    }

    pub fn selection(&self) -> Selection {
        let mut state = self.read_selection();
        state.previous = state.previous.filter(|v| self.executable(v).is_some());
        if state
            .current
            .as_ref()
            .is_some_and(|v| self.executable(v).is_none())
        {
            state.current = state.previous.take();
        }
        state
    }

    pub fn installed(&self) -> Vec<String> {
        let mut versions = vec![];
        if let Ok(entries) = fs::read_dir(&self.dir) {
            for item in entries.flatten() {
                if let Ok(name) = item.file_name().into_string() {
                    if self.executable(&name).is_some() {
                        versions.push(name)
                    }
                }
            }
        }
        versions.sort_by_cached_key(|v| {
            std::cmp::Reverse(v.split('.').flat_map(str::parse::<u32>).collect::<Vec<_>>())
        });
        versions
    }

    // Publish on the same filesystem. A crash before the pointer rename
    // leaves at most a complete inactive version for a later offline switch.
    pub fn activate(&self, current: Option<String>, staged: Option<&Path>) -> Result<()> {
        let old = self.selection();
        if let Some(version) = &current {
            if !valid(version) {
                return Err("invalid_version".into());
            }
            if let Some(dir) = staged {
                let dest = self.dir.join(version);
                let stamp = package::stamp(self.engine, dir).ok_or(IO)?;
                let mut file = File::create_new(dir.join("verified.json")).map_err(|_| IO)?;
                file.write_all(&stamp).map_err(|_| IO)?;
                file.sync_all().map_err(|_| IO)?;
                if dest.symlink_metadata().is_ok() {
                    // Keep damaged files for inspection. Never overwrite a healthy release.
                    if self.executable(version).is_some() {
                        return Err(IO.into());
                    }
                    let backup = self
                        .dir
                        .join(format!(".damaged-{version}-{}", uuid::Uuid::new_v4()));
                    fs::rename(&dest, backup).map_err(|_| IO)?;
                }
                fs::rename(dir, &dest).map_err(|_| IO)?;
            }
            self.executable(version).ok_or(IO)?;
        }
        let previous = if old.current == current {
            old.previous
        } else {
            old.current
        };
        let data = serde_json::to_vec(&Selection { current, previous }).map_err(|_| IO)?;
        let mut next = tempfile::Builder::new()
            .prefix(".stage-")
            .tempfile_in(&self.dir)
            .map_err(|_| IO)?;
        next.write_all(&data).map_err(|_| IO)?;
        next.as_file().sync_all().map_err(|_| IO)?;
        next.persist(self.dir.join("active.json")).map_err(|_| IO)?;
        if let Ok(dir) = File::open(&self.dir) {
            let _ = dir.sync_all();
        }
        Ok(())
    }
}
