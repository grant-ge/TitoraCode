// Separate test process: the resolver belongs to a single browser lifetime.
use std::sync::atomic::{AtomicUsize, Ordering};

use anyhow::{Result, bail};
use moli_curl::{ProxyRoute, install_system_proxy_resolver, select_proxy_route};
use url::Url;

static LOOKUPS: AtomicUsize = AtomicUsize::new(0);

fn resolve(_: &Url) -> Result<ProxyRoute> {
    match LOOKUPS.fetch_add(1, Ordering::Relaxed) {
        0 => ProxyRoute::from_proxy_url("http://system.test:7897"),
        1 => bail!("system settings unavailable"),
        _ => Ok(ProxyRoute::Direct),
    }
}

#[test]
fn explicit_gateway_wins_and_system_failures_do_not_fall_through() -> Result<()> {
    let target = Url::parse("https://example.test/")?;
    let gateway = "http://127.0.0.1:9000";
    install_system_proxy_resolver(resolve)?;
    assert!(install_system_proxy_resolver(resolve).is_err());
    assert_eq!(
        select_proxy_route(&target, Some(gateway), Some(""))?,
        ProxyRoute::from_proxy_url(gateway)?
    );
    assert_eq!(LOOKUPS.load(Ordering::Relaxed), 0);
    assert_eq!(
        select_proxy_route(&target, None, None)?,
        ProxyRoute::from_proxy_url("http://system.test:7897")?
    );
    assert!(select_proxy_route(&target, None, None).is_err());
    assert_eq!(select_proxy_route(&target, None, None)?, ProxyRoute::Direct);
    Ok(())
}
