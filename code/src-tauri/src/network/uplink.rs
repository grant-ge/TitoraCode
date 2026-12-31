//! A long-lived QUIC socket must not be routed back into its own subscription
//! when the system installs the TUN. Bind only the physical first hop, in a new
//! unprivileged core. Never give the privileged helper node addresses or rules.
use super::*;
#[cfg(any(target_os = "linux", test))]
use serde_json::Value;
#[cfg(any(windows, target_os = "linux"))]
use tokio::process::Command;

#[cfg(any(windows, target_os = "linux"))]
const UNAVAILABLE: &str = "tun_uplink";

#[cfg(any(target_os = "linux", test))]
fn interface(routes: &[Value]) -> Option<&str> {
    let mut best = None;
    let mut metric = u64::MAX;
    for route in routes {
        if route["dst"] != "default" {
            continue;
        }
        let rank = route["metric"].as_u64().unwrap_or(0);
        if rank < metric {
            best = route["dev"].as_str();
            metric = rank;
        } else if rank == metric && best != route["dev"].as_str() {
            best = None;
        }
    }
    best.filter(|dev| {
        !dev.is_empty()
            && dev.len() < 16
            && *dev != "lo"
            && *dev != "titora0"
            && dev
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
    })
}

#[cfg(target_os = "linux")]
async fn default_interface() -> Result<String, String> {
    // TUN owns a separate routing table. During node switches the main table
    // still describes the uplink. Do not guess between equal-cost routes.
    let mut cmd = Command::new("/usr/sbin/ip");
    cmd.env_clear()
        .kill_on_drop(true)
        .args(["-j", "-4", "route", "show", "table", "main", "default"]);
    let output = tokio::time::timeout(Duration::from_secs(2), cmd.output())
        .await
        .map_err(|_| UNAVAILABLE)?
        .map_err(|_| UNAVAILABLE)?;
    if !output.status.success() || output.stdout.len() > 65536 {
        return Err(UNAVAILABLE.into());
    }
    let routes: Vec<Value> = serde_json::from_slice(&output.stdout).map_err(|_| UNAVAILABLE)?;
    interface(&routes)
        .map(str::to_owned)
        .ok_or_else(|| UNAVAILABLE.into())
}

#[cfg(windows)]
async fn default_interface() -> Result<String, String> {
    let mut cmd =
        Command::new(crate::windows_resource("windows/TitoraRoute.exe").ok_or(UNAVAILABLE)?);
    cmd.creation_flags(0x08000000)
        .kill_on_drop(true)
        .arg("--uplink");
    let output = tokio::time::timeout(Duration::from_secs(5), cmd.output())
        .await
        .map_err(|_| UNAVAILABLE)?
        .map_err(|_| UNAVAILABLE)?;
    let name = String::from_utf8(output.stdout).map_err(|_| UNAVAILABLE)?;
    if !output.status.success()
        || name.is_empty()
        || name.len() > 1024
        || name.chars().any(char::is_control)
    {
        return Err(UNAVAILABLE.into());
    }
    Ok(name)
}

#[cfg(any(target_os = "linux", test))]
pub(super) fn configure(cfg: &mut Value, dev: &str) {
    let providers = &mut cfg["proxy-providers"];
    let first = if providers.get("relay").is_some() {
        "relay"
    } else {
        "nodes"
    };
    providers[first]["override"]["interface-name"] = json!(dev);
}

#[cfg(any(windows, target_os = "linux"))]
impl Network {
    pub(super) async fn bound_core(
        self: &Arc<Self>,
        current: &Core,
        saved: &Saved,
        settings: &policy::Settings,
    ) -> Result<Option<Arc<Core>>, String> {
        // Windows TUN replaces the default route for both TCP and UDP.
        // Normal app and system proxy sessions keep OS adapter selection.
        #[cfg(windows)]
        let _ = current;
        #[cfg(target_os = "linux")]
        {
            let Some(choice) = &saved.profile.choice else {
                return Ok(None);
            };
            let Some(name) = choice.relay.as_ref().or(choice.nodes.as_ref()) else {
                return Ok(None);
            };
            let group = if choice.relay.is_some() {
                Group::Relay
            } else {
                Group::Nodes
            };
            if !current.quic(group, name).await? {
                return Ok(None);
            }
        }
        let dev = default_interface().await?;
        let core = self
            .launch_with_interface(
                saved.profile.clone(),
                saved.snapshot.clone(),
                Some((self.gateway.password().to_owned(), settings.clone())),
                Some(dev),
            )
            .await?;
        if let Some(ports) = &core.exports {
            ports.check(settings.credential).await?;
        }
        core.apply(&saved.profile).await?;
        Ok(Some(core))
    }

    pub(super) async fn stage_uplink(
        self: &Arc<Self>,
        ip: &str,
    ) -> Result<Option<Arc<Core>>, String> {
        let (current, saved, settings) = {
            let data = self.data.lock().unwrap();
            let live = data.live.as_ref().ok_or("network_unavailable")?;
            let settings = data
                .library
                .as_ref()
                .ok_or("network_unavailable")?
                .settings
                .clone();
            (live.core.clone(), live.saved.clone(), settings)
        };
        let core = self.bound_core(&current, &saved, &settings).await?;
        if let Some(bound) = &core {
            http::verify_exit(Some(&bound.probe_url()), ip, true).await?;
        }
        Ok(core)
    }

    // Keep the ordinary session until teardown, including failed verification.
    // All three listeners switch with the same core. The saved profile is untouched.
    pub(super) fn swap_uplink(&self, next: Option<Arc<Core>>) {
        let mut data = self.data.lock().unwrap();
        let Some(live) = data.live.as_mut() else {
            return;
        };
        let restoring = next.is_none();
        let Some(core) = next.or_else(|| live.unbound.take()) else {
            return;
        };
        let old = std::mem::replace(&mut live.core, core.clone());
        let retired = if restoring {
            Some(old)
        } else {
            live.unbound.replace(old)
        };
        if live.probe.is_some() && !data.power.paused() && !self.closing.load(Ordering::Acquire) {
            data.access.activate(&core);
            self.gateway.route(core.port);
        }
        drop(data);
        drop(retired);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selects_one_uplink_without_touching_the_second_hop() {
        let wifi = json!({"dst":"default","dev":"wlp194s0","metric":600});
        let wired = json!({"dst":"default","dev":"eth0","metric":100});
        assert_eq!(interface(&[wifi.clone(), wired]), Some("eth0"));
        assert!(interface(&[wifi, json!({"dst":"default","dev":"eth0","metric":600})]).is_none());
        assert!(interface(&[json!({"dst":"default","dev":"titora0"})]).is_none());
        let mut cfg =
            json!({"proxy-providers":{"nodes":{"override":{"dialer-proxy":"relay"}},"relay":{}}});
        configure(&mut cfg, "eth0");
        assert_eq!(
            cfg["proxy-providers"]["nodes"]["override"],
            json!({"dialer-proxy":"relay"})
        );
        assert_eq!(
            cfg["proxy-providers"]["relay"]["override"]["interface-name"],
            "eth0"
        );
        let mut single = json!({"proxy-providers":{"nodes":{}}});
        configure(&mut single, "wlp194s0");
        assert_eq!(
            single["proxy-providers"]["nodes"]["override"]["interface-name"],
            "wlp194s0"
        );
    }
}
