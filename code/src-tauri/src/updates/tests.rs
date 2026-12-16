use super::*;
use serde_json::{json, Value};
use tempfile::TempDir;

fn fixture() -> (TempDir, Updates) {
    let root = tempfile::tempdir().unwrap();
    let service = Updates::new(
        root.path().join("updates"),
        "com.titora.code.preview",
        Version::new(1, 4, 9),
    );
    (root, service)
}
fn upload(v: &str) -> Value {
    json!({"name":format!("TitoraCode-preview-{v}-arm64.dmg"),"state":"uploaded","size":3,
        "browser_download_url":"https://example.invalid/ignored","digest":format!("sha256:{}","a".repeat(64))})
}
fn feed(items: Vec<Value>) -> Vec<u8> {
    serde_json::to_vec(
        &json!({"tag_name":"tauri-preview","draft":false,"prerelease":true,"assets":items}),
    )
    .unwrap()
}
fn asset(v: &str) -> Asset {
    Asset {
        version: v.into(),
        size: 3,
        sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into(),
    }
}

#[test]
fn numeric_order_and_exact_asset_binding() {
    let (_tmp, u) = fixture();
    let catalog = u
        .catalog(&feed(vec![
            upload("1.4.9"),
            upload("1.4.10"),
            upload("1.4.8"),
        ]))
        .unwrap();
    let latest = catalog.latest.as_ref().unwrap();
    assert_eq!(latest.version, "1.4.10");
    assert_eq!(catalog.backup.as_ref().unwrap().version, "1.4.9");
    assert!(catalog.offers(latest));
    assert!(!catalog.offers(&asset("1.4.10")));
    assert_eq!(u.download_url(latest),"https://github.com/grant-ge/TitoraCode/releases/download/tauri-preview/TitoraCode-preview-1.4.10-arm64.dmg");
    assert!(u
        .catalog(&feed(vec![upload("1.4.7")]))
        .unwrap()
        .latest
        .is_none());
}

#[test]
fn reject_mixed_channels_untrusted_inputs_and_ambiguous_assets() {
    let (_tmp, mut u) = fixture();
    for v in ["../bad", "01.2.3", "1.0.0-beta", "1.0.0+custom", "1.2"] {
        assert!(u.catalog(&feed(vec![upload(v)])).is_err());
    }
    for (key, value) in [
        ("state", json!("uploading")),
        ("size", json!(0)),
        ("size", json!(catalog::MAX_BYTES + 1)),
        ("digest", json!(null)),
        ("digest", json!("sha256:bad")),
    ] {
        let mut item = upload("2.0.0");
        item[key] = value;
        assert!(u.catalog(&feed(vec![item])).is_err());
    }
    let ok = upload("2.0.0");
    assert!(u.catalog(&feed(vec![ok.clone(), ok.clone()])).is_err());
    u.channel = "stable";
    assert!(u.catalog(&feed(vec![ok])).is_err());
    assert!(
        serde_json::from_str::<Action>(r#"{"kind":"download","url":"file:///tmp/test"}"#).is_err()
    );
}

#[cfg(unix)]
#[test]
fn interrupted_transfer_respects_other_instances_and_symlinks() {
    let (root, u) = fixture();
    let lock = u.lock().unwrap();
    let partial = u.dir.join(".stage-interrupted");
    fs::create_dir(&partial).unwrap();
    std::os::unix::fs::symlink(root.path(), u.dir.join(".stage-link")).unwrap();
    fs::write(root.path().join("unrelated"), "keep").unwrap();
    std::os::unix::fs::symlink(
        root.path().join("unrelated"),
        u.dir.join(asset("1.4.8").filename()),
    )
    .unwrap();
    assert!(u.lock().is_err());
    assert!(partial.exists());
    drop(lock);
    let _lock = u.lock().unwrap();
    assert!(!partial.exists());
    assert!(u.cached().unwrap().is_empty());
    assert!(root.path().join("unrelated").exists());
}

#[cfg(unix)]
#[test]
fn commit_preserves_recovery_on_failed_publish_and_bounds_cache() {
    let (_tmp, u) = fixture();
    let _lock = u.lock().unwrap();
    let path = u.dir.join("test");
    for v in ["1.4.7", "1.4.8", "1.4.9", "1.4.10", "1.4.11"] {
        fs::write(&path, "abc").unwrap();
        u.commit(&path, &asset(v)).unwrap();
    }
    assert!(u.commit(&path, &asset("1.4.12")).is_err());
    assert_eq!(
        u.cached().unwrap(),
        vec![asset("1.4.11"), asset("1.4.9"), asset("1.4.8")]
    );
}

#[tokio::test]
async fn verify_digest_is_not_sufficient_to_authorize_open() {
    let (root, u) = fixture();
    let file = root.path().join("test.dmg");
    let img = asset("1.4.9");
    let cancel = CancellationToken::new();
    fs::write(&file, "abc").unwrap();
    verify::checksum(&file, &img, &cancel).unwrap();
    assert_eq!(
        u.verify(&file, &img, &cancel).await.unwrap_err(),
        "update_signature"
    );
    fs::write(&file, "bad").unwrap();
    assert_eq!(
        u.verify(&file, &img, &cancel).await.unwrap_err(),
        "update_corrupt"
    );
    cancel.cancel();
    assert_eq!(
        verify::checksum(&file, &img, &cancel).unwrap_err(),
        "cancelled"
    );
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[tokio::test]
#[ignore = "checks the public preview release channel without downloading a disk image"]
async fn live_preview_channel() {
    let (_tmp, u) = fixture();
    match u
        .run(
            Action::Check,
            Some(Environment::default()),
            &CancellationToken::new(),
            |_| {},
        )
        .await
    {
        Ok(snapshot) => assert!(snapshot.catalog.is_some()),
        Err(e) => assert_eq!(e, "release_missing"),
    }
    assert_eq!(fs::read_dir(&u.dir).unwrap().count(), 0);
}

#[test]
fn stable_catalog_binds_each_image_to_its_public_version_tag() {
    let (_tmp, mut u) = fixture();
    u.channel = "stable";
    let release = |v: &str| {
        let mut image = upload(v);
        image["name"] = json!(format!("TitoraCode-stable-{v}-arm64.dmg"));
        json!({"tag_name":format!("macos-v{v}"),"draft":false,"prerelease":false,"assets":[image]})
    };
    let parse = |list: Vec<Value>| u.catalog(&serde_json::to_vec(&list).unwrap());
    let mut preview = release("9.0.0");
    preview["prerelease"] = json!(true);
    let mut draft = release("9.0.1");
    draft["draft"] = json!(true);
    let result = parse(vec![draft, release("1.4.9"), preview, release("1.4.17")]).unwrap();
    assert_eq!(result.backup.unwrap().version, "1.4.9");
    assert_eq!(u.download_url(&result.latest.unwrap()), "https://github.com/grant-ge/TitoraCode/releases/download/macos-v1.4.17/TitoraCode-stable-1.4.17-arm64.dmg");
    let mut wrong = release("1.4.17");
    wrong["tag_name"] = json!("macos-v1.4.18");
    assert!(parse(vec![wrong]).is_err());
    assert!(parse(vec![release("1.4.17"), release("1.4.17")]).is_err());
}
