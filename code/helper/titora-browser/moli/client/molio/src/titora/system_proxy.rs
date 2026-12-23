//! macOS policy for managed sessions without an explicit Titora gateway.
//! Resolve on the network worker, before DNS, without polling or changing
//! system preferences. Never retry a failed proxy as a direct connection.
use std::{net::Ipv6Addr, ptr};

use anyhow::{Context, Result, bail, ensure};
use core_foundation::{
    array::{CFArray, CFArrayRef},
    base::{CFType, TCFType},
    dictionary::{CFDictionary, CFDictionaryRef},
    number::CFNumber,
    string::{CFString, CFStringRef},
    url::{CFURL, CFURLCreateWithString, CFURLRef},
};
use moli_curl::ProxyRoute;
use url::{Host, Position, Url};

#[link(name = "CFNetwork", kind = "framework")]
unsafe extern "C" {
    fn CFNetworkCopySystemProxySettings() -> CFDictionaryRef;
    fn CFNetworkCopyProxiesForURL(url: CFURLRef, settings: CFDictionaryRef) -> CFArrayRef;
    static kCFProxyTypeKey: CFStringRef;
    static kCFProxyHostNameKey: CFStringRef;
    static kCFProxyPortNumberKey: CFStringRef;
    static kCFProxyTypeNone: CFStringRef;
    static kCFProxyTypeHTTP: CFStringRef;
    static kCFProxyTypeHTTPS: CFStringRef;
    static kCFProxyTypeSOCKS: CFStringRef;
}

type Settings = CFDictionary<CFString, CFType>;

pub(super) fn resolve(target: &Url) -> Result<ProxyRoute> {
    // SAFETY: Copy returns a retained dictionary of string keys and CF objects.
    let raw = unsafe { CFNetworkCopySystemProxySettings() };
    ensure!(!raw.is_null(), "macOS proxy settings unavailable");
    let settings = unsafe { Settings::wrap_under_create_rule(raw) };
    route(target, &settings)
}

fn enabled(settings: &Settings, name: &'static str) -> Result<bool> {
    let Some(value) = settings.find(CFString::from_static_string(name)) else {
        return Ok(false);
    };
    match value.downcast::<CFNumber>().and_then(|n| n.to_i64()) {
        Some(0) => Ok(false),
        Some(1) => Ok(true),
        _ => bail!("invalid macOS proxy flag"),
    }
}

fn route(target: &Url, settings: &Settings) -> Result<ProxyRoute> {
    // CFNetwork can return DIRECT as the last alternative for a PAC URL.
    // Do not execute untrusted PAC scripts or discard that first hop.
    ensure!(
        !enabled(settings, "ProxyAutoConfigEnable")?
            && !enabled(settings, "ProxyAutoDiscoveryEnable")?,
        "automatic proxy requires an explicit Titora proxy"
    );
    let (scheme, flag, server) = match target.scheme() {
        "http" | "ws" => ("http", "HTTPEnable", "HTTPProxy"),
        "https" | "wss" => ("https", "HTTPSEnable", "HTTPSProxy"),
        _ => bail!("unsupported proxy destination"),
    };
    // During a configuration change CFNetwork can report DIRECT for an
    // enabled proxy with a missing host. Distinguish this from a bypass rule.
    for (flag, server) in [(flag, server), ("SOCKSEnable", "SOCKSProxy")] {
        if enabled(settings, flag)? {
            ensure!(
                settings
                    .find(CFString::from_static_string(server))
                    .and_then(|v| v.downcast::<CFString>())
                    .is_some_and(|s| !s.to_string().trim().is_empty()),
                "missing macOS proxy server"
            );
        }
    }
    ensure!(target.has_host(), "missing proxy destination");
    // Only the origin is needed for manual proxies, including exception rules.
    let authority = &target[Position::BeforeHost..Position::AfterPort];
    let origin = CFString::new(&format!("{scheme}://{authority}/"));
    // SAFETY: input references remain live for the calls. Create/Copy each
    // transfer one ownership reference, released by the CF wrappers below.
    let raw =
        unsafe { CFURLCreateWithString(ptr::null(), origin.as_concrete_TypeRef(), ptr::null()) };
    ensure!(!raw.is_null(), "invalid proxy destination");
    let url = unsafe { CFURL::wrap_under_create_rule(raw) };
    let raw = unsafe {
        CFNetworkCopyProxiesForURL(url.as_concrete_TypeRef(), settings.as_concrete_TypeRef())
    };
    ensure!(!raw.is_null(), "macOS proxy lookup failed");
    let choices = unsafe { CFArray::<Settings>::wrap_under_create_rule(raw) };
    let first = choices.get(0).context("empty macOS proxy result")?;
    decode(&first)
}

fn decode(choice: &Settings) -> Result<ProxyRoute> {
    // SAFETY: CFNetwork's exported keys and type constants are immutable
    // CFStrings with process lifetime. Dictionary lookups borrow their keys.
    let key = |raw| unsafe { CFString::wrap_under_get_rule(raw) };
    let kind = choice
        .find(unsafe { kCFProxyTypeKey })
        .and_then(|value| value.downcast::<CFString>())
        .context("missing macOS proxy type")?;
    let scheme = if kind == key(unsafe { kCFProxyTypeNone }) {
        return Ok(ProxyRoute::Direct);
    } else if kind == key(unsafe { kCFProxyTypeHTTP }) || kind == key(unsafe { kCFProxyTypeHTTPS })
    {
        // The macOS HTTPS field describes HTTP CONNECT, not TLS to the gateway.
        "http"
    } else if kind == key(unsafe { kCFProxyTypeSOCKS }) {
        "socks5h"
    } else {
        bail!("unsupported macOS proxy type")
    };
    let host = choice
        .find(unsafe { kCFProxyHostNameKey })
        .and_then(|value| value.downcast::<CFString>())
        .context("missing macOS proxy host")?
        .to_string();
    let port = choice
        .find(unsafe { kCFProxyPortNumberKey })
        .and_then(|value| value.downcast::<CFNumber>())
        .and_then(|n| n.to_i64())
        .and_then(|n| u16::try_from(n).ok())
        .filter(|n| *n != 0)
        .context("invalid macOS proxy port")?;
    let host = match host.parse::<Ipv6Addr>() {
        Ok(ip) => Host::Ipv6(ip),
        Err(_) => Host::parse(&host).context("invalid macOS proxy host")?,
    };
    ProxyRoute::from_proxy_url(&format!("{scheme}://{host}:{port}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn policy(kind: &str, host: &str, port: i32) -> Settings {
        Settings::from_CFType_pairs(&[
            (
                CFString::new(&format!("{kind}Enable")),
                CFNumber::from(1).as_CFType(),
            ),
            (
                CFString::new(&format!("{kind}Proxy")),
                CFString::new(host).as_CFType(),
            ),
            (
                CFString::new(&format!("{kind}Port")),
                CFNumber::from(port).as_CFType(),
            ),
            (
                CFString::new("ExceptionsList"),
                CFArray::from_CFTypes(&[CFString::new("*.bypass.test")]).as_CFType(),
            ),
        ])
    }

    fn check(url: &str, settings: &Settings) -> Result<ProxyRoute> {
        route(&Url::parse(url)?, settings)
    }

    #[test]
    fn change_and_disable_proxy_without_retaining_old_destination() -> Result<()> {
        let target = "https://example.test/private?q=secret";
        let disabled = Settings::from_CFType_pairs(&[]);
        assert_eq!(check(target, &disabled)?, ProxyRoute::Direct);
        for port in [7897, 7898] {
            let settings = policy("HTTPS", "127.0.0.1", port);
            let expected = ProxyRoute::from_proxy_url(&format!("http://127.0.0.1:{port}"))?;
            assert_eq!(check(target, &settings)?, expected);
            assert_eq!(check("wss://example.test/", &settings)?, expected);
            assert_eq!(
                check("https://one.bypass.test/", &settings)?,
                ProxyRoute::Direct
            );
            assert_eq!(
                check("http://example.test/", &settings)?,
                ProxyRoute::Direct
            );
        }
        assert_eq!(check(target, &disabled)?, ProxyRoute::Direct);
        Ok(())
    }

    #[test]
    fn http_and_socks_preserve_remote_resolution() -> Result<()> {
        let http = policy("HTTP", "proxy.test", 80);
        for target in ["http://example.test/", "ws://example.test:8080/"] {
            assert_eq!(
                check(target, &http)?,
                ProxyRoute::from_proxy_url("http://proxy.test:80")?
            );
        }
        let socks = policy("SOCKS", "::1", 1080);
        for target in [
            "https://example.test/",
            "wss://example.test/",
            "http://example.test/",
        ] {
            assert_eq!(
                check(target, &socks)?,
                ProxyRoute::from_proxy_url("socks5h://[::1]:1080")?
            );
        }
        Ok(())
    }

    #[test]
    fn never_fall_back_to_direct_on_invalid_or_automatic_configuration() {
        let url = "https://example.test/";
        for key in [
            "ProxyAutoConfigEnable",
            "ProxyAutoDiscoveryEnable",
            "HTTPSEnable",
            "SOCKSEnable",
        ] {
            let settings =
                Settings::from_CFType_pairs(&[(CFString::new(key), CFNumber::from(1).as_CFType())]);
            assert!(check(url, &settings).is_err());
        }
        assert!(decode(&Settings::from_CFType_pairs(&[])).is_err());
        for (host, port) in [
            ("localhost", 0),
            ("localhost", 65536),
            ("bad@host", 7897),
            ("", 7897),
        ] {
            assert!(
                check(url, &policy("HTTPS", host, port)).is_err(),
                "{host}:{port}"
            );
        }
    }
}
