// A temporary per-service State key is owned by this configd session.
// Never edit Setup preferences or restore snapshots over somebody else's VPN.
use super::{console_owner, dns::open, Route};
use std::{thread::sleep, time::Duration};
use system_configuration::{
    core_foundation::{
        array::CFArray,
        base::{CFType, TCFType},
        dictionary::CFDictionary,
        number::CFNumber,
        propertylist::CFPropertyList,
        string::CFString,
    },
    dynamic_store::SCDynamicStore,
};
use system_configuration_sys::dynamic_store::SCDynamicStoreAddTemporaryValue;

const PRIMARY: &str = "State:/Network/Global/IPv4";
const GLOBAL: &str = "State:/Network/Global/Proxies";

fn field(dict: &CFDictionary, name: &str) -> Option<CFType> {
    let raw = *dict.find(CFString::new(name).as_CFTypeRef())?;
    // SAFETY: the caller retains the property list dictionary while the
    // borrowed value is retained. Downcasts below check its runtime type.
    Some(unsafe { CFType::wrap_under_get_rule(raw) })
}
fn conflict(dict: &CFDictionary) -> bool {
    [
        "ProxyAutoConfigEnable",
        "ProxyAutoDiscoveryEnable",
        "SOCKSEnable",
        "FTPEnable",
        "RTSPEnable",
        "GopherEnable",
    ]
    .iter()
    .any(|name| enabled(dict, name))
}
fn enabled(dict: &CFDictionary, name: &str) -> bool {
    field(dict, name).is_some_and(|v| v.downcast::<CFNumber>().and_then(|n| n.to_i64()) != Some(0))
}
fn matches_port(dict: &CFDictionary, port: u16) -> bool {
    ["HTTP", "HTTPS"].iter().all(|kind| owns(dict, kind, port))
}
fn owns(dict: &CFDictionary, kind: &str, port: u16) -> bool {
    enabled(dict, &format!("{kind}Enable"))
        && field(dict, &format!("{kind}Proxy")) == Some(CFString::new("127.0.0.1").as_CFType())
        && field(dict, &format!("{kind}Port"))
            .and_then(|n| n.downcast::<CFNumber>())
            .and_then(|n| n.to_i64())
            == Some(port.into())
}
fn settings(port: u16) -> CFDictionary {
    let mut pairs = vec![];
    for name in ["HTTP", "HTTPS"] {
        for (suffix, value) in [
            ("Enable", CFNumber::from(1).as_CFType()),
            ("Proxy", CFString::new("127.0.0.1").as_CFType()),
            ("Port", CFNumber::from(i32::from(port)).as_CFType()),
        ] {
            pairs.push((CFString::new(&format!("{name}{suffix}")), value))
        }
    }
    let bypass = CFArray::from_CFTypes(&["localhost", "127.0.0.1", "::1"].map(CFString::new));
    pairs.push((CFString::new("ExceptionsList"), bypass.as_CFType()));
    CFDictionary::from_CFType_pairs(&pairs).into_untyped()
}
pub struct Proxy {
    store: SCDynamicStore,
    network: CFPropertyList,
    key: String,
    port: u16,
}
impl Proxy {
    pub fn install(port: u16) -> Option<Self> {
        let store = open()?;
        let network = store.get(PRIMARY)?;
        let id = field(&network.downcast::<CFDictionary>()?, "PrimaryService")?
            .downcast::<CFString>()?
            .to_string();
        if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            return None;
        }
        if let Some(global) = store.get(GLOBAL) {
            let current = global.downcast::<CFDictionary>()?;
            if conflict(&current)
                || enabled(&current, "HTTPEnable")
                || enabled(&current, "HTTPSEnable")
            {
                return None;
            }
        }
        let key = format!("State:/Network/Service/{id}/Proxies");
        let path = CFString::new(&key);
        let value = settings(port);
        // SAFETY: all CF objects remain alive throughout this create-only call.
        if unsafe {
            SCDynamicStoreAddTemporaryValue(
                store.as_concrete_TypeRef(),
                path.as_concrete_TypeRef(),
                value.as_CFTypeRef(),
            )
        } == 0
        {
            return None;
        }
        let proxy = Self {
            store,
            network,
            key,
            port,
        };
        for _ in 0..20 {
            if proxy.valid() == Some(true) {
                return Some(proxy);
            }
            sleep(Duration::from_millis(75))
        }
        None
    }
    fn valid(&self) -> Option<bool> {
        let global = self.store.get(GLOBAL)?.downcast::<CFDictionary>()?;
        Some(
            self.network == self.store.get(PRIMARY)?
                && self.store.get(self.key.as_str())?.as_CFType()
                    == settings(self.port).as_CFType()
                && !conflict(&global)
                && matches_port(&global, self.port),
        )
    }
}
impl Route for Proxy {
    fn running(&mut self) -> bool {
        true
    }
    fn changed(&mut self, wake: bool, owner: i32) -> Option<bool> {
        (console_owner(owner) && self.valid()?).then_some(wake)
    }
    fn finish(self) -> bool {
        let port = self.port;
        drop(self);
        let Some(store) = open() else { return false };
        for _ in 0..20 {
            sleep(Duration::from_millis(75));
            // The global dictionary may disappear when the last proxy is
            // removed. Distinguish a confirmed absence from a failed read.
            match store.get(GLOBAL).and_then(|v| v.downcast::<CFDictionary>()) {
                Some(d) if !owns(&d, "HTTP", port) && !owns(&d, "HTTPS", port) => return true,
                None if store
                    .get_keys("^State:/Network/Global/Proxies$")
                    .is_some_and(|keys| keys.is_empty()) =>
                {
                    return true
                }
                _ => {}
            }
        }
        false
    }
}
#[test]
fn requires_both_loopback_proxies() {
    let dict = settings(17897);
    assert!(!conflict(&dict));
    assert!(matches_port(&dict, 17897));
    assert!(!matches_port(&dict, 7897));
    let partial = CFDictionary::from_CFType_pairs(&[
        (CFString::new("HTTPEnable"), CFNumber::from(1).as_CFType()),
        (
            CFString::new("HTTPProxy"),
            CFString::new("127.0.0.1").as_CFType(),
        ),
        (CFString::new("HTTPPort"), CFNumber::from(17897).as_CFType()),
    ])
    .into_untyped();
    assert!(!matches_port(&partial, 17897));
    assert!(owns(&partial, "HTTP", 17897));
    let pac = CFDictionary::from_CFType_pairs(&[(
        CFString::new("ProxyAutoConfigEnable"),
        CFNumber::from(1),
    )]);
    assert!(conflict(&pac.into_untyped()));
}
