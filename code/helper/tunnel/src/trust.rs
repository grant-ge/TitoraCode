use core_foundation::{base::TCFType, data::CFData, url::CFURL};
use security_framework::os::macos::code_signing::{
    Flags, GuestAttributes, SecCode, SecRequirement, SecStaticCode,
};
use std::{os::unix::fs::MetadataExt, path::Path};

fn requirement(id: &str) -> Option<SecRequirement> {
    format!(r#"anchor apple generic and certificate leaf[subject.OU] = "3X5DVPNRS7" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and identifier "{id}""#).parse().ok()
}

fn app(code: &SecCode) -> Option<()> {
    code.check_validity(Flags::NONE, &requirement("com.titora.code")?)
        .ok()?;
    let path = code.path(Flags::NONE).ok()?.to_path()?;
    (path == Path::new(crate::APP)).then_some(())
}

pub fn installed_app() -> bool {
    SecCode::for_self(Flags::NONE)
        .ok()
        .and_then(|code| app(&code))
        .is_some()
}

// Audit token includes the process incarnation. Do not look up an untrusted PID.
pub fn signed_peer(fd: i32) -> Option<()> {
    let mut token = [0u8; 32];
    let mut len = token.len() as libc::socklen_t;
    // SAFETY: LOCAL_PEERTOKEN writes at most len bytes to our local buffer.
    let rc = unsafe {
        libc::getsockopt(
            fd,
            libc::SOL_LOCAL,
            libc::LOCAL_PEERTOKEN,
            token.as_mut_ptr().cast(),
            &mut len,
        )
    };
    if rc != 0 || len as usize != token.len() {
        return None;
    }
    let data = CFData::from_buffer(&token);
    let mut attrs = GuestAttributes::new();
    attrs.set_audit_token(data.as_concrete_TypeRef());
    let code = SecCode::copy_guest_with_attribues(None, &attrs, Flags::NONE).ok()?;
    app(&code)
}

pub fn engine(path: &Path) -> Option<()> {
    if path != Path::new(crate::ENGINE) {
        return None;
    }
    component(path, "com.titora.code.tunnel.mihomo")
}

pub fn service() -> Option<()> {
    component(Path::new(crate::SERVICE), "com.titora.code.tunnel")
}

fn component(path: &Path, id: &str) -> Option<()> {
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.uid() != 0 || meta.mode() & 0o022 != 0 {
        return None;
    }
    let url = CFURL::from_path(path, false)?;
    let code = SecStaticCode::from_path(&url, Flags::NONE).ok()?;
    code.check_validity(Flags::NONE, &requirement(id)?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unsigned_process_and_arbitrary_executable_are_not_trusted() {
        assert!(requirement("com.titora.code").is_some());
        assert!(!installed_app());
        assert!(engine(Path::new("/bin/sh")).is_none());
        let (s, _peer) = std::os::unix::net::UnixStream::pair().unwrap();
        assert!(signed_peer(std::os::fd::AsRawFd::as_raw_fd(&s)).is_none());
    }
}
