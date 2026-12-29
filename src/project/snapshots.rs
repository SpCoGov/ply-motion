//! Each snapshot contains its own media. A short first line lets the recovery
//! dialog list large projects without reading or decoding their assets.
use super::{MAX_BYTES, PROJECT_IO, read_project_with, validate_content, write_atomic};
use crate::i18n::{message, tr};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

const KEEP: usize = 10;
const HEADER_LIMIT: u64 = 64 * 1024;
const EXT: &str = "pmsnap";

// The OS releases the handle even when an editor is killed. A second instance
// must never offer to discard the first instance's work in progress.
static ACTIVE: Mutex<Option<(String, File)>> = Mutex::new(None);

#[derive(Serialize, Deserialize, Debug)]
pub struct Snapshot {
    #[serde(skip_deserializing)]
    id: String,
    name: String,
    path: Option<String>,
    time: u64,
}

pub(super) fn directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let root = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("project-snapshots-v1");
    fs::create_dir_all(&root).map_err(|e| message("recovery.createFailed", &[("error", &e)]))?;
    Ok(root)
}

fn io_error(e: std::io::Error) -> String {
    e.to_string()
}

fn stamp() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
}

fn history_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    format!(
        "history-{:020}-{}-{:08}",
        stamp(),
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}

fn file_path(root: &Path, id: &str) -> Result<PathBuf, String> {
    let suffix = id
        .strip_prefix("draft-")
        .or_else(|| id.strip_prefix("history-"))
        .ok_or(tr("recovery.invalidId"))?;
    if !(1..=64).contains(&suffix.len())
        || !suffix.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-')
    {
        return Err(tr("recovery.invalidId").into());
    }
    Ok(root.join(format!("{id}.{EXT}")))
}

fn lock_draft(root: &Path, id: &str) -> Result<File, String> {
    let path = file_path(root, id)?.with_extension("lock");
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)
        .map_err(io_error)?;
    file.try_lock()
        .map_err(|_| tr("recovery.inUse").to_owned())?;
    Ok(file)
}

fn open(root: &Path, id: &str) -> Result<(Snapshot, BufReader<File>), String> {
    let path = file_path(root, id)?;
    if !fs::symlink_metadata(&path).map_err(io_error)?.is_file() {
        return Err(tr("recovery.invalidFile").into());
    }
    let mut reader = BufReader::new(File::open(path).map_err(io_error)?);
    let mut line = String::new();
    reader
        .by_ref()
        .take(HEADER_LIMIT)
        .read_line(&mut line)
        .map_err(io_error)?;
    if !line.ends_with('\n') {
        return Err(tr("recovery.badHeader").into());
    }
    let mut info: Snapshot = serde_json::from_str(&line).map_err(|e| e.to_string())?;
    if info.time > 8_640_000_000_000_000 {
        return Err(tr("recovery.invalidDate").into());
    }
    info.id = id.to_owned();
    Ok((info, reader))
}

fn list(root: &Path, include_drafts: bool) -> Result<Vec<Snapshot>, String> {
    let mut items = vec![];
    for entry in fs::read_dir(root).map_err(io_error)? {
        let path = entry.map_err(io_error)?.path();
        if path.extension().and_then(|s| s.to_str()) != Some(EXT) {
            continue;
        }
        let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if id.starts_with("draft-") && (!include_drafts || lock_draft(root, id).is_err()) {
            continue;
        }
        // One damaged entry should not prevent recovery of other projects.
        if let Ok((info, _)) = open(root, id) {
            items.push(info);
        }
    }
    items.sort_by(|a, b| b.time.cmp(&a.time).then_with(|| b.id.cmp(&a.id)));
    Ok(items)
}

fn read(root: &Path, id: &str) -> Result<String, String> {
    let (_, file) = open(root, id)?;
    let mut content = String::new();
    file.take(MAX_BYTES + 1)
        .read_to_string(&mut content)
        .map_err(io_error)?;
    validate_content(&content)?;
    Ok(content)
}

fn write(root: &Path, info: Snapshot, content: &str) -> Result<(), String> {
    let path = file_path(root, &info.id)?;
    let header = serde_json::to_vec(&info).map_err(|e| e.to_string())?;
    if header.len() as u64 >= HEADER_LIMIT {
        return Err(tr("recovery.nameTooLong").into());
    }
    write_atomic(&path, &[&header, b"\n", content.as_bytes()])
}

fn prune(root: &Path, path: &str) -> Result<(), String> {
    for old in list(root, false)?
        .iter()
        .filter(|s| s.path.as_deref() == Some(path))
        .skip(KEEP)
    {
        fs::remove_file(file_path(root, &old.id)?).map_err(io_error)?;
    }
    Ok(())
}

// Import the pre-existing file once, before the first overwrite in this installation.
pub(super) fn backup_existing(root: &Path, path: &Path, manifest: &str) -> Result<(), String> {
    let key = path.to_string_lossy();
    if !list(root, false)?
        .iter()
        .any(|s| s.path.as_deref() == Some(&key))
    {
        if File::open(path)
            .and_then(|file| same_bytes(file, manifest))
            .unwrap_or(false)
        {
            return Ok(());
        }
        let (content, _) = read_project_with(path, |_| Err(tr("recovery.missingAssets").into()))?;
        backup(root, path, &content)?;
    }
    Ok(())
}

// Compare large saved projects a block at a time without parsing an additional
// copy of the project and its embedded media on every manual save.
fn same_bytes(mut input: impl Read, content: &str) -> std::io::Result<bool> {
    let mut buf = [0u8; 16384];
    let mut remaining = content.as_bytes();
    loop {
        let n = input.read(&mut buf)?;
        if n == 0 {
            return Ok(remaining.is_empty());
        }
        let Some(rest) = remaining.strip_prefix(&buf[..n]) else {
            return Ok(false);
        };
        remaining = rest;
    }
}

pub(super) fn backup(root: &Path, path: &Path, content: &str) -> Result<(), String> {
    let key = path.to_string_lossy().into_owned();
    if let Some(last) = list(root, false)?
        .into_iter()
        .find(|s| s.path.as_ref() == Some(&key))
        && let Ok((_, file)) = open(root, &last.id)
        && same_bytes(file, content).unwrap_or(false)
    {
        return Ok(());
    }
    write(
        root,
        Snapshot {
            id: history_id(),
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            path: Some(key.clone()),
            time: (stamp() / 1_000_000) as u64,
        },
        content,
    )?;
    prune(root, &key)
}

fn save_draft(
    root: &Path,
    id: String,
    name: String,
    path: Option<String>,
    content: &str,
) -> Result<(), String> {
    if !id.starts_with("draft-") {
        return Err(tr("recovery.invalidDraft").into());
    }
    validate_content(content)?;
    let mut active = ACTIVE.lock().map_err(|_| tr("recovery.invalidState"))?;
    if active.as_ref().is_none_or(|(key, _)| key != &id) {
        let guard = lock_draft(root, &id)?;
        if file_path(root, &id)?.exists() {
            return Err(tr("recovery.duplicate").into());
        }
        *active = Some((id.clone(), guard));
    }
    write(
        root,
        Snapshot {
            id,
            name,
            path,
            time: (stamp() / 1_000_000) as u64,
        },
        content,
    )
}

fn remove(root: &Path, id: &str, archive: bool) -> Result<(), String> {
    let path = file_path(root, id)?;
    if !id.starts_with("draft-") {
        if archive {
            return Err(tr("recovery.draftsOnly").into());
        }
        return fs::remove_file(path).map_err(io_error);
    }
    let mut active = ACTIVE.lock().map_err(|_| tr("recovery.invalidState"))?;
    let guard = if active.as_ref().is_some_and(|(key, _)| key == id) {
        active.take().unwrap().1
    } else {
        lock_draft(root, id)?
    };
    if archive {
        let (info, _) = open(root, id)?;
        fs::rename(&path, file_path(root, &history_id())?).map_err(io_error)?;
        if let Some(key) = info.path {
            prune(root, &key)?;
        }
    } else if path.try_exists().map_err(io_error)? {
        fs::remove_file(&path).map_err(io_error)?;
    }
    drop(guard);
    let _ = fs::remove_file(path.with_extension("lock"));
    Ok(())
}

async fn with_store<T: Send + 'static>(
    window: tauri::WebviewWindow,
    operation: impl FnOnce(&Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    if window.label() != "main" {
        return Err(tr("app.mainOnly").into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = PROJECT_IO.lock().map_err(|_| tr("project.writeError"))?;
        operation(&directory(window.app_handle())?)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_project_draft(
    window: tauri::WebviewWindow,
    id: String,
    name: String,
    path: Option<String>,
    content: String,
) -> Result<(), String> {
    with_store(window, move |root| {
        save_draft(root, id, name, path, &content)
    })
    .await
}

#[tauri::command]
pub async fn list_project_snapshots(window: tauri::WebviewWindow) -> Result<Vec<Snapshot>, String> {
    with_store(window, |root| list(root, true)).await
}

#[tauri::command]
pub async fn read_project_snapshot(
    window: tauri::WebviewWindow,
    id: String,
) -> Result<String, String> {
    with_store(window, move |root| read(root, &id)).await
}

#[tauri::command]
pub async fn remove_project_snapshot(
    window: tauri::WebviewWindow,
    id: String,
    archive: bool,
) -> Result<(), String> {
    with_store(window, move |root| remove(root, &id, archive)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::{write_project, write_project_with_history};
    use serde_json::json;

    struct Folder(PathBuf);
    impl Folder {
        fn new() -> Self {
            let path = std::env::temp_dir().join(history_id());
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            assert_eq!(self.0.parent(), Some(std::env::temp_dir().as_path()));
            fs::remove_dir_all(&self.0).unwrap();
        }
    }
    fn content(n: u32) -> String {
        json!({"schemaVersion":4,"director":{"id":"classic","version":2},
            "revision":n,"edits":{"assets":[{"source":{"kind":"embedded","name":"custom","data":"sample"}}]}}).to_string()
    }

    #[test]
    fn crashes_unlock_the_last_complete_draft_and_restoring_archives_it() {
        let dir = Folder::new();
        let root = &dir.0;
        let id = "draft-afe4";
        let update = |text: &str| save_draft(root, id.into(), "未命名".into(), None, text);
        update(&content(1)).unwrap();
        update(&content(2)).unwrap();
        assert!(update("truncated").is_err());
        assert!(list(root, true).unwrap().is_empty());
        drop(ACTIVE.lock().unwrap().take()); // process exit releases the lock
        assert_eq!(list(root, true).unwrap()[0].id, id);
        assert_eq!(read(root, id).unwrap(), content(2));
        remove(root, id, true).unwrap();
        let history = list(root, true).unwrap();
        assert_eq!(history.len(), 1);
        assert!(history[0].id.starts_with("history-"));
        assert_eq!(read(root, &history[0].id).unwrap(), content(2));
        update(&content(3)).unwrap();
        remove(root, id, false).unwrap();
        assert!(read(root, id).is_err());
        remove(root, &history[0].id, false).unwrap();
        assert!(list(root, true).unwrap().is_empty());
    }

    #[test]
    fn history_survives_missing_media_and_prunes_only_the_saved_path() {
        let dir = Folder::new();
        let root = &dir.0;
        let first = root.join("a.plymotion");
        let second = root.join("b.plymotion");
        write_project(&first, &content(0)).unwrap();
        let save = |path: &Path, n| {
            let result = write_project_with_history(path, &content(n), Ok(root)).unwrap();
            assert_eq!(result.warning, None);
        };
        save(&first, 1);
        save(&first, 1);
        let items = list(root, true).unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(read(root, &items[1].id).unwrap(), content(0));
        save(&second, 2);
        for n in 2..=13 {
            save(&first, n);
        }
        fs::rename(root.join("a.assets"), root.join("moved")).unwrap();
        let items = list(root, true).unwrap();
        assert_eq!(items.len(), KEEP + 1);
        for (index, item) in items.iter().filter(|x| x.name == "a.plymotion").enumerate() {
            assert_eq!(read(root, &item.id).unwrap(), content(13 - index as u32));
        }
        assert!(items.iter().any(|x| x.name == "b.plymotion"));
    }

    #[test]
    fn bad_paths_and_damaged_snapshots_are_isolated_and_backup_failure_warns() {
        let dir = Folder::new();
        let root = &dir.0;
        let path = root.join("safe.plymotion");
        let saved = write_project_with_history(&path, &content(1), Err("offline".into())).unwrap();
        assert!(saved.warning.unwrap().contains("offline"));
        assert_eq!(
            read_project_with(&path, |_| panic!()).unwrap().0,
            content(1)
        );
        backup(root, &path, &content(1)).unwrap();
        fs::write(root.join("history-0.pmsnap"), "broken").unwrap();
        assert_eq!(list(root, true).unwrap().len(), 1);
        for id in [
            "draft-../safe",
            "history-../../safe",
            "history-9:bad",
            "safe",
        ] {
            assert!(read(root, id).is_err());
            assert!(remove(root, id, false).is_err());
        }
        assert!(path.exists());
    }
}
