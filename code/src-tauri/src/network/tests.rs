use super::*;
use std::fs;

#[test]
fn browser_opens_only_on_a_stable_route() {
    let root = tempfile::tempdir().unwrap();
    let net = Network::new(root.path().join("absent"), root.path().to_owned());
    net.with_browser_route(|route| {
        assert!(route.is_none());
        assert!(net.work.begin(Uuid::new_v4()).is_err());
        Ok(())
    })
    .unwrap();
    fn reject(_: Option<(u16, &str)>) -> Result<(), String> {
        panic!("must not open a browser")
    }
    let job = net.work.begin(Uuid::new_v4()).unwrap();
    assert_eq!(net.with_browser_route(reject).unwrap_err(), "network_busy");
    drop(job);
    net.data.lock().unwrap().error = Some("core_failed".into());
    assert_eq!(
        net.with_browser_route(reject).unwrap_err(),
        "network_unavailable"
    );
    net.data.lock().unwrap().error = None;
    net.shutdown();
    assert_eq!(
        net.with_browser_route(reject).unwrap_err(),
        "network_unavailable"
    );
}

fn profile(url: &str) -> Profile {
    Profile {
        key: None,
        name: String::new(),
        proxy_url: url.into(),
        tunnel_url: String::new(),
        exit_ip: String::new(),
        region: "auto".into(),
        choice: None,
    }
}

#[test]
fn config_owns_inbounds_and_does_not_embed_subscription_urls() {
    let mut p = profile("https://example.org/nodes?secret=token");
    p.tunnel_url = "https://example.org/relay".into();
    let cfg = config(&p, 9001, "control", Some((9002, "access"))).unwrap();
    assert_eq!(cfg["tun"]["enable"], false);
    assert_eq!(cfg["dns"]["enable"], false);
    assert_eq!(cfg["allow-lan"], false);
    assert_eq!(cfg["external-controller"], "127.0.0.1:9001");
    assert_eq!(cfg["authentication"][0], "titora:access");
    assert_eq!(
        cfg["proxy-providers"]["nodes"]["override"]["dialer-proxy"],
        RELAY
    );
    assert!(!cfg.to_string().contains("example.org"));
    assert!(config(&p, 9001, "control", None).unwrap()["mixed-port"].is_null());
}

#[test]
fn malformed_addresses_and_unknown_locales_fail_before_launch() {
    for url in [
        "file:///etc/hosts",
        "https://host/\nmore",
        "socks://localhost:0",
        "socks5://host/path",
    ] {
        assert!(profile(url).validate().is_err());
    }
    let mut p = profile("socks5://user:pa%40ss@localhost:1080");
    let cfg = config(&p, 8000, "a", None).unwrap();
    assert_eq!(cfg["proxies"][0]["password"], "pa@ss");
    p.region = "invalid".into();
    assert_eq!(p.validate().unwrap_err(), "invalid_region");
    p.region = "jp".into();
    p.exit_ip = "127.0".into();
    assert_eq!(p.validate().unwrap_err(), "invalid_ip");
}

fn snapshot() -> Saved {
    let mut p = profile("https://example.org/nodes?secret=token");
    let id = Uuid::new_v4();
    p.choice = Some(Choice {
        id,
        nodes: Some("Japan".into()),
        relay: None,
    });
    let source = Snapshot {
        origin: p.origin(),
        nodes: Some("private-material".into()),
        relay: None,
        catalog: Catalog {
            id,
            nodes: vec!["Japan".into()],
            relay: vec![],
        },
    };
    Saved {
        profile: p,
        snapshot: Some(Arc::new(source)),
    }
}

#[test]
fn selection_is_bound_to_origin_revision_and_membership() {
    let mut s = snapshot();
    assert!(s.validate().is_ok());
    s.profile.choice.as_mut().unwrap().nodes = Some("Missing".into());
    assert_eq!(s.validate().unwrap_err(), "missing_node");
    s.profile.choice.as_mut().unwrap().id = Uuid::new_v4();
    assert_eq!(s.validate().unwrap_err(), "refresh_subscription");
    let mut s = snapshot();
    s.profile.proxy_url.push('x');
    assert_eq!(s.validate().unwrap_err(), "refresh_subscription");
}

#[test]
fn vault_authenticates_and_preserves_last_valid_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("network.enc");
    let vault = Vault::new(path.clone(), true);
    assert!(vault.load().unwrap().is_none());
    let mut s = Library::default();
    s.put(snapshot(), true).unwrap();
    vault.save(&s).unwrap();
    let bytes = fs::read(&path).unwrap();
    for name in ["example.org", "private-material", "Japan"] {
        assert!(!String::from_utf8_lossy(&bytes).contains(name));
    }
    vault.save(&s).unwrap();
    assert_ne!(bytes, fs::read(&path).unwrap());
    let mut broken = s.current().unwrap().clone();
    broken.profile.choice = None;
    assert!(s.put(broken, true).is_err());
    assert!(vault.save(&s).is_err());
    assert_eq!(
        vault
            .load()
            .unwrap()
            .unwrap()
            .current()
            .unwrap()
            .snapshot
            .as_ref()
            .unwrap()
            .nodes
            .as_deref(),
        Some("private-material")
    );
    assert!(Vault::new(path.clone(), true).load().is_err());
    let mut corrupt = bytes;
    *corrupt.last_mut().unwrap() ^= 1;
    fs::write(&path, corrupt).unwrap();
    assert!(vault.load().is_err());
    fs::write(&path, b"truncated").unwrap();
    assert!(vault.load().is_err());
}

#[test]
fn encrypted_profiles_roundtrip_without_exposing_provider_urls() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("profiles.enc");
    let vault = Vault::new(path.clone(), true);
    let mut book = Library::default();
    let a = book.put(snapshot(), true).unwrap();
    let b = book.put(snapshot(), false).unwrap();
    let summaries = book.summary().to_string();
    for secret in ["example.org", "private-material", "Japan", "token"] {
        assert!(!summaries.contains(secret));
    }
    assert!(book.current().unwrap().profile.key == Some(a));
    book.choose(b).unwrap();
    vault.save(&book).unwrap();
    let mut loaded = vault.load().unwrap().unwrap();
    assert!(loaded.current().unwrap().profile.key == Some(b));
    assert!(loaded.get(a.id).is_some());
    assert!(loaded.remove(b, Some(b.id)).is_err());
    loaded.remove(b, None).unwrap();
    assert!(loaded.current().unwrap().profile.key == Some(a));
    loaded.remove(a, None).unwrap();
    vault.save(&loaded).unwrap();
    assert!(!path.exists());
}

#[test]
fn deleting_one_profile_retires_only_its_catalog() {
    let mut data = Data::default();
    let mut book = Library::default();
    let edit = snapshot();
    let id = edit.snapshot.as_ref().unwrap().catalog.id;
    data.draft = edit.snapshot.clone();
    let key = book.put(edit, true).unwrap();
    book.put(snapshot(), false).unwrap();
    data.commit_library(Arc::new(book.clone()));
    assert!(data.draft.is_none());
    assert!(data.library.as_ref().unwrap().snapshot(id).is_some());

    data.draft = snapshot().snapshot;
    book.remove(key, None).unwrap();
    data.commit_library(Arc::new(book));
    assert!(data.draft.is_some());
    assert!(data.library.as_ref().unwrap().snapshot(id).is_none());
}

#[test]
fn profile_revisions_reject_late_updates_deletion_and_switches() {
    let mut book = Library::default();
    let first = book.put(snapshot(), true).unwrap();
    let old = book.current().unwrap().clone();
    let mut refreshed = snapshot();
    refreshed.profile.key = Some(first);
    let latest = book.put(refreshed, true).unwrap();
    assert_eq!(latest.id, first.id);
    assert_ne!(latest.revision, first.revision);
    assert!(book.put(old, true).is_err());
    assert!(book.choose(first).is_err());
    assert!(book.remove(first, None).is_err());
    assert!(book.current().unwrap().profile.key == Some(latest));
}

#[test]
fn invalid_edit_cannot_replace_the_committed_profile() {
    let mut book = Library::default();
    let mut original = snapshot();
    original.profile.name = "Office".into();
    let key = book.put(original, true).unwrap();
    let committed = Arc::new(book);
    for name in [" office ", "bad\nname", &"x".repeat(65)] {
        let mut candidate = committed.clone();
        let mut edit = snapshot();
        edit.profile.name = name.into();
        assert!(Arc::make_mut(&mut candidate).put(edit, true).is_err());
        assert!(committed.current().unwrap().profile.key == Some(key));
    }
    let mut candidate = committed.clone();
    assert!(Arc::make_mut(&mut candidate)
        .put(committed.current().unwrap().clone(), true)
        .is_ok());
    assert!(committed.current().unwrap().profile.key == Some(key));
}

#[cfg(target_os = "macos")]
#[test]
fn arbitrary_binary_is_not_a_signed_bundled_engine() {
    assert_eq!(
        core::check_binary(std::path::Path::new("/bin/sh")).unwrap_err(),
        "core_invalid"
    );
}

#[test]
fn cancelled_job_does_not_cancel_a_successor() {
    let lane = Lane::new("network_busy");
    let first = Uuid::new_v4();
    let job = lane.begin(first).unwrap();
    assert!(lane.begin(Uuid::new_v4()).is_err());
    lane.cancel(Some(first));
    assert!(job.1.is_cancelled());
    drop(job);
    let next = lane.begin(Uuid::new_v4()).unwrap();
    lane.cancel(Some(first));
    assert!(!next.1.is_cancelled());
    lane.cancel(None);
    assert!(next.1.is_cancelled());
}
