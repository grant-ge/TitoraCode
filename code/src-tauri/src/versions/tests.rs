use super::*;
use std::fs;

#[test]
fn release_names_cannot_choose_sources_or_paths() {
    for bad in [
        "",
        "..",
        "/tmp/a",
        "1.2",
        "0.0.0.0",
        "01.2.3",
        "2.3.4-beta",
        "2.3.4/../../",
        "2.3.4\n",
        "1.2.٣",
        "99999999.0.1",
    ] {
        assert!(!valid(bad), "{bad}");
    }
    assert!(valid("0.177.4"));
    assert!(serde_json::from_str::<Change>(r#"{"kind":"install","url":"file:///tmp/a"}"#).is_err());
}

#[cfg(unix)]
fn fixture(store: &Store, v: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let dir = store.dir.join(v).join("bin");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join(store.engine.name());
    fs::write(&path, "unverified test fixture").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o500)).unwrap();
    let release = dir.parent().unwrap();
    fs::write(
        release.join("verified.json"),
        package::stamp(store.engine, release).unwrap(),
    )
    .unwrap();
    path
}

#[cfg(unix)]
#[test]
fn restart_and_recovery_never_follow_incomplete_releases() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path(), Engine::Claude);
    let lock = store.lock().unwrap();
    fixture(&store, "2.1.9");
    store.activate(Some("2.1.9".into()), None).unwrap();
    let path = fixture(&store, "2.1.10");
    let interrupted = store.dir.join(".stage-interrupted");
    fs::create_dir(&interrupted).unwrap();
    std::os::unix::fs::symlink(&store.dir, store.dir.join(".stage-link")).unwrap();
    assert!(store.lock().is_err());
    assert!(interrupted.exists());
    drop(lock);
    let store = Store::new(root.path(), Engine::Claude);
    let _lock = store.lock().unwrap();
    assert!(!interrupted.exists());
    assert_eq!(store.installed(), ["2.1.10", "2.1.9"]);
    assert_eq!(store.selection().current.as_deref(), Some("2.1.9"));
    store.activate(Some("2.1.10".into()), None).unwrap();
    assert_eq!(store.selection().previous.as_deref(), Some("2.1.9"));
    assert!(store.activate(Some("2.2.0".into()), None).is_err());
    assert_eq!(store.selection().current.as_deref(), Some("2.1.10"));
    fs::remove_file(&path).unwrap();
    std::os::unix::fs::symlink("/bin/sh", path).unwrap();
    assert_eq!(store.selection().current.as_deref(), Some("2.1.9"));
    fs::write(store.dir.join("active.json"), b"{").unwrap();
    assert!(store.selection().current.is_none());
}

#[cfg(unix)]
#[tokio::test]
async fn cancellation_and_bad_signatures_preserve_active_release() {
    let root = tempfile::tempdir().unwrap();
    let store = || Store::new(root.path(), Engine::Codex);
    fixture(&store(), "1.2.3");
    fixture(&store(), "1.2.4");
    store().activate(Some("1.2.3".into()), None).unwrap();
    let token = CancellationToken::new();
    let act = || Change::Activate {
        version: "1.2.4".into(),
    };
    assert_eq!(
        change(store(), act(), None, &token, |_| {})
            .await
            .unwrap_err(),
        "invalid_signature"
    );
    assert_eq!(
        change(store(), act(), None, &token, |_| token.cancel())
            .await
            .unwrap_err(),
        "cancelled"
    );
    assert_eq!(store().selection().current.as_deref(), Some("1.2.3"));
    assert_eq!(fs::read_dir(store().dir).unwrap().count(), 3);
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[tokio::test]
#[ignore = "downloads official native releases into a temporary directory"]
async fn live_install() {
    let root = tempfile::tempdir().unwrap();
    ROOT.set(root.path().to_owned()).unwrap();
    for engine in ENGINES {
        let store = || Store::new(root.path(), engine);
        let token = CancellationToken::new();
        change(
            store(),
            Change::Install { version: None },
            Some(Environment::default()),
            &token,
            |s| println!("{engine:?} {s:?}"),
        )
        .await
        .unwrap();
        let version = store().selection().current.unwrap();
        println!("{engine:?} {version}");
        assert_eq!(store().installed(), [version.as_str()]);
        let active = engine.executable().unwrap();
        assert!(active.starts_with(root.path()));
        let mut shell_path = std::ffi::OsString::new();
        crate::cli::launch_environment(None, |key, value| {
            if key == "PATH" {
                shell_path = value.to_owned()
            }
        });
        assert!(std::env::split_paths(&shell_path).any(|path| path.join(engine.name()) == active));
        if engine.system_executable().is_ok() {
            change(store(), Change::System, None, &token, |_| {})
                .await
                .unwrap();
            assert!(store().selection().current.is_none());
            assert_eq!(engine.executable(), engine.system_executable());
        }
        change(
            store(),
            Change::Activate {
                version: version.clone(),
            },
            None,
            &token,
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(store().selection().current, Some(version));
    }
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[tokio::test]
#[ignore = "downloads two pinned Claude Code releases into a temporary directory"]
async fn live_rollback() {
    let root = tempfile::tempdir().unwrap();
    let store = || Store::new(root.path(), Engine::Claude);
    let token = CancellationToken::new();
    let releases = ["2.1.222", "2.1.347"];
    for v in releases {
        change(
            store(),
            Change::Install {
                version: Some(v.into()),
            },
            Some(Environment::default()),
            &token,
            |s| println!("Claude {v} {s:?}"),
        )
        .await
        .unwrap();
        assert_eq!(store().selection().current.as_deref(), Some(v));
    }
    let previous = store().selection().previous.unwrap();
    assert_eq!(previous, releases[0]);
    change(
        store(),
        Change::Activate { version: previous },
        None,
        &token,
        |_| {},
    )
    .await
    .unwrap();
    assert_eq!(store().selection().current.as_deref(), Some(releases[0]));
    assert_eq!(store().selection().previous.as_deref(), Some(releases[1]));
}

#[test]
fn reject_damaged_archive_and_executable_link() {
    use flate2::{write::GzEncoder, Compression};
    use ring::digest::{digest, SHA512};
    let root = tempfile::tempdir().unwrap();
    let archive = root.path().join("archive");
    let dest = root.path().join("release");
    let mut builder = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
    let mut link = tar::Header::new_gnu();
    link.set_entry_type(tar::EntryType::Symlink);
    link.set_size(0);
    builder
        .append_link(&mut link, "package/claude", "/bin/sh")
        .unwrap();
    let bytes = builder.into_inner().unwrap().finish().unwrap();
    fs::write(&archive, &bytes).unwrap();
    let extract = |hash: &[u8]| {
        package::extract(
            Engine::Claude,
            &archive,
            hash,
            &dest,
            &CancellationToken::new(),
        )
    };
    assert_eq!(extract(&[0; 64]).unwrap_err(), "invalid_checksum");
    assert_eq!(
        extract(digest(&SHA512, &bytes).as_ref()).unwrap_err(),
        "invalid_release"
    );
    assert!(!dest.exists());
}

#[cfg(unix)]
#[test]
fn damaged_binary_is_skipped_and_can_be_reinstalled() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path(), Engine::Claude);
    let _lock = store.lock().unwrap();
    let path = fixture(&store, "1.0.0");
    store.activate(Some("1.0.0".into()), None).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(&path, b"broken").unwrap();
    assert!(store.selection().current.is_none());
    let staged = store.dir.join(".stage-repair");
    fs::create_dir_all(staged.join("bin")).unwrap();
    let replacement = staged.join("bin/claude");
    fs::write(&replacement, b"restored").unwrap();
    fs::set_permissions(&replacement, fs::Permissions::from_mode(0o500)).unwrap();
    store.activate(Some("1.0.0".into()), Some(&staged)).unwrap();
    assert_eq!(store.selection().current.as_deref(), Some("1.0.0"));
    assert_eq!(fs::read(&path).unwrap(), b"restored");
}
