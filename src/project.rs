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

static PROJECT_IO: Mutex<()> = Mutex::new(());
#[derive(Default)]
pub struct ProjectState(pub AtomicBool);

#[derive(Serialize)]
pub struct OpenedProject {
    path: String,
    content: String,
}

fn validate_content(content: &str) -> Result<serde_json::Value, String> {
    if content.len() as u64 > MAX_BYTES {
        return Err("工程文件不能超过 64 MB".into());
    }
    let data: serde_json::Value =
        serde_json::from_str(content).map_err(|e| format!("工程 JSON 无效：{e}"))?;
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
        return Err("不支持此工程或导演预设版本，请使用兼容版本的 PlyMotion".into());
    }
    Ok(data)
}

fn project_path(path: &Path) -> Result<(), String> {
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("plymotion"))
    {
        return Err("请选择 .plymotion 工程文件".into());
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
        .map_err(|e| format!("读取工程失败：{e}"))?;
    let data = validate_content(&content)?;
    Ok((content, data))
}

fn read_project_with(
    path: &Path,
    relocate: impl FnMut(&str) -> Result<PathBuf, String>,
) -> Result<String, String> {
    let (content, _) = read_manifest(path)?;
    crate::media::hydrate(path, &content, relocate)
}

// Same-directory rename replaces on both Unix and Windows. Never delete the
// destination first: a locked destination or failed write must leave it intact.
fn write_project(path: &Path, content: &str) -> Result<(), String> {
    project_path(path)?;
    validate_content(content)?;
    let _guard = PROJECT_IO.lock().map_err(|_| "工程写入异常")?;
    let (content, pending) = crate::media::externalize(path, content)?;
    let parent = path.parent().ok_or("保存目录无效")?;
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
            Err(e) => return Err(format!("无法创建工程临时文件：{e}")),
        }
    };
    let result = (|| {
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temp);
        return Err(format!("保存工程失败，原文件保持不变：{error}"));
    }
    pending.commit();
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
                .add_filter("PlyMotion 工程", &["plymotion"])
                .blocking_pick_file()
            else {
                return Ok(None);
            };
            file.into_path().map_err(|e| e.to_string())?
        };
        let content = read_project_with(&path, |relative| {
            let file = app
                .dialog()
                .file()
                .set_title(format!("素材缺失，请重新定位：{relative}"))
                .add_filter("PlyMotion 素材", &["plyasset"])
                .blocking_pick_file()
                .ok_or("已取消素材重新定位，原工程保持不变")?;
            file.into_path().map_err(|e| e.to_string())
        })?;
        Ok(Some(OpenedProject {
            path: path.to_string_lossy().into_owned(),
            content,
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
pub fn register_file_drop(app: &tauri::App) -> tauri::Result<()> {
    use tauri::Manager;
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2,
        },
        WebMessageReceivedEventHandler, take_pwstr,
    };
    use windows_core::{Interface, PWSTR};

    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };
    let target = window.clone();
    // Native Tauri file drops disable Dockview's HTML5 panel dragging on Windows.
    window.with_webview(move |webview| unsafe {
        let install = || -> windows_core::Result<()> {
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
                    let path = (|| -> windows_core::Result<String> {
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
            eprintln!("无法启用工程文件拖入：{error}");
        }
    })
}

#[tauri::command]
pub async fn save_project(
    app: tauri::AppHandle,
    content: String,
    path: Option<String>,
) -> Result<Option<String>, String> {
    validate_content(&content)?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = if let Some(path) = path {
            PathBuf::from(path)
        } else {
            let Some(file) = app
                .dialog()
                .file()
                .add_filter("PlyMotion 工程", &["plymotion"])
                .set_file_name("未命名.plymotion")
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
        write_project(&path, &content)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn project_ready(state: tauri::State<'_, ProjectState>) {
    state.0.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub fn close_project_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window.destroy().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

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
        let opened = read_project_with(&path, |_| panic!("unexpected relocation")).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&opened).unwrap(), project);

        fs::remove_file(asset).unwrap();
        fs::remove_dir(dir.join("棋谱 1.assets")).unwrap();
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
