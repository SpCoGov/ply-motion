//! The frontend selects a catalog id. URLs, file names and hashes are compiled
//! into the desktop application. Local engines and PATH are never managed here.
use crate::i18n::{message, tr};
use crate::{project::write_atomic, video};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

#[cfg(all(windows, target_arch = "x86_64"))]
const LITE: &[u8] = include_bytes!("../resources/ffmpeg/ffmpeg-lite.exe");
const SUPPORTED: bool = cfg!(all(windows, target_arch = "x86_64"));
const PREFIX: &str = "component:";

#[derive(Deserialize, Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Stockfish,
    Ffmpeg,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Package {
    id: String,
    kind: Kind,
    version: String,
    size: u64,
    archive_sha256: String,
    exe_size: u64,
    exe_sha256: String,
    entry: String,
    url: String,
    source: String,
}

static PACKAGES: LazyLock<Vec<Package>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("components/catalog.json"))
        .expect("invalid component catalog")
});

fn package(id: &str) -> Result<&'static Package, String> {
    PACKAGES
        .iter()
        .find(|item| item.id == id)
        .ok_or_else(|| tr("component.unknownVersion").into())
}

fn io_error(e: io::Error) -> String {
    e.to_string()
}

fn real_dir(dir: &Path) -> Result<(), String> {
    if fs::symlink_metadata(dir).map_err(io_error)?.is_dir() {
        Ok(())
    } else {
        Err(tr("component.invalidDirectory").into())
    }
}

fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("components-v1");
    fs::create_dir_all(&dir).map_err(io_error)?;
    real_dir(&dir)?;
    Ok(dir)
}

fn editor(window: &tauri::WebviewWindow) -> Result<PathBuf, String> {
    if window.label() != "main" {
        return Err(tr("component.mainOnly").into());
    }
    root(window.app_handle())
}

fn valid_file(path: &Path, size: u64) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() == size)
}

fn verify_file(path: &Path, size: u64, hash: &str) -> Result<(), String> {
    if valid_file(path, size) {
        let mut file = File::open(path).map_err(io_error)?;
        let mut digest = Sha256::new();
        io::copy(&mut file, &mut digest).map_err(io_error)?;
        if format!("{:x}", digest.finalize()) == hash {
            return Ok(());
        }
    }
    Err(tr("component.verificationFailed").into())
}

// The portable EXE carries the same offline exporter as the installer. Extract
// on demand under a versioned name, so upgrading never overwrites a running binary.
#[cfg(all(windows, target_arch = "x86_64"))]
pub(crate) fn materialize(root: &Path) -> Result<PathBuf, String> {
    let hash = format!("{:x}", Sha256::digest(LITE));
    let path = root.join(format!("ffmpeg-lite-9.1-{}.exe", &hash[..16]));
    if verify_file(&path, LITE.len() as u64, &hash).is_err() {
        write_atomic(&path, &[LITE])?;
        verify_file(&path, LITE.len() as u64, &hash)?;
    }
    Ok(path)
}

pub fn bundled_ffmpeg(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    #[cfg(all(windows, target_arch = "x86_64"))]
    {
        materialize(&root(app)?)
    }
    #[cfg(not(all(windows, target_arch = "x86_64")))]
    {
        let _ = app;
        Ok("ffmpeg".into())
    }
}

impl Package {
    fn filename(&self) -> &'static str {
        match self.kind {
            Kind::Stockfish => "stockfish.exe",
            Kind::Ffmpeg => "ffmpeg.exe",
        }
    }

    fn checked_path(&self, root: &Path) -> Result<PathBuf, String> {
        let dir = root.join(&self.id);
        real_dir(&dir).map_err(|_| tr("component.notInstalled"))?;
        let path = dir.join(self.filename());
        verify_file(&path, self.exe_size, &self.exe_sha256)?;
        Ok(path)
    }
}

pub fn resolve(app: &tauri::AppHandle, path: &str, kind: Kind) -> Result<Option<PathBuf>, String> {
    let Some(id) = path.strip_prefix(PREFIX) else {
        return Ok(None);
    };
    let item = package(id)?;
    if !SUPPORTED || item.kind != kind {
        return Err(tr("component.incompatible").into());
    }
    item.checked_path(&root(app)?).map(Some)
}

#[derive(Serialize)]
pub struct Entry {
    #[serde(flatten)]
    item: &'static Package,
    installed: bool,
    broken: bool,
}

#[derive(Serialize)]
pub struct Catalog {
    supported: bool,
    directory: String,
    entries: Vec<Entry>,
}

#[tauri::command]
pub fn component_catalog(window: tauri::WebviewWindow) -> Result<Catalog, String> {
    let dir = editor(&window)?;
    let entries = PACKAGES
        .iter()
        .map(|item| {
            let folder = dir.join(&item.id);
            let installed = real_dir(&folder).is_ok()
                && valid_file(&folder.join(item.filename()), item.exe_size);
            Entry {
                item,
                installed,
                broken: !installed && folder.exists(),
            }
        })
        .collect();
    Ok(Catalog {
        supported: SUPPORTED,
        directory: dir.to_string_lossy().into_owned(),
        entries,
    })
}

#[derive(Default)]
struct Download {
    bytes: AtomicU64,
    cancelled: AtomicBool,
}

impl Download {
    fn check(&self) -> Result<(), String> {
        if self.cancelled.load(Ordering::Relaxed) {
            Err(tr("component.cancelled").into())
        } else {
            Ok(())
        }
    }
}

static ACTIVE: Mutex<Option<Arc<Download>>> = Mutex::new(None);

#[tauri::command]
pub fn component_progress(window: tauri::WebviewWindow, cancel: bool) -> Result<u64, String> {
    if window.label() != "main" {
        return Err(tr("component.mainOnly").into());
    }
    let task = ACTIVE.lock().map_err(|_| tr("component.invalidState"))?;
    if let Some(job) = task.as_ref() {
        if cancel {
            job.cancelled.store(true, Ordering::Relaxed);
        }
        Ok(job.bytes.load(Ordering::Relaxed))
    } else {
        Ok(0)
    }
}

fn lock(root: &Path) -> Result<File, String> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(root.join(".install.lock"))
        .map_err(io_error)?;
    file.try_lock().map_err(|_| tr("component.busy"))?;
    Ok(file)
}

fn copy_exact(
    mut input: impl Read,
    path: &Path,
    size: u64,
    hash: &str,
    job: &Download,
    progress: bool,
) -> Result<(), String> {
    let mut output = File::create_new(path).map_err(io_error)?;
    let mut digest = Sha256::new();
    let mut total = 0;
    let mut buf = [0u8; 64 * 1024];
    loop {
        job.check()?;
        let n = input.read(&mut buf).map_err(io_error)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > size {
            return Err(tr("component.tooLarge").into());
        }
        digest.update(&buf[..n]);
        output.write_all(&buf[..n]).map_err(io_error)?;
        if progress {
            job.bytes.store(total, Ordering::Relaxed);
        }
    }
    if total != size || format!("{:x}", digest.finalize()) != hash {
        return Err(tr("component.checksum").into());
    }
    output.sync_all().map_err(io_error)
}

// A staging directory only ever owns these four files. Never unpack an
// arbitrary archive path or recursively delete user-provided directories.
fn remove_files(dir: &Path, item: &Package) -> Result<(), String> {
    if !dir.try_exists().map_err(io_error)? {
        return Ok(());
    }
    real_dir(dir)?;
    let files = [item.filename(), "COPYING.txt", "README.txt", "AUTHORS"];
    for entry in fs::read_dir(dir).map_err(io_error)? {
        let entry = entry.map_err(io_error)?;
        if !entry.file_type().map_err(io_error)?.is_file()
            || !files.iter().any(|name| entry.file_name() == *name)
        {
            return Err(tr("component.extraFiles").into());
        }
    }
    for name in files {
        let path = dir.join(name);
        if path.try_exists().map_err(io_error)? {
            fs::remove_file(path).map_err(io_error)?;
        }
    }
    fs::remove_dir(dir).map_err(io_error)
}

fn unpack(archive: &Path, stage: &Path, item: &Package, job: &Download) -> Result<(), String> {
    let mut archive = zip::ZipArchive::new(File::open(archive).map_err(io_error)?)
        .map_err(|e| message("component.invalidArchive", &[("error", &e)]))?;
    let exe = archive
        .by_name(&item.entry)
        .map_err(|_| tr("component.noExecutable"))?;
    let target = stage.join(item.filename());
    copy_exact(exe, &target, item.exe_size, &item.exe_sha256, job, false)?;
    let folder = item.entry.split('/').next().unwrap();
    let notices: &[(&str, &str)] = match item.kind {
        Kind::Stockfish => &[
            ("Copying.txt", "COPYING.txt"),
            ("README.md", "README.txt"),
            ("AUTHORS", "AUTHORS"),
        ],
        Kind::Ffmpeg => &[("LICENSE", "COPYING.txt"), ("README.txt", "README.txt")],
    };
    for (entry, name) in notices {
        let mut file = archive
            .by_name(&format!("{folder}/{entry}"))
            .map_err(|_| tr("component.noLicense"))?;
        if file.size() == 0 || file.size() > 2_000_000 {
            return Err(tr("component.badManifest").into());
        }
        let mut dest = File::create_new(stage.join(name)).map_err(io_error)?;
        io::copy(&mut file, &mut dest).map_err(io_error)?;
    }
    job.check()?;
    match item.kind {
        Kind::Ffmpeg => video::require_encoders(&target, true),
        Kind::Stockfish => crate::engine::probe_stockfish(&target, &item.version),
    }
}

fn install(root: &Path, item: &Package, input: impl Read, job: &Download) -> Result<(), String> {
    let target = root.join(&item.id);
    if target.exists() {
        return Err(tr("component.exists").into());
    }
    let stage = root.join(format!(".{}.tmp", item.id));
    let file = root.join(format!(".{}.zip", item.id));
    remove_files(&stage, item)?;
    if file.try_exists().map_err(io_error)? {
        fs::remove_file(&file).map_err(io_error)?;
    }
    fs::create_dir(&stage).map_err(io_error)?;
    let result = (|| {
        copy_exact(input, &file, item.size, &item.archive_sha256, job, true)?;
        unpack(&file, &stage, item, job)?;
        job.check()?;
        fs::rename(&stage, &target).map_err(io_error)
    })();
    let _ = fs::remove_file(&file);
    if result.is_err() {
        let _ = remove_files(&stage, item);
    }
    result
}

fn fetch(item: &Package) -> Result<reqwest::blocking::Response, String> {
    let request = || {
        reqwest::blocking::Client::builder()
            .https_only(true)
            .connect_timeout(Duration::from_secs(12))
            .timeout(Duration::from_secs(60))
            .user_agent(concat!("PlyMotion/", env!("CARGO_PKG_VERSION")))
            .build()?
            .get(&item.url)
            .send()?
            .error_for_status()
    };
    let response = request().map_err(|e: reqwest::Error| {
        message("component.downloadFailed", &[("error", &e.without_url())])
    })?;
    if response
        .content_length()
        .is_some_and(|len| len != item.size)
    {
        return Err(tr("component.sizeMismatch").into());
    }
    Ok(response)
}

#[tauri::command]
pub async fn install_component(window: tauri::WebviewWindow, id: String) -> Result<(), String> {
    let dir = editor(&window)?;
    let item = package(&id)?;
    if !SUPPORTED {
        return Err(tr("component.windowsOnly").into());
    }
    let job = Arc::new(Download::default());
    {
        let mut running = ACTIVE.lock().map_err(|_| tr("component.invalidState"))?;
        if running.is_some() {
            return Err(tr("component.downloading").into());
        }
        *running = Some(job.clone());
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock(&dir)?;
        let response = fetch(item)?;
        install(&dir, item, response, &job)
    })
    .await;
    *ACTIVE.lock().map_err(|_| tr("component.invalidState"))? = None;
    result.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn uninstall_component(window: tauri::WebviewWindow, id: String) -> Result<(), String> {
    let dir = editor(&window)?;
    let item = package(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock(&dir)?;
        remove_files(&dir.join(&item.id), item)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn export_stockfish_source(window: tauri::WebviewWindow) -> Result<bool, String> {
    export_source(
        window,
        tr("component.stockfishSource"),
        "stockfish-18.0.8-lite-single-source.tar.gz",
        include_bytes!("../licenses/stockfish/stockfish-18.0.8-lite-single-source.tar.gz"),
    )
    .await
}

#[tauri::command]
pub async fn export_ffmpeg_source(window: tauri::WebviewWindow) -> Result<bool, String> {
    export_source(
        window,
        tr("component.ffmpegSource"),
        "ffmpeg-9.1-lite-source.tar.gz",
        include_bytes!("../licenses/ffmpeg/ffmpeg-9.1-lite-source.tar.gz"),
    )
    .await
}

async fn export_source(
    window: tauri::WebviewWindow,
    title: &'static str,
    filename: &'static str,
    data: &'static [u8],
) -> Result<bool, String> {
    if window.label() != "main" {
        return Err(tr("component.exportMainOnly").into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = window
            .dialog()
            .file()
            .set_title(title)
            .set_file_name(filename)
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = file.into_path().map_err(|e| e.to_string())?;
        if !path.to_string_lossy().to_lowercase().ends_with(".tar.gz") {
            return Err(tr("component.sourceExtension").into());
        }
        write_atomic(&path, &[data])?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_accepts_only_pinned_ids_and_validated_archives() {
        let mut seen = std::collections::HashSet::new();
        for item in PACKAGES.iter() {
            assert!(seen.insert(&item.id));
            assert!(
                item.id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
            );
            assert!(item.url.starts_with("https://github.com/"));
            assert_eq!(item.archive_sha256.len(), 64);
            assert_eq!(item.exe_sha256.len(), 64);
            assert!(item.exe_size > 0 && item.size > 0);
        }
        for id in [
            "",
            "..",
            "../sf-19",
            "builtin",
            "system",
            "https://example.com",
        ] {
            assert!(package(id).is_err());
        }
    }

    fn dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("ply-components-{}-{name}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        dir
    }

    #[test]
    fn cancellation_failure_and_uninstall_never_delete_another_file() {
        let dir = dir("cleanup");
        let item = package("sf-19").unwrap();
        let job = Download::default();
        assert!(
            install(&dir, item, &b"invalid"[..], &job)
                .unwrap_err()
                .contains(tr("component.checksum"))
        );
        job.cancelled.store(true, Ordering::Relaxed);
        assert!(
            install(&dir, item, io::empty(), &job)
                .unwrap_err()
                .contains(tr("component.cancelled"))
        );
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        let dest = dir.join(&item.id);
        fs::create_dir(&dest).unwrap();
        fs::write(dest.join("user.txt"), "keep").unwrap();
        fs::write(dest.join(item.filename()), "bad").unwrap();
        assert!(item.checked_path(&dir).is_err());
        assert!(remove_files(&dest, item).is_err());
        assert!(dest.join(item.filename()).is_file());
        assert_eq!(fs::read_to_string(dest.join("user.txt")).unwrap(), "keep");
        fs::remove_file(dest.join("user.txt")).unwrap();
        remove_files(&dest, item).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    #[ignore = "requires the four publisher ZIPs in artifacts/components-build"]
    fn test_official_zips_and_rollback() {
        let dir = dir("upgrades");
        for (id, name) in [
            ("sf-18", "sf_18"),
            ("sf-19", "sf_19"),
            ("ffmpeg-9.0.2", "9.0.2"),
            ("ffmpeg-9.1", "9.1"),
        ] {
            let item = package(id).unwrap();
            let file = File::open(format!("artifacts/components-build/{name}.zip")).unwrap();
            let job = Download::default();
            install(&dir, item, file, &job).unwrap();
            assert_eq!(job.bytes.load(Ordering::Relaxed), item.size);
            assert!(dir.join(id).join("COPYING.txt").is_file());
            assert!(dir.join(id).join("README.txt").is_file());
            assert!(install(&dir, item, io::empty(), &job).is_err());
        }
        for item in PACKAGES.iter() {
            assert!(item.checked_path(&dir).unwrap().is_file());
            remove_files(&dir.join(&item.id), item).unwrap();
            assert!(item.checked_path(&dir).is_err());
        }
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    #[ignore = "requires GitHub network access, downloads Stockfish for Windows"]
    fn test_network_download() {
        let dir = dir("network");
        let item = package("sf-19").unwrap();
        let data = fetch(item).unwrap();
        install(&dir, item, data, &Download::default()).unwrap();
        item.checked_path(&dir).unwrap();
        remove_files(&dir.join(&item.id), item).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
