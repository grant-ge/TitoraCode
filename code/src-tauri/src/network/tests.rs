use super::*;
use std::fs;

#[test]
fn browser_opens_only_on_a_stable_route() {
    let root = tempfile::tempdir().unwrap();
    let net = Network::new(root.path().join("absent"), root.path().to_owned());
    net.with_browser_route(|route| {
        assert!(route.proxy.is_none());
        assert_eq!(route.regional, Regional::System);
        assert!(net.work.begin(Uuid::new_v4()).is_err());
        Ok(())
    })
    .unwrap();
    fn reject(_: Launch<'_>) -> Result<(), String> {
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
    assert!(net.auxiliary_environment().unwrap().address.is_none());
    net.with_login_route(|route| {
        assert!(route.proxy.is_none());
        assert_eq!(route.regional, Regional::System);
        Ok(())
    })
    .unwrap();
    let mut book = Library::default();
    book.settings.policy.extras = true;
    net.data.lock().unwrap().commit_library(Arc::new(book));
    assert!(net.auxiliary_environment().is_err());
    assert!(net.with_login_route(reject).is_err());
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

#[test]
#[cfg(unix)]
fn arbitrary_binary_is_not_a_bundled_engine() {
    assert_eq!(
        core::check_binary(std::path::Path::new("/bin/sh")).unwrap_err(),
        "core_invalid"
    );
}

#[cfg(windows)]
#[test]
fn windows_profile_key_round_trip() {
    use windows_sys::Win32::Security::Credentials::{CredDeleteW, CRED_TYPE_GENERIC};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("network.enc");
    let service: &'static str =
        Box::leak(format!("com.titora.tests.{}", Uuid::new_v4()).into_boxed_str());
    let reopen = || Vault::test_keyring(path.clone(), service);
    let mut book = Library::default();
    book.put(snapshot(), true).unwrap();
    reopen().save(&book).unwrap();
    let bytes = fs::read(&path).unwrap();
    let round_trip = reopen().load();
    let name: Vec<_> = format!("{service}.profiles-v2\0").encode_utf16().collect();
    // SAFETY: remove only this test's random credential via a terminated name.
    assert_ne!(
        unsafe { CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) },
        0
    );
    assert!(!String::from_utf8_lossy(&bytes).contains("private-material"));
    assert_eq!(round_trip.unwrap().unwrap().summary(), book.summary());
    assert!(matches!(reopen().load(),Err(e) if e=="keychain_unavailable"));
    assert_eq!(fs::read(path).unwrap(), bytes);
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "requires a disposable Secret Service desktop session"]
fn linux_keyring_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("network.enc");
    let service = "com.titora.code.tests.linux-keyring";
    let reopen = || Vault::test_keyring(path.clone(), service);
    let mut book = Library::default();
    book.put(snapshot(), true).unwrap();
    reopen().save(&book).unwrap();
    let bytes = fs::read(&path).unwrap();
    assert!(!String::from_utf8_lossy(&bytes).contains("private-material"));
    let restored = reopen().load().unwrap().unwrap();
    assert_eq!(restored.summary(), book.summary());
    assert!(std::process::Command::new("/usr/bin/secret-tool")
        .args(["clear", "application", service, "account", "profiles-v2"])
        .status()
        .unwrap()
        .success());
    assert!(matches!(reopen().load(), Err(e) if e == "keychain_unavailable"));
    assert_eq!(fs::read(&path).unwrap(), bytes);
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

// Exercise the real SOCKS5 UDP negotiation through the TCP-only gateway.
// Both the sender and destination are loopback. Never create a TUN here.
#[tokio::test]
async fn udp_association_returns_core_port_and_retires_with_route() {
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::{TcpStream, UdpSocket},
        process::Command,
        time::{sleep, timeout},
    };
    let binary =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist/tauri-assets/mihomo/mihomo");
    if !SUPPORTED || !binary.exists() {
        return;
    }
    core::check_binary(&binary).unwrap();
    let gateway = Gateway::new();
    gateway.bind().await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let local = "127.0.0.1";
    let sockets = core::mixed_sockets().unwrap();
    let port = sockets.0.local_addr().unwrap().port();
    assert_eq!(
        sockets.0.local_addr().unwrap(),
        sockets.1.local_addr().unwrap()
    );
    let mut cfg = json!({"mixed-port":port,"bind-address":local,"allow-lan":false,"log-level":"silent",
        "authentication":[format!("titora:{}",gateway.password())],
        "proxies":[{"name":EXIT,"type":"http","server":local,"port":port}]});
    policy::Policy {
        mode: policy::Mode::Global,
        ..Default::default()
    }
    .apply(&mut cfg)
    .unwrap();
    let path = dir.path().join("config.json");
    fs::write(&path, cfg.to_string()).unwrap();
    drop(sockets);
    let mut child = Command::new(binary)
        .arg("-d")
        .arg(dir.path())
        .arg("-f")
        .arg(path)
        .env_clear()
        .env("HOME", dir.path())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    timeout(Duration::from_secs(5), async {
        while TcpStream::connect((local, port)).await.is_err() {
            assert!(child.try_wait().unwrap().is_none());
            sleep(Duration::from_millis(30)).await;
        }
        gateway.route(port);
        let mut stream = TcpStream::connect((local, gateway.port().unwrap()))
            .await
            .unwrap();
        let mut request = vec![5, 1, 2, 1, 6];
        request.extend_from_slice(b"titora");
        request.push(32);
        request.extend_from_slice(gateway.password().as_bytes());
        request.extend_from_slice(&[5, 3, 0, 1, 0, 0, 0, 0, 0, 0]);
        stream.write_all(&request).await.unwrap();
        let mut reply = [0; 14];
        stream.read_exact(&mut reply).await.unwrap();
        assert_eq!(&reply[..12], &[5, 2, 1, 0, 5, 0, 0, 1, 127, 0, 0, 1]);
        assert_eq!(&reply[12..], &port.to_be_bytes());
        let client = UdpSocket::bind((local, 0)).await.unwrap();
        let target = UdpSocket::bind((local, 0)).await.unwrap();
        let mut packet = vec![0, 0, 0, 1, 127, 0, 0, 1];
        packet.extend_from_slice(&target.local_addr().unwrap().port().to_be_bytes());
        packet.push(42);
        let mut buf = [0; 32];
        // TCP readiness does not imply the UDP socket has bound yet.
        let (size, peer) = timeout(Duration::from_secs(2), async {
            loop {
                client.send_to(&packet, (local, port)).await.unwrap();
                if let Ok(reply) =
                    timeout(Duration::from_millis(200), target.recv_from(&mut buf)).await
                {
                    break reply.unwrap();
                }
            }
        })
        .await
        .expect("UDP relay did not deliver to the loopback target");
        assert_eq!(&buf[..size], &[42]);
        target.send_to(&[43], peer).await.unwrap();
        let size = client.recv(&mut buf).await.unwrap();
        assert_eq!(&buf[10..size], &[43]);
        gateway.route(0);
        assert!(stream.read_u8().await.is_err());
    })
    .await
    .expect("SOCKS5 UDP association timed out");
    child.kill().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn cli_child_receives_the_verified_route_and_zone_without_modifying_parent() {
    let parent = std::env::var_os("TZ");
    let route = Launch {
        version: 9,
        regional: Regional::resolve("exit", Some("Asia/Tokyo")),
        proxy: Some((13131, "fixture")),
    };
    let env = route.environment();
    let mut cmd = crate::cli::command("/bin/sh".into());
    env.apply(|key, value| {
        cmd.env(key, value);
    });
    let result = cmd
        .args([
            "-c",
            r#"
        test "$TZ" = Asia/Tokyo &&
        test "$HTTP_PROXY" = "http://titora:fixture@127.0.0.1:13131" &&
        test "$HTTPS_PROXY" = "$https_proxy" &&
        test "$https_proxy" = "$HTTP_PROXY" &&
        test "$NO_PROXY" = "localhost,127.0.0.1,::1"
    "#,
        ])
        .status()
        .await
        .unwrap();
    assert!(result.success());
    assert_eq!(std::env::var_os("TZ"), parent);
}
