//! Local tools are discovered without running a login shell or project scripts.
use super::{probe_version, Engine};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::OnceLock,
};

static ROOT: OnceLock<PathBuf> = OnceLock::new();
static PICKER: crate::lane::Lane = crate::lane::Lane::new("install_busy");

pub fn initialize(root: PathBuf) {
    let _ = ROOT.set(root);
}

fn executable(path: &Path) -> bool {
    if !path.is_absolute() {
        return false;
    }
    let Ok(meta) = path.metadata() else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 == 0 {
            return false;
        }
    }
    meta.is_file()
}

fn program(engine: Engine) -> String {
    format!("{}{}", engine.name(), std::env::consts::EXE_SUFFIX)
}

#[cfg(unix)]
pub(super) fn additional_paths(home: &Path, paths: &mut Vec<PathBuf>) {
    for dir in [
        ".npm-global/bin",
        ".npm/bin",
        ".volta/bin",
        ".local/share/mise/shims",
        ".asdf/shims",
        ".bun/bin",
    ] {
        paths.push(home.join(dir));
    }
    for key in ["NVM_BIN", "VOLTA_HOME", "NPM_CONFIG_PREFIX"] {
        if let Some(dir) = std::env::var_os(key)
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
        {
            paths.push(if key == "NVM_BIN" {
                dir
            } else {
                dir.join("bin")
            });
        }
    }
    let nvm = std::env::var_os("NVM_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| home.join(".nvm"));
    add_versions(
        &nvm.join("versions/node"),
        &nvm.join("alias/default"),
        "bin",
        paths,
    );
    for root in [
        home.join(".local/share/fnm"),
        home.join("Library/Application Support/fnm"),
    ] {
        paths.push(root.join("aliases/default/bin"));
        add_versions(
            &root.join("node-versions"),
            &root.join("default"),
            "installation/bin",
            paths,
        );
    }
}

#[cfg(unix)]
fn add_versions(root: &Path, alias: &Path, suffix: &str, paths: &mut Vec<PathBuf>) {
    let Ok(entries) = root.read_dir() else { return };
    let default = alias
        .is_file()
        .then(|| std::fs::File::open(alias).ok())
        .flatten()
        .and_then(|file| {
            use std::io::Read;
            let mut data = String::new();
            file.take(64).read_to_string(&mut data).ok()?;
            Some(data.trim().trim_start_matches('v').to_owned())
        })
        .unwrap_or_default();
    let mut versions = Vec::new();
    for entry in entries.take(128).flatten() {
        let name = entry.file_name();
        let Some(v) = name.to_str().and_then(|s| s.strip_prefix('v')) else {
            continue;
        };
        let Ok(version) = semver::Version::parse(v) else {
            continue;
        };
        let bin = entry.path().join(suffix);
        if executable(&bin.join("node")) {
            let selected = v == default
                || v.strip_prefix(&default)
                    .is_some_and(|tail| tail.starts_with('.'));
            versions.push((selected, version, bin));
        }
    }
    versions.sort_unstable_by(|a, b| b.cmp(a));
    // Keep PATH small even on machines with years of Node installations.
    // Include the preferred runtime and the first bin containing each CLI.
    let mut wanted = vec!["codex", "claude"];
    for (index, (_, _, dir)) in versions.into_iter().enumerate() {
        let previous = wanted.len();
        wanted.retain(|name| !executable(&dir.join(name)));
        if index == 0 || wanted.len() != previous {
            paths.push(dir);
        }
        if wanted.is_empty() {
            break;
        }
    }
}

fn preference(root: &Path, engine: Engine) -> PathBuf {
    root.join(format!("{}.json", engine.name()))
}

fn read_choice(root: &Path, engine: Engine) -> Result<Option<PathBuf>, String> {
    let file = preference(root, engine);
    match file.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Ok(m) if m.is_file() && m.len() <= 16384 => fs::read(file)
            .ok()
            .and_then(|data| serde_json::from_slice::<Option<PathBuf>>(&data).ok())
            .ok_or_else(|| "cli_config".into()),
        _ => Err("cli_config".into()),
    }
}

fn write_choice(root: &Path, engine: Engine, value: Option<&Path>) -> Result<(), String> {
    fn store(root: &Path, engine: Engine, value: Option<&Path>) -> std::io::Result<()> {
        crate::private_dir(root)?;
        let mut file = tempfile::NamedTempFile::new_in(root)?;
        file.write_all(&serde_json::to_vec(&value)?)?;
        file.as_file().sync_all()?;
        file.persist(preference(root, engine))?;
        Ok(())
    }
    store(root, engine, value).map_err(|_| "cli_config".to_owned())
}

pub(super) fn choice(engine: Engine) -> Result<Option<PathBuf>, String> {
    match ROOT.get() {
        Some(root) => read_choice(root, engine),
        None => Ok(None),
    }
}

#[cfg(windows)]
pub(crate) fn node_for(script: &Path) -> Option<PathBuf> {
    let local = script
        .ancestors()
        .find(|dir| dir.file_name().is_some_and(|name| name == "node_modules"))
        .and_then(Path::parent)
        .map(|p| p.join("node.exe"));
    let search = std::env::var_os("PATH").unwrap_or_default();
    local
        .into_iter()
        .chain(
            std::env::split_paths(&search)
                .filter(|p| p.is_absolute())
                .map(|p| p.join("node.exe")),
        )
        .find(|path| executable(path))
}

#[cfg(windows)]
fn npm_entry(engine: Engine) -> &'static str {
    match engine {
        Engine::Claude => "node_modules/@anthropic-ai/claude-code/cli.js",
        Engine::Codex => "node_modules/@openai/codex/bin/codex.js",
    }
}

fn search(engine: Engine) -> impl Iterator<Item = PathBuf> {
    let name = program(engine);
    let system = super::system_path();
    let dirs = std::env::split_paths(&system).collect::<Vec<_>>();
    dirs.into_iter().flat_map(move |dir| {
        #[cfg(windows)]
        {
            [dir.join(&name), dir.join(npm_entry(engine))]
        }
        #[cfg(not(windows))]
        {
            [dir.join(&name)]
        }
    })
}

fn valid_target(engine: Engine, path: &Path) -> bool {
    let native = path
        .file_name()
        .is_some_and(|name| name == std::ffi::OsStr::new(&program(engine)));
    #[cfg(windows)]
    let native = native
        || (path.ends_with(npm_entry(engine)) && executable(path) && node_for(path).is_some());
    native
        && path
            .to_str()
            .is_some_and(|s| !s.chars().any(char::is_control))
        && std::env::join_paths([path]).is_ok()
        && executable(path)
}

pub(super) fn resolve(engine: Engine, custom: Option<PathBuf>) -> Result<PathBuf, String> {
    if let Some(path) = custom {
        if valid_target(engine, &path) {
            return Ok(path);
        }
        return Err("cli_missing".into());
    }
    search(engine)
        .find(|path| valid_target(engine, path))
        .ok_or_else(|| "cli_missing".into())
}

// List alternatives without executing them. Keep launch precedence and
// collapse symlinks pointing at the same installation.
pub(super) fn candidates(engine: Engine) -> Vec<PathBuf> {
    let mut seen = std::collections::HashSet::new();
    search(engine)
        .filter(|path| valid_target(engine, path))
        .filter(|path| seen.insert(path.canonicalize().unwrap_or_else(|_| path.clone())))
        .take(8)
        .collect()
}

pub(super) fn matches_engine(engine: Engine, version: &str) -> bool {
    let version = version.to_ascii_lowercase();
    match engine {
        Engine::Codex => version.starts_with("codex-cli ") || version.starts_with("codex "),
        Engine::Claude => version.contains("claude code"),
    }
}

// The renderer cannot pass a command string or a filesystem path to execute.
#[tauri::command]
pub async fn cli_choose(engine: Engine, reset: bool) -> Result<bool, String> {
    let _job = PICKER.begin_host()?;
    let root = ROOT.get().ok_or("cli_config")?;
    let path = if reset {
        None
    } else {
        let Some(file) = rfd::AsyncFileDialog::new()
            .set_title(format!("Select {}", program(engine)))
            .pick_file()
            .await
        else {
            return Ok(false);
        };
        let path = file.path().to_owned();
        if !valid_target(engine, &path) {
            return Err("cli_invalid".into());
        }
        if !probe_version(&path)
            .await
            .is_some_and(|v| matches_engine(engine, &v))
        {
            return Err("probe_failed".into());
        }
        Some(path)
    };
    tauri::async_runtime::spawn_blocking(move || write_choice(root, engine, path.as_deref()))
        .await
        .map_err(|_| "cli_config")??;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn windows_cli_accepts_only_the_matching_package_and_node() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("CLI with spaces");
        for engine in [Engine::Claude, Engine::Codex] {
            let js = root.join(npm_entry(engine));
            fs::create_dir_all(js.parent().unwrap()).unwrap();
            fs::write(root.join("node.exe"), []).unwrap();
            fs::write(&js, []).unwrap();
            assert!(valid_target(engine, &js));
            assert_eq!(node_for(&js).unwrap(), root.join("node.exe"));
            let other = if engine == Engine::Claude {
                Engine::Codex
            } else {
                Engine::Claude
            };
            assert!(!valid_target(other, &js));
            for file in ["codex.cmd", "claude.ps1", "codex.js", "cli.js"] {
                let fake = root.join(file);
                fs::write(&fake, []).unwrap();
                assert!(!valid_target(engine, &fake));
            }
        }
    }

    #[test]
    fn settings_are_separate_recoverable_and_never_fall_back_on_damage() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("tools");
        let path = tmp.path().join("old location").join(program(Engine::Codex));
        write_choice(&root, Engine::Codex, Some(&path)).unwrap();
        assert_eq!(read_choice(&root, Engine::Claude).unwrap(), None);
        let selected = read_choice(&root, Engine::Codex).unwrap();
        assert_eq!(selected.as_ref(), Some(&path));
        assert_eq!(resolve(Engine::Codex, selected).unwrap_err(), "cli_missing");
        fs::write(preference(&root, Engine::Codex), "{").unwrap();
        assert!(read_choice(&root, Engine::Codex).is_err());
        write_choice(&root, Engine::Codex, None).unwrap();
        assert_eq!(read_choice(&root, Engine::Codex).unwrap(), None);
    }

    #[cfg(unix)]
    fn script(path: &Path, text: &str) {
        use std::os::unix::fs::PermissionsExt;
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn version_managers_prefer_default_then_latest_and_ignore_incomplete_installs() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        for version in ["v20.9.0", "v20.10.0", "v22.1.0", "invalid"] {
            script(&root.join(version).join("bin/node"), "#!/bin/sh\n");
        }
        script(&root.join("v20.9.0/bin/claude"), "#!/bin/sh\n");
        script(&root.join("v22.1.0/bin/codex"), "#!/bin/sh\n");
        script(&root.join("v24.1.0/bin/codex"), "#!/bin/sh\n");
        let alias = root.join("alias");
        fs::write(&alias, "20\n").unwrap();
        let mut paths = vec![];
        add_versions(root, &alias, "bin", &mut paths);
        assert_eq!(
            paths,
            ["v20.10.0", "v20.9.0", "v22.1.0"].map(|v| root.join(v).join("bin"))
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn npm_launcher_uses_its_own_node_even_with_spaces_in_the_path() {
        let tmp = tempfile::tempdir().unwrap();
        let bin = tmp.path().join("my tools");
        let exe = bin.join("codex");
        script(&exe, "#!/usr/bin/env node\n");
        assert!(valid_target(Engine::Codex, &exe));
        assert!(!valid_target(Engine::Claude, &exe));
        assert!(!valid_target(Engine::Codex, Path::new("codex")));
        script(
            &bin.join("node"),
            "#!/bin/sh\n[ \"$2\" = --version ] && echo 'codex-cli 0.180.0'\n",
        );
        let version = probe_version(&exe).await.unwrap();
        assert_eq!(version, "codex-cli 0.180.0");
        assert!(matches_engine(Engine::Codex, &version));
        assert!(!matches_engine(Engine::Claude, &version));
        assert!(matches_engine(Engine::Claude, "2.1.222 (Claude Code)"));
    }
}
