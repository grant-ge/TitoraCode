// macOS web proxies do not supply our private credentials. Keep this
// loopback-only HTTP adapter unprivileged and scoped to a single lease.
use super::{supervisor::Supervisor, *};
use tokio::net::TcpStream;

pub(super) struct WebProxy {
    pub port: u16,
    child: Supervisor,
}

impl WebProxy {
    pub async fn start(net: &Network, expected: &str) -> Result<Self, String> {
        let binary = net.binary.clone();
        let port = net.gateway.port().ok_or("network_unavailable")?;
        let password = net.gateway.password().to_owned();
        let adapter=tauri::async_runtime::spawn_blocking(move ||{
            let socket=std::net::TcpListener::bind(("127.0.0.1",0)).map_err(|_|"port_unavailable")?;
            let local=socket.local_addr().map_err(|_|"port_unavailable")?.port();
            let cfg=json!({
                "port":local,"bind-address":"127.0.0.1","allow-lan":false,"ipv6":true,"log-level":"silent",
                "profile":{"store-selected":false,"store-fake-ip":false},
                "proxies":[{"name":"workspace","type":"http","server":"127.0.0.1","port":port,"username":"titora","password":password}],
                "rules":["MATCH,workspace"]
            });
            drop(socket);
            let child=Supervisor::spawn(&binary,[&cfg.to_string(),"",""]).map_err(|_|"core_failed")?;
            Ok::<_,String>(Self{port:local,child})
        }).await.map_err(|_|"core_failed")??;
        for _ in 0..60 {
            if !adapter.child.running() {
                return Err("core_failed".into());
            }
            if TcpStream::connect(("127.0.0.1", adapter.port))
                .await
                .is_ok()
            {
                adapter.verify(expected).await?;
                return Ok(adapter);
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        Err("port_unavailable".into())
    }

    pub fn running(&self) -> bool {
        self.child.running()
    }
    pub async fn verify(&self, expected: &str) -> Result<(), String> {
        http::verify(Some(&format!("http://127.0.0.1:{}", self.port)), expected).await?;
        if !self.running() {
            return Err("core_failed".into());
        }
        Ok(())
    }
}
