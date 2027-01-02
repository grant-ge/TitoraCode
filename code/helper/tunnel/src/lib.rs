//! The socket itself is the lease. V2 has a fixed-size request,
//! followed by single-byte status probes or release. No paths, remote
//! addresses, DNS servers or configuration documents cross this boundary.
pub const APP: &str = "/Applications/TitoraCode.app";
pub const USER_CORE: &str = "/Applications/TitoraCode.app/Contents/Resources/mihomo/mihomo";
pub const SERVICE: &str =
    "/Applications/TitoraCode.app/Contents/Library/LaunchServices/com.titora.code.network";
pub const LEN: usize = 38;
pub const PING: u8 = b'?';
pub const STOP: u8 = b'-';
pub const READY: u8 = b'+';
pub const STOPPED: u8 = b'.';
pub const CHANGED: u8 = b'~';
pub const FAILURE: u8 = b'!';
pub const CONFLICT: u8 = b'#';
pub const PROXY_BUSY: u8 = b'P';
pub const PREPARE_FAILED: u8 = b'F';
pub const LAUNCH_FAILED: u8 = b'E';
pub const ROUTES_FAILED: u8 = b'V';
pub const DNS_FAILED: u8 = b'D';
pub const FILES_FAILED: u8 = b'C';
pub const RELEASED: u8 = b'R';
pub const CLEANUP_UNKNOWN: u8 = b'X';

pub fn request(port: u16, password: &str) -> Option<[u8; LEN]> {
    if port < 1024 || password.len() != 32 || !password.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut frame = [0; LEN];
    frame[..4].copy_from_slice(b"TTR2");
    frame[4..6].copy_from_slice(&port.to_be_bytes());
    frame[6..].copy_from_slice(password.as_bytes());
    Some(frame)
}

pub const HEALTH: [u8; LEN] = [b'2'; LEN];
pub fn system_request(port: u16) -> Option<[u8; LEN]> {
    if port < 1024 {
        return None;
    }
    let mut frame = [0; LEN];
    frame[..4].copy_from_slice(b"TTP2");
    frame[4..6].copy_from_slice(&port.to_be_bytes());
    Some(frame)
}
pub fn system_port(frame: &[u8; LEN]) -> Option<u16> {
    let port = u16::from_be_bytes([frame[4], frame[5]]);
    (system_request(port)? == *frame).then_some(port)
}

pub fn decode(frame: &[u8; LEN]) -> Option<(u16, &str)> {
    let port = u16::from_be_bytes([frame[4], frame[5]]);
    let password = std::str::from_utf8(&frame[6..]).ok()?;
    (request(port, password)? == *frame).then_some((port, password))
}

#[cfg(target_os = "macos")]
pub mod trust;

#[test]
fn strict_frame() {
    let key = "1234567890abcdef1234567890abcdef";
    assert!(request(80, key).is_none());
    assert!(system_request(80).is_none());
    let mut web = system_request(17897).unwrap();
    assert_eq!(system_port(&web), Some(17897));
    assert!(decode(&web).is_none());
    web[7] = 1;
    assert!(system_port(&web).is_none());
    assert!(request(34567, "arbitrary").is_none());
    let mut frame = request(34567, key).unwrap();
    assert_eq!(decode(&frame), Some((34567, key)));
    frame[3] = b'0';
    assert!(decode(&frame).is_none());
    frame[3] = b'2';
    frame[10] = b'/';
    assert!(decode(&frame).is_none());
}
