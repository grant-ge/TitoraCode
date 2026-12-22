use super::region::Regional;
use std::{sync::Arc, time::Duration};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{watch, OnceCell, Semaphore},
    task::JoinHandle,
    time::timeout,
};
use uuid::Uuid;

// An application-lifetime address keeps existing proxy-aware clients usable
// when a replacement core is validated on a new port. The kernel authenticates
// requests. No HTTP parsing, DNS or direct destination fallback in this layer.
pub struct Gateway {
    proxy: OnceCell<(u16, JoinHandle<()>)>,
    route: watch::Sender<u16>,
    password: String,
}
impl Gateway {
    pub fn new() -> Self {
        Self {
            proxy: OnceCell::new(),
            route: watch::channel(0).0,
            password: Uuid::new_v4().simple().to_string(),
        }
    }
    pub fn password(&self) -> &str {
        &self.password
    }

    pub fn route(&self, port: u16) {
        // Each publication retires the previous generation, including port reuse.
        self.route.send_replace(port);
    }
    pub fn port(&self) -> Option<u16> {
        self.proxy.get().map(|(port, _)| *port)
    }
    #[cfg(debug_assertions)]
    pub fn address(&self) -> Option<String> {
        self.port().map(|port| proxy_url(port, self.password()))
    }
    pub fn close(&self) {
        self.route(0);
        if let Some((_, task)) = self.proxy.get() {
            task.abort()
        }
    }
    pub async fn bind(&self) -> Result<(), String> {
        self.proxy
            .get_or_try_init(|| async {
                let listener = TcpListener::bind(("127.0.0.1", 0))
                    .await
                    .map_err(|_| "port_unavailable")?;
                let address = listener.local_addr().map_err(|_| "port_unavailable")?;
                let route = self.route.clone();
                let task = tokio::spawn(async move {
                    let slots = Arc::new(Semaphore::new(128));
                    loop {
                        let Ok((client, _)) = listener.accept().await else {
                            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                            continue;
                        };
                        let mut generation = route.subscribe();
                        let port = *generation.borrow_and_update();
                        if port == 0 {
                            continue;
                        }
                        let Ok(permit) = slots.clone().try_acquire_owned() else {
                            continue;
                        };
                        tokio::spawn(async move {
                            let _permit = permit;
                            tokio::select! {
                                biased;
                                _ = generation.changed() => {}
                                _ = forward(client, port, Duration::from_secs(10)) => {}
                            }
                        });
                    }
                });
                Ok::<_, String>((address.port(), task))
            })
            .await?;
        Ok(())
    }
}

impl Drop for Gateway {
    fn drop(&mut self) {
        self.close()
    }
}

pub(super) async fn forward(
    mut client: TcpStream,
    port: u16,
    deadline: Duration,
) -> std::io::Result<()> {
    // HTTP and SOCKS clients speak first. Avoid opening another socket for
    // idle local clients. Established tunnels can stay idle indefinitely.
    if timeout(deadline, client.peek(&mut [0])).await?? == 0 {
        return Ok(());
    }
    let mut upstream = timeout(deadline, TcpStream::connect(("127.0.0.1", port))).await??;
    tokio::io::copy_bidirectional(&mut client, &mut upstream).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        time::{timeout, Duration},
    };

    #[tokio::test]
    async fn silent_clients_expire_without_opening_upstream_connections() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let local = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let mut client = TcpStream::connect(local.local_addr().unwrap())
            .await
            .unwrap();
        let (socket, _) = local.accept().await.unwrap();
        let err = forward(
            socket,
            upstream.local_addr().unwrap().port(),
            Duration::from_millis(20),
        )
        .await
        .unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::TimedOut);
        assert!(client.read_u8().await.is_err());
        assert!(timeout(Duration::from_millis(20), upstream.accept())
            .await
            .is_err());
    }

    #[tokio::test]
    async fn changing_route_disconnects_old_streams_even_when_the_port_is_reused() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = upstream.local_addr().unwrap().port();
        let gateway = Gateway::new();
        gateway.bind().await.unwrap();
        gateway.route(port);
        timeout(Duration::from_secs(2), async {
            for next in [port, 0] {
                let mut client = TcpStream::connect(("127.0.0.1", gateway.port().unwrap()))
                    .await
                    .unwrap();
                client.write_u8(7).await.unwrap();
                let (mut peer, _) = upstream.accept().await.unwrap();
                assert_eq!(peer.read_u8().await.unwrap(), 7);
                gateway.route(next);
                assert!(peer.read_u8().await.is_err());
                assert!(client.read_u8().await.is_err());
            }
        })
        .await
        .expect("retired streams still open");
        gateway.close();
    }
}

fn proxy_url(port: u16, password: &str) -> String {
    format!("http://titora:{password}@127.0.0.1:{port}")
}

// Only the native opener receives borrowed credentials. Never serialize this
// object, or construct a second snapshot while allocating a login session.
pub(crate) struct Launch<'a> {
    pub version: u64,
    pub regional: Regional,
    pub proxy: Option<(u16, &'a str)>,
}
impl Launch<'_> {
    pub(crate) fn environment(self) -> Environment {
        Environment {
            address: self.proxy.map(|(port, password)| proxy_url(port, password)),
            version: self.version,
            regional: self.regional,
        }
    }
}

#[derive(Default)]
pub struct Environment {
    pub(crate) regional: Regional,
    pub version: u64,
    pub address: Option<String>,
}
impl Environment {
    pub fn key(&self) -> String {
        self.regional.key(self.address.is_some())
    }
    pub fn apply(&self, mut set: impl FnMut(&str, &str)) {
        if let Some(url) = &self.address {
            for key in [
                "HTTP_PROXY",
                "HTTPS_PROXY",
                "ALL_PROXY",
                "http_proxy",
                "https_proxy",
                "all_proxy",
            ] {
                set(key, url)
            }
            for key in ["NO_PROXY", "no_proxy"] {
                set(key, "localhost,127.0.0.1,::1")
            }
            self.regional.apply(set);
        }
    }
}
