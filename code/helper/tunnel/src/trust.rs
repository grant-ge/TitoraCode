use core_foundation::url::CFURL;
use security_framework::os::macos::code_signing::{Flags, SecCode, SecRequirement, SecStaticCode};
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

pub fn engine(path: &Path) -> Option<()> {
    let meta = path.symlink_metadata().ok()?;
    if meta.uid() != 0 || meta.mode() & 0o077 != 0 {
        return None;
    }
    component(path, "com.titora.code.mihomo")
}

pub fn service() -> Option<()> {
    component(Path::new(crate::SERVICE), "com.titora.code.network")
}

fn component(path: &Path, id: &str) -> Option<()> {
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || path.canonicalize().ok()? != path {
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
    }
}
