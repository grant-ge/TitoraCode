use super::library::Library;
use ring::{
    aead::{self, Aad, LessSafeKey, Nonce, UnboundKey},
    rand::{SecureRandom, SystemRandom},
};
use std::{fs, io::Write, path::PathBuf, sync::Mutex};

const HEADER: &[u8] = b"TITORA-NET-2";
const MAX_FILE: u64 = 32 * 1024 * 1024;

pub struct Vault {
    path: PathBuf,
    service: &'static str,
    key: Mutex<Option<LessSafeKey>>,
}

fn random<const N: usize>() -> Result<[u8; N], String> {
    let mut bytes = [0; N];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "storage_error")?;
    Ok(bytes)
}

#[cfg(target_os = "macos")]
fn keychain(service: &str, create: bool) -> Result<Vec<u8>, String> {
    use security_framework::passwords::{get_generic_password, set_generic_password};
    let account = "profiles-v2";
    match get_generic_password(service, account) {
        Ok(key) => Ok(key),
        Err(e) if e.code() == -25300 && create => {
            let key = random::<32>()?;
            set_generic_password(service, account, &key).map_err(|_| "keychain_unavailable")?;
            Ok(key.to_vec())
        }
        _ => Err("keychain_unavailable".into()),
    }
}
#[cfg(target_os = "linux")]
fn keychain(service: &str, create: bool) -> Result<Vec<u8>, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::io::Read;
    use std::process::{Command, Stdio};

    // Called on the blocking pool. Bound any interactive keyring prompt and
    // keep the key out of argv, the environment and diagnostic output.
    const ERROR: &str = "keychain_unavailable";
    let run = |input: Option<&[u8]>| -> std::io::Result<(Option<i32>, Vec<u8>)> {
        let mut cmd = Command::new("/usr/bin/timeout");
        cmd.args(["-k", "1s", "20s", "/usr/bin/secret-tool"]);
        if input.is_some() {
            cmd.args(["store", "--label=TitoraCode network profiles"]);
        } else {
            cmd.arg("lookup");
        }
        let mut child = cmd
            .args(["application", service, "account", "profiles-v2"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let mut output = Vec::new();
        let io = (|| -> std::io::Result<()> {
            let mut stdin = child.stdin.take().unwrap();
            if let Some(key) = input {
                stdin.write_all(STANDARD.encode(key).as_bytes())?;
            }
            drop(stdin);
            child
                .stdout
                .take()
                .unwrap()
                .take(64)
                .read_to_end(&mut output)?;
            Ok(())
        })();
        let status = child.wait()?;
        io?;
        Ok((status.code(), output))
    };
    let (status, value) = run(None).map_err(|_| ERROR)?;
    if status == Some(0) {
        let encoded = value.strip_suffix(b"\n").unwrap_or(&value);
        return STANDARD.decode(encoded).map_err(|_| ERROR.to_owned());
    }
    // Never replace a key for an existing encrypted profile.
    if !create || status != Some(1) || !value.is_empty() {
        return Err(ERROR.into());
    }
    let key = random::<32>()?;
    if run(Some(&key)).map_err(|_| ERROR)?.0 != Some(0) {
        return Err(ERROR.into());
    }
    Ok(key.to_vec())
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn keychain(_: &str, _: bool) -> Result<Vec<u8>, String> {
    Err("keychain_unavailable".into())
}

impl Vault {
    #[cfg(all(test, any(windows, target_os = "linux")))]
    pub(super) fn test_keyring(path: PathBuf, service: &'static str) -> Self {
        Self {
            service,
            ..Self::new(path, false)
        }
    }

    pub fn new(path: PathBuf, isolated: bool) -> Self {
        let key = if isolated {
            Some(LessSafeKey::new(
                UnboundKey::new(&aead::AES_256_GCM, &random::<32>().unwrap()).unwrap(),
            ))
        } else {
            None
        };
        let service = if path.ancestors().any(|p| p.ends_with("com.titora.code")) {
            "com.titora.code.network"
        } else {
            "com.titora.code.preview.network"
        };
        Self {
            path,
            service,
            key: Mutex::new(key),
        }
    }

    pub fn exists(&self) -> bool {
        self.path.is_file()
    }

    fn with_key<T>(
        &self,
        create: bool,
        f: impl FnOnce(&LessSafeKey) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut slot = self.key.lock().unwrap();
        if slot.is_none() {
            let key = keychain(self.service, create)?;
            *slot = Some(LessSafeKey::new(
                UnboundKey::new(&aead::AES_256_GCM, &key).map_err(|_| "keychain_unavailable")?,
            ));
        }
        f(slot.as_ref().unwrap())
    }

    pub fn load(&self) -> Result<Option<Library>, String> {
        let meta = match self.path.symlink_metadata() {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("storage_error".into()),
        };
        if !meta.is_file() || meta.len() > MAX_FILE {
            return Err("invalid_snapshot".into());
        }
        let bytes = fs::read(&self.path).map_err(|_| "storage_error")?;
        let body = bytes
            .strip_prefix(HEADER)
            .filter(|b| b.len() >= 28)
            .ok_or("invalid_snapshot")?;
        let (nonce, data) = body.split_at(12);
        let mut data = data.to_owned();
        self.with_key(false, |key| {
            let plain = key
                .open_in_place(
                    Nonce::try_assume_unique_for_key(nonce).map_err(|_| "invalid_snapshot")?,
                    Aad::from(HEADER),
                    &mut data,
                )
                .map_err(|_| "invalid_snapshot")?;
            let saved: Library = serde_json::from_slice(plain).map_err(|_| "invalid_snapshot")?;
            saved.validate()?;
            Ok(Some(saved))
        })
    }

    pub fn save(&self, saved: &Library) -> Result<(), String> {
        saved.validate()?;
        if saved.current().is_none() {
            return fs::remove_file(&self.path).map_err(|_| "storage_error".into());
        }
        let dir = self.path.parent().ok_or("storage_error")?;
        crate::private_dir(dir).map_err(|_| "storage_error")?;
        // Two Linux windows must not race to initialize the same keyring item.
        #[cfg(target_os = "linux")]
        let _lock = {
            let lock = fs::File::open(dir).map_err(|_| "storage_error")?;
            lock.try_lock().map_err(|_| "network_busy")?;
            lock
        };
        let mut data = serde_json::to_vec(saved).map_err(|_| "storage_error")?;
        if data.len() as u64 + 64 > MAX_FILE {
            return Err("library_full".into());
        }
        let nonce = random::<12>()?;
        self.with_key(!self.exists(), |key| {
            key.seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(HEADER),
                &mut data,
            )
            .map_err(|_| "storage_error".to_string())
        })?;
        let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|_| "storage_error")?;
        file.write_all(HEADER)
            .and_then(|_| file.write_all(&nonce))
            .and_then(|_| file.write_all(&data))
            .and_then(|_| file.as_file().sync_all())
            .map_err(|_| "storage_error")?;
        file.persist(&self.path).map_err(|_| "storage_error")?;
        Ok(())
    }
}

#[cfg(windows)]
fn keychain(service: &str, create: bool) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::{
        Foundation::{GetLastError, ERROR_NOT_FOUND},
        Security::Credentials::*,
    };
    const ERR: &str = "keychain_unavailable";
    let mut name: Vec<_> = format!("{service}.profiles-v2\0").encode_utf16().collect();
    let mut found = std::ptr::null_mut();
    // SAFETY: the name is terminated, and Credential Manager owns the returned
    // buffer until CredFree. Copy only the fixed-size binary profile key.
    unsafe {
        if CredReadW(name.as_ptr(), CRED_TYPE_GENERIC, 0, &mut found) != 0 {
            let result = if (*found).CredentialBlobSize == 32 && !(*found).CredentialBlob.is_null()
            {
                Ok(std::slice::from_raw_parts((*found).CredentialBlob, 32).to_vec())
            } else {
                Err(ERR.to_owned())
            };
            CredFree(found.cast());
            return result;
        }
        if !create || GetLastError() != ERROR_NOT_FOUND {
            return Err(ERR.into());
        }
    }
    let mut key = random::<32>()?;
    let credential = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: name.as_mut_ptr(),
        CredentialBlobSize: 32,
        CredentialBlob: key.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        ..Default::default()
    };
    // SAFETY: the backing name and credential blob live through CredWriteW.
    if unsafe { CredWriteW(&credential, 0) } == 0 {
        return Err(ERR.into());
    }
    Ok(key.to_vec())
}
