use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::{Cursor, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::State;

#[derive(Default)]
pub struct Directories(Mutex<HashMap<String, std::iter::Peekable<fs::ReadDir>>>);

impl Directories {
    pub fn clear(&self) {
        self.0.lock().unwrap().clear();
    }
}

// Windows projects are frequently on a second drive. Grant only canonical
// roots chosen in the native picker, never paths supplied by the renderer.
#[cfg(windows)]
static PICKED: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

#[cfg(windows)]
fn remember_picked(path: &Path) -> std::io::Result<()> {
    let root = path.canonicalize()?;
    if !root.is_dir() {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    let mut entries = PICKED.lock().unwrap();
    entries.retain(|p| p != &root);
    entries.push(root);
    if entries.len() > 64 {
        entries.remove(0);
    }
    Ok(())
}

fn workspace(path: &Path) -> Result<PathBuf, String> {
    let home = std::env::home_dir()
        .and_then(|p| p.canonicalize().ok())
        .ok_or("Home directory unavailable")?;
    let real = path.canonicalize().map_err(|e| e.to_string())?;
    let allowed = real.starts_with(home);
    #[cfg(windows)]
    let allowed = allowed || PICKED.lock().unwrap().iter().any(|p| real.starts_with(p));
    if !path.is_absolute() || !allowed {
        #[cfg(windows)]
        return Err("Choose this project using Open folder to preview files".into());
        #[cfg(not(windows))]
        return Err("Preview is restricted to your home directory".into());
    }
    // Keep canonical containment checks above. PowerShell, Explorer and
    // editor links need regular drive paths for normal Windows files.
    #[cfg(windows)]
    let real = dunce::simplified(&real).to_path_buf();
    Ok(real)
}

#[tauri::command]
pub async fn select_directory() -> Option<PathBuf> {
    let selected = rfd::AsyncFileDialog::new().pick_folder().await?;
    let path = selected.path().to_owned();
    #[cfg(windows)]
    let path = tauri::async_runtime::spawn_blocking(move || {
        remember_picked(&path).ok()?;
        Some(path)
    })
    .await
    .ok()??;
    Some(path)
}

#[tauri::command]
pub fn is_directory(path: PathBuf) -> bool {
    path.is_absolute() && path.is_dir()
}

#[tauri::command]
pub async fn open_external(url: String) -> Result<(), String> {
    let parsed = url::Url::parse(&url).map_err(|e| e.to_string())?;
    match parsed.scheme() {
        "http" | "https" if parsed.host().is_some() => (),
        "vscode" | "cursor" | "zed" if parsed.host_str() == Some("file") => (),
        _ => return Err("Unsupported URL".into()),
    }
    open::that(parsed.as_str()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn open_path(path: PathBuf, reveal: Option<bool>) -> Result<(), String> {
    let real = workspace(&path)?;
    #[cfg(target_os = "macos")]
    if reveal.unwrap_or(false) {
        let status = std::process::Command::new("/usr/bin/open")
            .arg("-R")
            .arg(&real)
            .status()
            .map_err(|e| e.to_string())?;
        return status
            .success()
            .then_some(())
            .ok_or_else(|| "Cannot reveal item".into());
    }
    // Only launch a folder in the system file manager. Never execute a project file.
    let dir = if !real.is_dir() || reveal.unwrap_or(false) {
        real.parent().ok_or("No parent")?
    } else {
        &real
    };
    open::that(dir).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn git_branch(cwd: PathBuf) -> Option<String> {
    let root = workspace(&cwd).ok()?;
    let mut git = tokio::process::Command::new("git");
    #[cfg(windows)]
    git.creation_flags(0x08000000);
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        git.kill_on_drop(true)
            .args(["symbolic-ref", "--short", "HEAD"])
            .current_dir(root)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    result
        .status
        .success()
        .then(|| String::from_utf8_lossy(&result.stdout).trim().to_owned())
}

#[tauri::command]
pub fn close_directory(state: State<Directories>, id: String) {
    state.0.lock().unwrap().remove(&id);
}

#[tauri::command]
pub async fn directory_page(
    state: State<'_, Directories>,
    id: String,
    path: Option<PathBuf>,
) -> Result<Value, String> {
    page(&state, id, path)
}

fn page(state: &Directories, id: String, path: Option<PathBuf>) -> Result<Value, String> {
    let mut dirs = state.0.lock().unwrap();
    if id.len() > 64 || (path.is_some() && dirs.len() >= 64) {
        return Err("Too many folders".into());
    }
    let previous = dirs.remove(&id);
    let mut dir = match path {
        Some(path) => fs::read_dir(workspace(&path)?)
            .map_err(|e| e.to_string())?
            .peekable(),
        None => previous.ok_or("Folder closed")?,
    };
    let mut entries = Vec::new();
    for _ in 0..4096 {
        let Some(entry) = dir.next() else {
            break;
        };
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with('.') {
            let folder = entry.file_type().is_ok_and(|ty| ty.is_dir());
            entries.push(json!({"name": name, "path": entry.path(), "isDirectory": folder}));
        }
        if entries.len() >= 500 {
            break;
        }
    }
    let more = dir.peek().is_some();
    if more {
        dirs.insert(id, dir);
    }
    entries.sort_by_cached_key(|e| {
        (
            !e["isDirectory"].as_bool().unwrap_or_default(),
            e["name"].as_str().unwrap_or_default().to_lowercase(),
        )
    });
    Ok(json!({"entries":entries,"more":more}))
}

#[tauri::command]
pub async fn read_preview(path: PathBuf, offset: u64) -> Result<Value, String> {
    text_page(&path, offset)
}

fn regular_file(path: &Path) -> Result<(fs::File, u64), String> {
    let path = workspace(path)?;
    if !path.is_file() {
        return Err("Not a regular file".into());
    }
    let mut options = fs::File::options();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    let file = options.read(true).open(path).map_err(|e| e.to_string())?;
    let info = file.metadata().map_err(|e| e.to_string())?;
    if !info.is_file() {
        return Err("Not a regular file".into());
    }
    Ok((file, info.len()))
}

fn text_page(path: &Path, offset: u64) -> Result<Value, String> {
    let (mut file, len) = regular_file(path)?;
    if offset > len {
        return Err("Invalid offset".into());
    }
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| e.to_string())?;
    let mut bytes = vec![];
    file.take(65536)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.contains(&0) {
        return Ok(json!({"kind":"binary"}));
    }
    let text = match std::str::from_utf8(&bytes) {
        Ok(text) => text,
        Err(e)
            if e.error_len().is_none()
                && e.valid_up_to() > 0
                && offset + (bytes.len() as u64) < len =>
        {
            std::str::from_utf8(&bytes[..e.valid_up_to()]).unwrap()
        }
        Err(_) => return Ok(json!({"kind":"binary"})),
    };
    let end = offset + text.len() as u64;
    Ok(json!({"kind":"text","text":text,"next":(end<len).then_some(end)}))
}

const MAX_IMAGE: usize = 10 * 1024 * 1024;

fn image_format(bytes: &[u8]) -> Result<image::ImageFormat, String> {
    if bytes.len() > MAX_IMAGE {
        return Err("tooLarge".into());
    }
    let reader = image::ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| "binary")?;
    let format = reader.format().ok_or("binary")?;
    let (w, h) = reader.into_dimensions().map_err(|_| "binary")?;
    if w == 0 || h == 0 || w.max(h) > 16384 || u64::from(w) * u64::from(h) > 16_777_216 {
        return Err("tooLarge".into());
    }
    Ok(format)
}

#[tauri::command]
pub async fn read_image(path: PathBuf) -> Result<tauri::ipc::Response, String> {
    let (file, len) = regular_file(&path)?;
    if len > MAX_IMAGE as u64 {
        return Err("tooLarge".into());
    }
    let mut bytes = Vec::with_capacity(len as usize);
    file.take(MAX_IMAGE as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if image_format(&bytes)? != image::ImageFormat::from_path(path).map_err(|_| "binary")? {
        return Err("binary".into());
    }
    Ok(tauri::ipc::Response::new(bytes))
}

// Keep each file private and alive for CLI readers until the application exits.
#[derive(Default)]
pub struct PastedImages(Mutex<Vec<(tempfile::TempPath, usize)>>);

impl PastedImages {
    fn save(&self, bytes: &[u8]) -> Result<PathBuf, String> {
        if image_format(bytes)? != image::ImageFormat::Png {
            return Err("Only PNG screenshots are supported".into());
        }
        let mut images = self.0.lock().unwrap();
        if images.len() >= 256
            || images.iter().map(|(_, size)| size).sum::<usize>() + bytes.len() > 128 * 1024 * 1024
        {
            return Err("Screenshot cache full".into());
        }
        let mut file = tempfile::Builder::new()
            .prefix("titora-")
            .suffix(".png")
            .tempfile()
            .map_err(|e| e.to_string())?;
        file.write_all(bytes).map_err(|e| e.to_string())?;
        let path = file.path().to_owned();
        images.push((file.into_temp_path(), bytes.len()));
        Ok(path)
    }

    pub fn clear(&self) {
        self.0.lock().unwrap().clear();
    }
}

#[tauri::command]
pub async fn save_image(
    request: tauri::ipc::Request<'_>,
    state: State<'_, PastedImages>,
) -> Result<PathBuf, String> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => state.save(bytes),
        _ => Err("Expected PNG data".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn windows_picker_returns_normal_drive_paths_for_nested_previews() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("工程 with spaces");
        fs::create_dir(&dir).unwrap();
        let file = dir.join("说明.txt");
        fs::write(&file, "hello").unwrap();
        remember_picked(&dir).unwrap();
        let result = page(&Directories::default(), "a".into(), Some(dir)).unwrap();
        let picked = PathBuf::from(result["entries"][0]["path"].as_str().unwrap());
        assert_eq!(picked, dunce::simplified(&file.canonicalize().unwrap()));
        assert_eq!(workspace(&picked).unwrap(), picked);
    }

    #[test]
    fn image_files_are_private_bounded_and_removed_at_exit() {
        let cache = PastedImages::default();
        let png = include_bytes!("../../resources/icon-128.png");
        assert!(cache.save(b"not png").is_err());
        assert_eq!(cache.save(&vec![0; MAX_IMAGE + 1]).unwrap_err(), "tooLarge");
        let path = cache.save(png).unwrap();
        assert_eq!(fs::read(&path).unwrap(), png);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o077, 0);
        }
        cache.clear();
        assert!(!path.exists());
    }

    #[test]
    fn pages_join_at_utf8_boundaries_and_reject_invalid_offsets() {
        let mut file = tempfile::NamedTempFile::new_in(std::env::home_dir().unwrap()).unwrap();
        let text = "x".repeat(65535) + "🌱中文";
        file.write_all(text.as_bytes()).unwrap();
        let first = text_page(file.path(), 0).unwrap();
        let next = first["next"].as_u64().unwrap();
        assert_eq!(next, 65535);
        let second = text_page(file.path(), next).unwrap();
        assert_eq!(second["text"], "🌱中文");
        assert!(second["next"].is_null());
        assert!(text_page(file.path(), u64::MAX).is_err());
        assert!(workspace(Path::new("/")).is_err());
    }

    #[test]
    fn directory_cursor_closes_at_exact_page_boundary() {
        let dir = tempfile::tempdir_in(std::env::home_dir().unwrap()).unwrap();
        let state = Directories::default();
        for i in 0..1000 {
            fs::File::create(dir.path().join(i.to_string())).unwrap();
        }
        let first = page(&state, "a".into(), Some(dir.path().into())).unwrap();
        assert_eq!(first["entries"].as_array().unwrap().len(), 500);
        assert_eq!(first["more"], true);
        let second = page(&state, "a".into(), None).unwrap();
        assert_eq!(second["entries"].as_array().unwrap().len(), 500);
        assert_eq!(second["more"], false);
        assert!(page(&state, "a".into(), None).is_err());
    }
}
