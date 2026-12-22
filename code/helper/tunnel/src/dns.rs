use system_configuration::core_foundation::{
    array::CFArray, base::TCFType, dictionary::CFDictionary, propertylist::CFPropertyList,
    string::CFString,
};
use system_configuration::dynamic_store::SCDynamicStore;
use system_configuration_sys::dynamic_store::{
    SCDynamicStoreAddTemporaryValue, SCDynamicStoreCreate,
};

pub(super) fn open() -> Option<SCDynamicStore> {
    let name = CFString::new("TitoraCode tunnel DNS");
    // SAFETY: no callbacks or context. Transfer the retained non-null handle
    // exactly once. configd can be unavailable during wake or shutdown.
    unsafe {
        let raw = SCDynamicStoreCreate(
            std::ptr::null(),
            name.as_concrete_TypeRef(),
            None,
            std::ptr::null_mut(),
        );
        (!raw.is_null()).then(|| SCDynamicStore::wrap_under_create_rule(raw))
    }
}

const KEY: &str = "State:/Network/Service/com.titora.code.tunnel/DNS";
const IPV6: &str = "State:/Network/Global/IPv6";
const IPV4: &str = "State:/Network/Global/IPv4";

// Never copy a user's network preferences back over newer DHCP or VPN state.
// The temporary key is scoped to this session. Only closing it removes our value.
pub struct Dns {
    store: SCDynamicStore,
    value: CFPropertyList,
    network: CFPropertyList,
    ipv6: Option<CFPropertyList>,
}

impl Dns {
    pub fn install() -> Option<Self> {
        let store = open()?;
        let network = store.get(IPV4)?;
        let ipv6 = store.get(IPV6);
        let servers = CFArray::from_CFTypes(&[
            CFString::new("1.1.1.1"),
            CFString::new("2606:4700:4700::1111"),
        ]);
        let domains = CFArray::from_CFTypes(&[CFString::new("")]);
        let dict = CFDictionary::from_CFType_pairs(&[
            (CFString::new("ServerAddresses"), servers),
            (CFString::new("SupplementalMatchDomains"), domains),
        ]);
        let key = CFString::new(KEY);
        // SAFETY: all three retained CoreFoundation objects live through the call.
        let added = unsafe {
            SCDynamicStoreAddTemporaryValue(
                store.as_concrete_TypeRef(),
                key.as_concrete_TypeRef(),
                dict.as_CFTypeRef(),
            )
        };
        if added == 0 {
            return None;
        }
        let value = store.get(KEY)?;
        if value.as_CFType() != dict.as_CFType() {
            return None;
        }
        Some(Self {
            store,
            value,
            network,
            ipv6,
        })
    }

    pub fn changed(&mut self) -> Option<bool> {
        if self.store.get(KEY)? != self.value {
            return None;
        }
        let next = self.store.get(IPV4)?;
        let ipv6 = self.store.get(IPV6);
        let changed = next != self.network || ipv6 != self.ipv6;
        self.ipv6 = ipv6;
        self.network = next;
        Some(changed)
    }

    pub fn release(self) -> bool {
        drop(self);
        Self::absent()
    }

    pub fn absent() -> bool {
        let Some(reader) = open() else {
            return false;
        };
        // Session teardown and the reader's first query can cross in configd.
        for attempt in 0..5 {
            if attempt != 0 {
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            if reader
                .get_keys("^State:/Network/Service/com[.]titora[.]code[.]tunnel/DNS$")
                .is_some_and(|keys| keys.is_empty())
            {
                return true;
            }
        }
        false
    }
}
