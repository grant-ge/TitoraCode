use super::{wire, Result, LOST};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::UnixStream,
};

pub fn connect() -> Result<UnixStream> {
    let (app, mut service) = UnixStream::pair().map_err(|_| LOST)?;
    tokio::spawn(async move {
        let mut frame = [0; wire::LEN];
        if service.read_exact(&mut frame).await.is_err()
            || (wire::decode(&frame).is_none()
                && wire::system_port(&frame).is_none()
                && frame != wire::HEALTH)
        {
            return;
        }
        if frame == wire::HEALTH {
            let _ = service.write_all(&[wire::READY, wire::STOPPED]).await;
            return;
        }
        let mut response = wire::READY;
        while service.write_u8(response).await.is_ok() {
            match service.read_u8().await {
                Ok(wire::STOP) => {
                    let _ = service.write_u8(wire::STOPPED).await;
                    break;
                }
                Ok(wire::PING) => response = wire::CHANGED,
                _ => break,
            }
        }
    });
    Ok(app)
}
