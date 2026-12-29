use crate::i18n::{message, tr};
use crate::media::MAX_BYTES;
use serde::Serialize;
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};
use tauri_plugin_dialog::DialogExt;

pub mod archive;
pub mod snapshots;

static PROJECT_IO: Mutex<()> = Mutex::new(());
#[derive(Default)]
pub struct ProjectState {
    confirm_close: AtomicBool,
}

impl ProjectState {
    pub fn needs_confirmation(&self) -> bool {
        self.confirm_close.load(Ordering::SeqCst)
    }

    fn close_after_confirmation(
        &self,
        request: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        // Only the editor's successful save/discard decision permits the next native close.
        if !self.confirm_close.swap(false, Ordering::SeqCst) {
            return Ok(());
        }
        if let Err(error) = request() {
            self.confirm_close.store(true, Ordering::SeqCst);
            return Err(error);
        }
        Ok(())
    }
}

#[derive(Serialize)]
pub struct OpenedProject {
    path: String,
    content: String,
    relocated: usize,
}

#[derive(Serialize)]
pub struct SavedProject {
    path: String,
    warning: Option<String>,
}

fn validate_content(content: &str) -> Result<serde_json::Value, String> {
    if content.len() as u64 > MAX_BYTES {
        return Err(tr("project.sizeLimit").into());
    }
    let data: serde_json::Value = serde_json::from_str(content)
        .map_err(|e| message("project.invalidJson", &[("error", &e)]))?;
    // Let the editor migrate the retired v2 presets after hydrating their media.
    let director = &data["director"];
    let supported = match data["schemaVersion"].as_u64() {
        Some(1) => director["version"] == 1 && director["id"] == "classic",
        Some(2..=4) => {
            director["version"] == 2
                && matches!(
                    director["id"].as_str(),
                    Some("classic" | "focus" | "lively")
                )
        }
        _ => false,
    };
    if !supported {
        return Err(tr("project.unsupportedVersion").into());
    }
    Ok(data)
}

fn project_path(path: &Path) -> Result<(), String> {
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("plymotion"))
    {
        return Err(tr("project.chooseFile").into());
    }
    Ok(())
}

fn read_manifest(path: &Path) -> Result<(String, serde_json::Value), String> {
    project_path(path)?;
    let mut content = String::new();
    File::open(path)
        .map_err(|e| e.to_string())?
        .take(MAX_BYTES + 1)
        .read_to_string(&mut content)
        .map_err(|e| message("project.readFailed", &[("error", &e)]))?;
    let data = validate_content(&content)?;
    Ok((content, data))
}

fn read_project_with(
    path: &Path,
    relocate: impl FnMut(&str) -> Result<PathBuf, String>,
) -> Result<(String, usize), String> {
    let (content, _) = read_manifest(path)?;
    crate::media::hydrate(path, &content, relocate)
}

fn write_project_with_history(
    path: &Path,
    content: &str,
    root: Result<&Path, String>,
) -> Result<SavedProject, String> {
    project_path(path)?;
    validate_content(content)?;
    let _guard = PROJECT_IO.lock().map_err(|_| tr("project.writeError"))?;
    // Stage relinked assets before reading the old file. The old manifest may
    // refer to exactly these missing files. Rollback remains armed until rename.
    let (manifest, pending) = crate::media::externalize(path, content)?;
    let previous = root
        .as_ref()
        .ok()
        .filter(|_| path.is_file())
        .map(|root| snapshots::backup_existing(root, path, &manifest));
    write_atomic(path, &[manifest.as_bytes()])?;
    pending.commit();
    let current = root.and_then(|root| snapshots::backup(root, path, content));
    let warning = current
        .err()
        .map(|e| message("project.historyFailed", &[("error", &e)]))
        .or_else(|| {
            previous?
                .err()
                .map(|e| message("project.backupFailed", &[("error", &e)]))
        });
    Ok(SavedProject {
        path: path.to_string_lossy().into_owned(),
        warning,
    })
}

#[cfg(test)]
fn write_project(path: &Path, content: &str) -> Result<(), String> {
    write_project_with_history(path, content, Err("测试未启用历史记录".into())).map(|_| ())
}

// Same-directory rename replaces on both Unix and Windows. Never delete the
// destination first: a locked destination or failed write must leave it intact.
pub(crate) fn write_atomic(path: &Path, chunks: &[&[u8]]) -> Result<(), String> {
    let parent = path.parent().ok_or(tr("project.invalidSaveDirectory"))?;
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let (temp, mut file) = loop {
        let temp = parent.join(format!(
            ".plymotion-save-{}-{}.tmp",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        match OpenOptions::new().write(true).create_new(true).open(&temp) {
            Ok(file) => break (temp, file),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(message("project.tempFailed", &[("error", &e)])),
        }
    };
    let result = (|| {
        for chunk in chunks {
            file.write_all(chunk)?;
        }
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temp);
        return Err(message("project.saveUnchanged", &[("error", &error)]));
    }
    Ok(())
}

#[tauri::command]
pub async fn open_project(
    app: tauri::AppHandle,
    path: Option<String>,
) -> Result<Option<OpenedProject>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = if let Some(path) = path {
            PathBuf::from(path)
        } else {
            let Some(file) = app
                .dialog()
                .file()
                .add_filter(tr("project.filter"), &["plymotion"])
                .blocking_pick_file()
            else {
                return Ok(None);
            };
            file.into_path().map_err(|e| e.to_string())?
        };
        let (content, relocated) = read_project_with(&path, |relative| {
            let file = app
                .dialog()
                .file()
                .set_title(message("project.relocate", &[("relative", &relative)]))
                .add_filter(tr("media.filter"), &["plyasset"])
                .blocking_pick_file()
                .ok_or(tr("project.relocationCancelled"))?;
            file.into_path().map_err(|e| e.to_string())
        })?;
        Ok(Some(OpenedProject {
            path: path.to_string_lossy().into_owned(),
            content,
            relocated,
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
pub fn register_file_drop(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2,
        },
        WebMessageReceivedEventHandler, take_pwstr,
    };
    use windows::core::{Interface, PWSTR};

    let target = window.clone();
    // Native Tauri file drops disable Dockview's HTML5 panel dragging on Windows.
    window.with_webview(move |webview| unsafe {
        let install = || -> windows::core::Result<()> {
            let core = webview.controller().CoreWebView2()?;
            let mut token = 0;
            core.add_WebMessageReceived(
                &WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else { return Ok(()) };
                    let mut message = PWSTR::null();
                    args.TryGetWebMessageAsString(&mut message)?;
                    let message = take_pwstr(message);
                    let Some(request_id) = serde_json::from_str::<serde_json::Value>(&message)
                        .ok()
                        .filter(|v| v["type"] == "plymotion-file-drop")
                        .and_then(|v| v["requestId"].as_u64())
                    else {
                        return Ok(());
                    };
                    let path = (|| -> windows::core::Result<String> {
                        let objects = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>()?
                            .AdditionalObjects()?;
                        let file = objects.GetValueAtIndex(0)?.cast::<ICoreWebView2File>()?;
                        let mut path = PWSTR::null();
                        file.Path(&mut path)?;
                        Ok(take_pwstr(path))
                    })();
                    let detail = serde_json::json!({ "requestId": request_id, "path": path.ok() });
                    let _ = target.eval(&format!(
                        "window.dispatchEvent(new CustomEvent('plymotion-file-drop', {{detail: {detail}}}))"
                    ));
                    Ok(())
                })),
                &mut token,
            )
        };
        if let Err(error) = install() {
            eprintln!("{}", message("project.dropFailed", &[("error", &error)]));
        }
    })
}

#[tauri::command]
pub async fn export_animation_presets(
    app: tauri::AppHandle,
    content: String,
) -> Result<bool, String> {
    if content.len() > 2 * 1024 * 1024 {
        return Err(tr("motion.invalid").into());
    }
    let data: serde_json::Value =
        serde_json::from_str(&content).map_err(|_| tr("motion.invalid"))?;
    if data["format"] != "plymotion-animations"
        || data["version"] != 1
        || !data["presets"].is_array()
        || !data["defaults"].is_array()
    {
        return Err(tr("motion.invalid").into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .add_filter(tr("motion.filter"), &["json"])
            .set_file_name("PlyMotion-animations.json")
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let mut path = file.into_path().map_err(|e| e.to_string())?;
        if path.extension().is_none() {
            path.set_extension("json");
        }
        if !path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("json"))
        {
            return Err(tr("motion.invalid").into());
        }
        write_atomic(&path, &[content.as_bytes()])?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_project(
    app: tauri::AppHandle,
    content: String,
    path: Option<String>,
) -> Result<Option<SavedProject>, String> {
    validate_content(&content)?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = if let Some(path) = path {
            PathBuf::from(path)
        } else {
            let Some(file) = app
                .dialog()
                .file()
                .add_filter(tr("project.filter"), &["plymotion"])
                .set_file_name(tr("project.defaultFilename"))
                .blocking_save_file()
            else {
                return Ok(None);
            };
            let mut path = file.into_path().map_err(|e| e.to_string())?;
            if path.extension().is_none() {
                path.set_extension("plymotion");
            }
            path
        };
        let root = snapshots::directory(&app);
        write_project_with_history(&path, &content, root.as_deref().map_err(Clone::clone)).map(Some)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn project_ready(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ProjectState>,
    failed: bool,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err(tr("app.mainOnly").into());
    }
    // An error page must be closable even if the editor never installed its close handler.
    state.confirm_close.store(!failed, Ordering::SeqCst);
    if !window.is_visible().map_err(|e| e.to_string())? {
        window.show().map_err(|e| e.to_string())?;
        let _ = window.set_focus();
    }
    Ok(())
}

#[tauri::command]
pub fn close_project_window(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ProjectState>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err(tr("app.mainOnly").into());
    }
    state.close_after_confirmation(|| {
        use tauri::Manager;
        match window.close() {
            Ok(()) => Ok(()),
            Err(error @ tauri::Error::Runtime(_)) => {
                crate::exit_after_dispatch_failure(window.app_handle(), error);
                Ok(())
            }
            Err(error) => Err(error.to_string()),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn failed_close_restores_confirmation_and_success_is_idempotent() {
        let state = ProjectState::default();
        assert!(!state.needs_confirmation());
        state.confirm_close.store(true, Ordering::SeqCst);
        let failure = state.close_after_confirmation(|| {
            assert!(!state.needs_confirmation());
            Err("not delivered".into())
        });
        assert!(failure.is_err());
        assert!(state.needs_confirmation());
        state.close_after_confirmation(|| Ok(())).unwrap();
        assert!(!state.needs_confirmation());
        state
            .close_after_confirmation(|| panic!("duplicate close"))
            .unwrap();
    }

    #[test]
    fn accepts_only_migratable_project_and_director_versions() {
        for schema in 0..=5 {
            for version in 1..=3 {
                for id in ["classic", "focus", "lively", "unknown"] {
                    let project = json!({
                        "schemaVersion": schema,
                        "director": { "id": id, "version": version }
                    });
                    let expected = (schema == 1 && version == 1 && id == "classic")
                        || ((2..=4).contains(&schema) && version == 2 && id != "unknown");
                    assert_eq!(
                        validate_content(&project.to_string()).is_ok(),
                        expected,
                        "{project}"
                    );
                }
            }
        }
    }

    #[test]
    fn opening_a_project_restores_its_sibling_assets() {
        let dir = std::env::temp_dir().join(format!("ply-motion-test-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("棋谱 1.plymotion");
        let image = concat!(
            "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+",
            "AAAAH0lEQVR4AYSIsQ0AAAiDiP//rHZqtyYwwACbanybPg4AAP//A6LNzAAAAAZJ",
            "REFUAwDosAQFdPHNIgAAAABJRU5ErkJggg=="
        );
        let project = json!({
            "schemaVersion": 4,
            "director": { "id": "classic", "version": 2 },
            "edits": { "assets": [{
                "id": "custom:icon", "kind": "image",
                "source": { "kind": "embedded", "name": "piece.png", "data": image }
            }] }
        });
        write_project(&path, &project.to_string()).unwrap();
        let stored: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        let source = &stored["edits"]["assets"][0]["source"];
        assert_eq!(source["kind"], "relative");
        let asset = dir.join(source["path"].as_str().unwrap());
        assert_eq!(asset.parent().unwrap(), dir.join("棋谱 1.assets"));
        let (opened, relocated) =
            read_project_with(&path, |_| panic!("unexpected relocation")).unwrap();
        assert_eq!(relocated, 0);
        assert_eq!(serde_json::from_str::<Value>(&opened).unwrap(), project);

        fs::remove_file(asset).unwrap();
        fs::remove_dir(dir.join("棋谱 1.assets")).unwrap();
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
