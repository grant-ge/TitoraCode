// Optional external TCP entries have independent budgets and cancellation.
// A reserved socket starts accepting only after the verified route commits.
use super::{gateway::forward, policy::Policy, *};
use std::net::{Ipv4Addr, SocketAddrV4};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::Semaphore,
    task::JoinHandle,
    time::timeout,
};

pub struct Ports {
    pub local: u16,
    pub lan: u16,
    pub secret: String,
}

impl Ports {
    pub async fn check(&self, credential: Uuid) -> Result<(), String> {
        for (port, user, key) in [
            (self.local, "local", credential.simple().to_string()),
            (self.lan, "share", self.secret.clone()),
        ] {
            let verify = async {
                let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.ok()?;
                let mut reply = [0; 2];
                s.write_all(&[5, 2, 0, 2]).await.ok()?;
                s.read_exact(&mut reply).await.ok()?;
                if reply != [5, 2] {
                    return None;
                }
                let mut request = vec![1, user.len() as u8];
                request.extend_from_slice(user.as_bytes());
                request.push(key.len() as u8);
                request.extend_from_slice(key.as_bytes());
                s.write_all(&request).await.ok()?;
                s.read_exact(&mut reply).await.ok()?;
                (reply == [1, 0]).then_some(())
            };
            timeout(Duration::from_secs(2), verify)
                .await
                .ok()
                .flatten()
                .ok_or("port_unavailable")?;
        }
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Interface {
    ip: Ipv4Addr,
    mask: Ipv4Addr,
}
impl Interface {
    pub(super) fn present(self) -> bool {
        interfaces().contains(&self)
    }
    fn allows(self, peer: Ipv4Addr) -> bool {
        peer.is_private() && (peer & self.mask) == (self.ip & self.mask)
    }
}
#[cfg(target_os = "macos")]
fn interfaces() -> Vec<Interface> {
    use std::ffi::CStr;
    let mut out = vec![];
    let mut head = std::ptr::null_mut();
    // SAFETY: getifaddrs owns all pointers until freeifaddrs. Only read IPv4
    // sockaddr_in entries and copy the values, never retain the list.
    unsafe {
        if libc::getifaddrs(&mut head) != 0 {
            return out;
        }
        let mut item = head;
        while let Some(a) = item.as_ref() {
            item = a.ifa_next;
            if a.ifa_addr.is_null()
                || a.ifa_netmask.is_null()
                || a.ifa_name.is_null()
                || (*a.ifa_addr).sa_family as i32 != libc::AF_INET
                || (*a.ifa_addr).sa_len < 8
                || (*a.ifa_netmask).sa_len < 8
                || a.ifa_flags & libc::IFF_UP as u32 == 0
                || !CStr::from_ptr(a.ifa_name).to_bytes().starts_with(b"en")
            {
                continue;
            }
            let read = |v: *const libc::sockaddr| {
                Ipv4Addr::from(
                    (*v.cast::<libc::sockaddr_in>())
                        .sin_addr
                        .s_addr
                        .to_ne_bytes(),
                )
            };
            let ip = read(a.ifa_addr);
            let mask = read(a.ifa_netmask);
            if ip.is_private()
                && u32::from(mask).leading_ones() >= 8
                && u32::from(mask).count_ones() == u32::from(mask).leading_ones()
            {
                out.push(Interface { ip, mask })
            }
        }
        libc::freeifaddrs(head);
    }
    out
}
#[cfg(not(target_os = "macos"))]
fn interfaces() -> Vec<Interface> {
    vec![]
}

struct Listener {
    port: u16,
    interface: Option<Interface>,
    cancel: CancellationToken,
    task: JoinHandle<()>,
}
impl Drop for Listener {
    fn drop(&mut self) {
        self.cancel.cancel();
        self.task.abort()
    }
}
impl Listener {
    fn start(socket: Arc<TcpListener>, target: u16, interface: Option<Interface>) -> Self {
        let port = socket.local_addr().expect("bound TCP socket").port();
        let cancel = CancellationToken::new();
        let token = cancel.clone();
        let task = tokio::spawn(async move {
            let slots = Arc::new(Semaphore::new(48));
            loop {
                let Ok((client, peer)) = socket.accept().await else {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    continue;
                };
                if let Some(nic) = interface {
                    if !matches!(peer.ip(),std::net::IpAddr::V4(ip) if nic.allows(ip)) {
                        continue;
                    }
                }
                let Ok(permit) = slots.clone().try_acquire_owned() else {
                    continue;
                };
                let stop = token.clone();
                tokio::spawn(async move {
                    let _slot = permit;
                    tokio::select! {biased; _=stop.cancelled()=>{},_=forward(client,target,Duration::from_secs(8))=>{}}
                });
            }
        });
        Self {
            port,
            interface,
            cancel,
            task,
        }
    }
}

#[derive(Default)]
pub(super) struct Access {
    socket: Option<Arc<TcpListener>>,
    local: Option<Listener>,
    lan: Option<Listener>,
}
impl Access {
    pub fn summary(&self) -> Value {
        json!({"port":self.local.as_ref().map(|s|s.port),"lan":self.lan.as_ref().and_then(|s|s.interface).map(|v|v.ip)})
    }
    pub fn active(&self) -> bool {
        self.socket.is_some()
    }
    pub fn port(&self) -> Option<u16> {
        self.local.as_ref().map(|s| s.port)
    }
    pub fn suspend(&mut self) {
        self.lan = None;
        self.local = None;
    }
    pub fn activate(&mut self, core: &Core) {
        self.suspend();
        if let (Some(socket), Some(ports)) = (&self.socket, &core.exports) {
            self.local = Some(Listener::start(socket.clone(), ports.local, None));
        }
    }
    pub fn interface(&self) -> Option<Interface> {
        self.lan.as_ref().and_then(|s| s.interface)
    }
    pub fn retire_missing(&mut self, missing: Option<Interface>) -> bool {
        if missing.is_some() && self.interface() == missing {
            self.lan = None;
            return true;
        }
        false
    }
    pub async fn prepare(net: &Network, policy: &Policy) -> Result<Self, String> {
        if !policy.fixed {
            return Ok(Self::default());
        }
        let saved = net.data.lock().unwrap().access.socket.clone();
        let socket = match saved {
            Some(s) if s.local_addr().is_ok_and(|a| a.port() == policy.port) => s,
            _ => Arc::new(
                TcpListener::bind((Ipv4Addr::LOCALHOST, policy.port))
                    .await
                    .map_err(|_| "port_unavailable")?,
            ),
        };
        Ok(Self {
            socket: Some(socket),
            ..Default::default()
        })
    }
}

#[tauri::command]
pub async fn network_access(host: Host<'_>) -> Result<Value, String> {
    let book = host.library().await?;
    let service = super::tunnel::health(&host).await;
    let ips = interfaces()
        .into_iter()
        .map(|nic| nic.ip)
        .collect::<Vec<_>>();
    Ok(
        json!({"policy":book.settings.policy,"revision":book.settings.revision,"addresses":ips,"service":service}),
    )
}

#[tauri::command]
pub async fn network_share(
    app: AppHandle,
    host: Host<'_>,
    address: Option<Ipv4Addr>,
    version: u64,
) -> Result<(), String> {
    let job = host.work.begin(Uuid::new_v4())?;
    if let Some(ip) = address {
        let nic = interfaces()
            .into_iter()
            .find(|i| i.ip == ip)
            .ok_or("lan_invalid")?;
        let port = host
            .data
            .lock()
            .unwrap()
            .access
            .port()
            .ok_or("network_unavailable")?;
        let socket = TcpListener::bind(SocketAddrV4::new(ip, port))
            .await
            .map_err(|_| "port_unavailable")?;
        let mut d = host.data.lock().unwrap();
        if version != d.version
            || job.1.is_cancelled()
            || d.power.paused()
            || d.access.lan.is_some()
            || !interfaces().contains(&nic)
        {
            return Err("lan_invalid".into());
        }
        let target = d
            .live
            .as_ref()
            .filter(|l| l.core.running() && l.probe.is_some())
            .and_then(|l| l.core.exports.as_ref())
            .ok_or("network_unavailable")?
            .lan;
        d.access.lan = Some(Listener::start(Arc::new(socket), target, Some(nic)));
    } else {
        host.data.lock().unwrap().access.lan = None;
    }
    host.finish(&app, job);
    Ok(())
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CopyKind {
    Command,
    Secret,
    LanKey,
}

fn command(port: u16, key: Option<Uuid>) -> String {
    let auth = key
        .map(|id| format!("local:{}@", id.simple()))
        .unwrap_or_default();
    let endpoint = format!("{auth}127.0.0.1:{port}");
    format!(
        r#"export HTTP_PROXY=http://{endpoint} HTTPS_PROXY=http://{endpoint} ALL_PROXY=socks5h://{endpoint} NO_PROXY=localhost,127.0.0.1,::1
export http_proxy="$HTTP_PROXY" https_proxy="$HTTPS_PROXY" all_proxy="$ALL_PROXY" no_proxy="$NO_PROXY""#
    )
}

fn export(host: &Network, kind: CopyKind, version: u64) -> Result<String, String> {
    let d = host.data.lock().unwrap();
    let live = d
        .live
        .as_ref()
        .filter(|l| l.core.running() && l.probe.is_some())
        .ok_or("network_unavailable")?;
    let port = d.access.port().ok_or("network_unavailable")?;
    if d.version != version || d.power.paused() || d.stage.is_some() {
        return Err("network_unavailable".into());
    }
    match kind {
        CopyKind::LanKey => {
            d.access.lan.as_ref().ok_or("lan_invalid")?;
            Ok(live
                .core
                .exports
                .as_ref()
                .ok_or("network_unavailable")?
                .secret
                .clone())
        }
        CopyKind::Command => Ok(command(port, None)),
        CopyKind::Secret => Ok(command(
            port,
            Some(
                d.library
                    .as_ref()
                    .ok_or("network_unavailable")?
                    .settings
                    .credential,
            ),
        )),
    }
}

// Synchronous Tauri commands run on the main thread. No secret crosses IPC.
#[tauri::command]
pub fn network_copy(host: Host<'_>, kind: CopyKind, version: u64) -> Result<(), String> {
    let value = export(&host, kind, version)?;
    if isolated() {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        unsafe extern "C" {
            fn tt_copy_proxy(text: *const std::ffi::c_char, sensitive: bool) -> bool;
        }
        let text = std::ffi::CString::new(value).map_err(|_| "clipboard_failed")?;
        // SAFETY: the AppKit bridge copies the UTF-8 string synchronously.
        if unsafe { tt_copy_proxy(text.as_ptr(), !matches!(kind, CopyKind::Command)) } {
            return Ok(());
        }
    }
    Err("clipboard_failed".into())
}

#[test]
fn commands_require_explicit_password_export() {
    let key = Uuid::new_v4();
    let plain = command(7897, None);
    assert!(!plain.contains('@'));
    assert!(plain.contains("HTTP_PROXY=http://127.0.0.1:7897"));
    assert!(plain.contains("ALL_PROXY=socks5h://127.0.0.1:7897"));
    assert!(plain.contains("no_proxy=\"$NO_PROXY\""));
    assert!(command(17897, Some(key)).contains(&format!("local:{}@127.0.0.1:17897", key.simple())));
}

#[tauri::command]
pub async fn network_policy(
    app: AppHandle,
    host: Host<'_>,
    policy: Policy,
    revision: Uuid,
    rotate: bool,
) -> Result<(), String> {
    let job = host.work.begin(Uuid::new_v4())?;
    policy.compile()?;
    let mut book = host.library().await?;
    if book.settings.revision != revision {
        return Err("stale_profile".into());
    }
    let settings = &mut Arc::make_mut(&mut book).settings;
    settings.revision = Uuid::new_v4();
    settings.policy = policy;
    if rotate {
        settings.credential = Uuid::new_v4()
    }
    let saved = {
        let d = host.data.lock().unwrap();
        if d.power.paused() {
            return Err("network_busy".into());
        }
        d.live.as_ref().map(|l| l.saved.clone())
    };
    if let Some(saved) = saved {
        let result = host.inner().connect(&app, saved, &job.1, Some(book)).await;
        let version = {
            let mut d = host.data.lock().unwrap();
            d.stage = None;
            d.version
        };
        host.finish(&app, job);
        result?;
        monitor(app, host.inner(), version)
    } else {
        let _reservation = Access::prepare(&host, &book.settings.policy).await?;
        if job.1.is_cancelled() {
            return Err("cancelled".into());
        }
        host.persist(&book).await?;
        host.data.lock().unwrap().commit_library(book);
        host.finish(&app, job);
    }
    Ok(())
}
#[test]
fn share_only_accepts_private_same_subnet() {
    let nic = Interface {
        ip: Ipv4Addr::new(192, 168, 4, 5),
        mask: Ipv4Addr::new(255, 255, 255, 0),
    };
    assert!(nic.allows(Ipv4Addr::new(192, 168, 4, 6)));
    assert!(!nic.allows(Ipv4Addr::new(192, 168, 5, 6)));
    assert!(!nic.allows(Ipv4Addr::LOCALHOST));
}
