//! Local, file-based CEP handoff. Only the latest package completed by this
//! process can be dispatched. An offline panel never consumes an old request.
mod hosts;
use crate::{i18n::tr, project::write_atomic};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs,
    io::{Cursor, Read},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
const PACKAGE: &[u8] = include_bytes!("../resources/premiere/PlyMotion.zxp");
const PANEL: &str = "Adobe/CEP/extensions/studio.plymotion.bridge";
const QUEUE: &str = "PlyMotion/PremiereBridge";
pub const MANIFEST: &str = "PlyMotion.json";

fn data_dir() -> Result<PathBuf, String> {
    std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or_else(|| tr("premiere.windows").to_owned())
}

fn extract(data: &Path) -> Result<(), String> {
    let dest = data.join(PANEL);
    if dest.try_exists().map_err(|e| e.to_string())? {
        return Err(tr("premiere.installed").into());
    }
    let parent = dest.parent().unwrap();
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let tmp = parent.join(format!(".plymotion-panel-{}-{}", std::process::id(), now()));
    fs::create_dir(&tmp).map_err(|e| e.to_string())?;
    let mut files = vec![];
    let result = (|| {
        let mut z = zip::ZipArchive::new(Cursor::new(PACKAGE)).map_err(|e| e.to_string())?;
        for i in 0..z.len() {
            let mut entry = z.by_index(i).map_err(|e| e.to_string())?;
            let relative = entry.enclosed_name().ok_or(tr("video.invalidDirectory"))?;
            let out = tmp.join(relative);
            if entry.is_dir() {
                continue;
            }
            fs::create_dir_all(out.parent().unwrap()).map_err(|e| e.to_string())?;
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
            files.push(out.clone());
            fs::write(out, bytes).map_err(|e| e.to_string())?;
        }
        for file in [
            "CSXS/manifest.xml",
            "META-INF/signatures.xml",
            "index.html",
            "panel.js",
            "startup.html",
            "startup.js",
            "bridge.js",
            "host.jsx",
            "project.js",
        ] {
            if !tmp.join(file).is_file() {
                return Err(tr("video.incomplete").into());
            }
        }
        fs::rename(&tmp, &dest).map_err(|e| e.to_string())
    })();
    if result.is_err() {
        for path in files {
            let _ = fs::remove_file(path);
        }
        for sub in ["CSXS", "META-INF", ""] {
            let _ = fs::remove_dir(tmp.join(sub));
        }
    }
    result
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn read_json(path: &Path) -> Option<Value> {
    if fs::metadata(path).ok()?.len() > 16384 {
        return None;
    }
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}
#[derive(PartialEq, Eq, Debug)]
enum Panel {
    Missing,
    Current,
    Previous,
    Other,
}

fn panel_version(data: &Path) -> Panel {
    let base = data.join(PANEL);
    if !base.exists() {
        return Panel::Missing;
    }
    if base.is_symlink() {
        return Panel::Other;
    }
    let manifest = base.join("CSXS/manifest.xml");
    if fs::read_to_string(&manifest).is_ok_and(|m| {
        m.lines()
            .eq(include_str!("../premiere/CSXS/manifest.xml").lines())
    }) && [
        "index.html",
        "panel.js",
        "bridge.js",
        "startup.html",
        "startup.js",
        "host.jsx",
        "project.js",
        "META-INF/signatures.xml",
    ]
    .iter()
    .all(|file| base.join(file).is_file())
    {
        return Panel::Current;
    }
    // Recognize the published 1.0 panel by its actual contents. Never replace
    // an unknown version, a development copy or a locally customized panel.
    use sha2::{Digest, Sha256};
    let mut digest = Sha256::new();
    for name in [
        "CSXS/manifest.xml",
        "host.jsx",
        "index.html",
        "panel.js",
        "project.js",
    ] {
        let file = base.join(name);
        if !file
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 1024 * 1024)
        {
            return Panel::Other;
        }
        let Ok(bytes) = fs::read(file) else {
            return Panel::Other;
        };
        digest.update(bytes);
    }
    if format!("{:x}", digest.finalize())
        == "6c09200880f70f5b61fc7abca942a41337821443df8c74750081d1e19e0ca886"
    {
        Panel::Previous
    } else {
        Panel::Other
    }
}

fn install(data: &Path) -> Result<(), String> {
    match panel_version(data) {
        Panel::Missing => extract(data),
        Panel::Current => Ok(()),
        Panel::Other => Err(tr("premiere.installed").into()),
        Panel::Previous => {
            let dest = data.join(PANEL);
            let backup = data.join(QUEUE).join(format!("backup-v1-{}", now()));
            fs::create_dir_all(backup.parent().unwrap()).map_err(|e| e.to_string())?;
            fs::rename(&dest, &backup).map_err(|e| e.to_string())?;
            if let Err(err) = extract(data) {
                fs::rename(&backup, &dest)
                    .map_err(|e| format!("{err} ({e}, {})", backup.display()))?;
                return Err(err);
            }
            Ok(())
        }
    }
}

#[derive(Clone, Default)]
pub struct Bridge {
    package: Arc<Mutex<Option<PathBuf>>>,
    sending: Arc<Mutex<()>>,
    hosts: Arc<Mutex<Option<Vec<hosts::Host>>>>,
    // A running host may need a restart before it can load a newly installed CEP bundle.
    setup: Arc<Mutex<HashSet<PathBuf>>>,
}

impl Bridge {
    fn status(&self, data: &Path, refresh: bool) -> Value {
        let processes = hosts::running();
        let mut cache = self.hosts.lock().unwrap();
        if refresh
            || cache.is_none()
            || cache.as_ref().is_some_and(|list| {
                list.iter().any(|h| !h.path.is_file())
                    || processes.iter().any(|p| {
                        !list.iter().any(|h| {
                            h.path
                                .to_string_lossy()
                                .eq_ignore_ascii_case(&p.to_string_lossy())
                        })
                    })
            })
        {
            *cache = Some(hosts::detect(&processes));
        }
        let panel = panel_version(data);
        let mut restart = self.setup.lock().unwrap();
        restart.retain(|path| processes.contains(path));
        let hosts: Vec<_> = cache
            .as_ref()
            .unwrap()
            .iter()
            .map(|host| {
                let mut status = host.status(data, &processes);
                status["restart"] = json!(host.running(&restart) && status["online"] != true);
                status
            })
            .collect();
        json!({"installed":panel!=Panel::Missing,"current":panel==Panel::Current,
            "upgrade":panel==Panel::Previous,"hosts":hosts})
    }

    fn selected(&self, target: &str) -> Result<hosts::Host, String> {
        self.hosts
            .lock()
            .unwrap()
            .as_ref()
            .and_then(|list| {
                list.iter()
                    .find(|host| host.compatible() && host.path == Path::new(target))
            })
            .cloned()
            .ok_or_else(|| tr("premiere.missingHost").to_owned())
    }

    fn ensure_panel(
        &self,
        data: &Path,
        processes: &HashSet<PathBuf>,
    ) -> Result<HashSet<PathBuf>, String> {
        let mut restart = self.setup.lock().unwrap();
        if panel_version(data) != Panel::Current {
            install(data)?;
            restart.clone_from(processes);
        }
        Ok(restart.clone())
    }

    fn start(&self, data: &Path, target: &str) -> Result<&'static str, String> {
        // Resolve again before spawning. Never pass a caller-provided path or
        // command line to the OS, even if the application has been moved.
        let choice = self.selected(target)?;
        let processes = hosts::running();
        let host = hosts::detect(&processes)
            .into_iter()
            .find(|h| h.path == choice.path && h.version == choice.version && h.compatible())
            .ok_or_else(|| tr("premiere.missingHost").to_owned())?;
        let restart = self.ensure_panel(data, &processes)?;
        let running = host.running(&hosts::running());
        let state = wake(data, &host, running, |path| {
            std::process::Command::new(path)
                .current_dir(path.parent().unwrap())
                .spawn()
                .map(|_| ())
                .map_err(|err| err.to_string())
        })?;
        Ok(if running && host.running(&restart) && state == "waiting" {
            "restart"
        } else {
            state
        })
    }
}

fn wake(
    data: &Path,
    host: &hosts::Host,
    running: bool,
    launch: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<&'static str, String> {
    let dir = host.dir(data);
    if running {
        if let Some(v) = host.heartbeat(&dir) {
            return Ok(if v["paused"] == true {
                "paused"
            } else if v["busy"] == true {
                "busy"
            } else {
                "ready"
            });
        }
    } else {
        // A previous session may have crashed less than five seconds ago.
        let _ = fs::remove_file(dir.join("ready.json"));
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = dir.join("open.json");
    let stamp = now();
    let body = json!({"version":2,"time":stamp,"id":format!("{}-{stamp}",std::process::id()),"target":host.identity()});
    write_atomic(&file, &[body.to_string().as_bytes()])?;
    if running {
        return Ok("waiting");
    }
    if let Err(err) = launch(&host.path) {
        let _ = fs::remove_file(file);
        return Err(err);
    }
    Ok("launching")
}

#[tauri::command]
pub async fn premiere_panel_status(
    bridge: tauri::State<'_, Bridge>,
    refresh: Option<bool>,
) -> Result<Value, String> {
    let b = bridge.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        Ok(b.status(&data_dir()?, refresh.unwrap_or(false)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn start_premiere(
    bridge: tauri::State<'_, Bridge>,
    target: String,
) -> Result<&'static str, String> {
    let b = bridge.inner().clone();
    tauri::async_runtime::spawn_blocking(move || b.start(&data_dir()?, &target))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn install_premiere_panel(bridge: tauri::State<'_, Bridge>) -> Result<(), String> {
    let b = bridge.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        b.ensure_panel(&data_dir()?, &hosts::running()).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

impl Bridge {
    pub fn remember(&self, folder: &Path) {
        *self.package.lock().unwrap() = Some(folder.join(MANIFEST));
    }

    fn send(&self, data: &Path, path: &Path, host: &hosts::Host) -> Result<Value, String> {
        let _busy = self.sending.try_lock().map_err(|_| tr("video.busy"))?;
        if self.package.lock().unwrap().as_deref() != Some(path) || !path.is_file() {
            return Err(tr("video.finished").into());
        }
        let target = path.with_file_name("PlyMotion.prproj");
        if target.try_exists().map_err(|e| e.to_string())? {
            return Err(tr("premiere.exists").into());
        }
        let dir = host.dir(data);
        if !host
            .heartbeat(&dir)
            .is_some_and(|v| v["busy"] == false && v["paused"] == false)
        {
            return Ok(json!({"state":"offline"}));
        }
        let start = Instant::now();
        let stamp = now();
        let id = format!("{}-{stamp}", std::process::id());
        let request = dir.join("request.json");
        let ack = dir.join(format!("{id}.ack"));
        let reply = dir.join(format!("{id}.reply"));
        let body = json!({"version":2,"target":host.identity(),"time":stamp,"path":path,"id":id});
        write_atomic(&request, &[body.to_string().as_bytes()])?;
        let result = loop {
            if let Some(value) = read_json(&reply) {
                let info = value["detail"].as_str().unwrap_or_default();
                if value["ok"] == true
                    && fs::metadata(&target).is_ok_and(|f| f.is_file() && f.len() > 0)
                {
                    break Ok(json!({"state":"saved","path":target,"detail":info}));
                }
                break Err(if info.is_empty() {
                    tr("video.incomplete").into()
                } else {
                    info.to_string()
                });
            }
            if !ack.exists() && start.elapsed() > Duration::from_secs(13) {
                break Ok(json!({"state":"offline"}));
            }
            if start.elapsed() > Duration::from_secs(600) {
                break Ok(json!({"state":"pending"}));
            }
            std::thread::sleep(Duration::from_millis(250));
        };
        if read_json(&request).is_some_and(|v| v["id"] == id) {
            let _ = fs::remove_file(request);
        }
        let _ = fs::remove_file(ack);
        let _ = fs::remove_file(reply);
        result
    }
}

#[tauri::command]
pub async fn send_premiere_project(
    bridge: tauri::State<'_, Bridge>,
    path: String,
    target: String,
) -> Result<Value, String> {
    let b = bridge.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        b.send(&data_dir()?, Path::new(&path), &b.selected(&target)?)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "plymotion-test-{name}-{}-{}",
            std::process::id(),
            now()
        ));
        fs::create_dir(&root).unwrap();
        root
    }
    #[test]
    fn install_signed_panel_without_replacing_existing_files() {
        let root = scratch("panel");
        extract(&root).unwrap();
        let panel = root.join(PANEL);
        assert!(panel.join("META-INF/signatures.xml").is_file());
        for (name, source) in [
            (
                "CSXS/manifest.xml",
                include_str!("../premiere/CSXS/manifest.xml"),
            ),
            ("host.jsx", include_str!("../premiere/host.jsx")),
            ("index.html", include_str!("../premiere/index.html")),
            ("project.js", include_str!("../premiere/project.js")),
            ("panel.js", include_str!("../premiere/panel.js")),
            ("bridge.js", include_str!("../premiere/bridge.js")),
            ("startup.js", include_str!("../premiere/startup.js")),
            ("startup.html", include_str!("../premiere/startup.html")),
        ] {
            assert_eq!(
                fs::read_to_string(panel.join(name))
                    .unwrap()
                    .replace("\r\n", "\n"),
                source.replace("\r\n", "\n"),
                "re-sign the ZXP after changing {name}"
            );
        }
        fs::write(panel.join("index.html"), "existing").unwrap();
        assert!(extract(&root).is_err());
        assert_eq!(
            fs::read_to_string(panel.join("index.html")).unwrap(),
            "existing"
        );
        fs::remove_dir_all(root).unwrap();
    }
    fn test_host(name: &str) -> hosts::Host {
        hosts::Host {
            path: PathBuf::from("C:/Adobe")
                .join(name)
                .join("Adobe Premiere Pro.exe"),
            name: name.into(),
            version: [25, 4, 1],
        }
    }
    #[test]
    fn cold_launch_is_targeted_and_warm_launch_only_opens_the_panel() {
        let root = scratch("wake");
        let host = test_host("PR 2025");
        let other = test_host("PR 2024");
        let channel = host.dir(&root);
        let bridge = Bridge::default();
        *bridge.hosts.lock().unwrap() = Some(vec![host.clone()]);
        assert!(bridge.selected("C:/Not Premiere.exe").is_err());
        assert!(bridge.selected(other.path.to_str().unwrap()).is_err());
        assert_eq!(channel.file_name().unwrap(), "pr-fd9b9467");
        let mut calls = 0;
        let state = wake(&root, &host, false, |path| {
            calls += 1;
            assert_eq!(path, host.path);
            Ok(())
        })
        .unwrap();
        assert_eq!(calls, 1);
        assert_eq!(state, "launching");
        let open = channel.join("open.json");
        let ticket = read_json(&open).unwrap();
        assert_eq!(ticket["target"], "c:/adobe/pr 2025");
        assert_eq!(ticket["version"], 2);
        assert!(!other.dir(&root).join("open.json").exists());
        assert_eq!(
            wake(&root, &host, true, |_| panic!("started twice")).unwrap(),
            "waiting"
        );
        for (identity, busy, paused, expected) in [
            (other.identity(), false, false, "waiting"),
            (host.identity(), true, false, "busy"),
            (host.identity(), false, true, "paused"),
            (host.identity(), false, false, "ready"),
        ] {
            fs::write(
                channel.join("ready.json"),
                json!({"target":identity,"time":now(),"busy":busy,"paused":paused,"version":2})
                    .to_string(),
            )
            .unwrap();
            assert_eq!(
                wake(&root, &host, true, |_| panic!("started twice")).unwrap(),
                expected
            );
        }
        assert!(wake(&root, &host, false, |_| Err("failed".into())).is_err());
        assert!(!open.exists() && !channel.join("ready.json").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn panel_upgrade_preserves_old_release_and_rejects_unknown_installations() {
        let root = scratch("upgrade");
        let dest = root.join(PANEL);
        let custom = dest.join("host.jsx");
        fs::create_dir_all(&dest).unwrap();
        fs::write(&custom, "custom").unwrap();
        assert!(install(&root).is_err());
        assert_eq!(fs::read_to_string(custom).unwrap(), "custom");
        if let Some(zxp) = std::env::var_os("PLYMOTION_PREVIOUS_PANEL") {
            let z = fs::File::open(zxp).unwrap();
            zip::ZipArchive::new(z).unwrap().extract(&dest).unwrap();
            assert_eq!(panel_version(&root), Panel::Previous);
            install(&root).unwrap();
            assert_eq!(panel_version(&root), Panel::Current);
            let previous = fs::read_dir(root.join(QUEUE))
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path();
            assert!(previous.join("CSXS/manifest.xml").exists());
            assert!(dest.join("startup.js").exists());
            install(&root).unwrap();
            assert_eq!(fs::read_dir(root.join(QUEUE)).unwrap().count(), 1);
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn dispatch_requires_current_job_live_panel_and_confirmed_save() {
        let root = scratch("request");
        let bridge = Bridge::default();
        let host = test_host("PR 2025");
        let channel = host.dir(&root);
        fs::create_dir_all(&channel).unwrap();
        let job = root.join(MANIFEST);
        let target = root.join("PlyMotion.prproj");
        fs::write(&job, b"{}").unwrap();
        assert!(bridge.send(&root, &job, &host).is_err());
        bridge.remember(&root);
        let ready = channel.join("ready.json");
        for (time, busy) in [(0, false), (now(), true)] {
            fs::write(
                &ready,
                json!({"version":2,"target":host.identity(),"paused":false,"time":time,"busy":busy}).to_string(),
            )
            .unwrap();
            assert_eq!(bridge.send(&root, &job, &host).unwrap()["state"], "offline");
            assert!(!channel.join("request.json").exists());
        }
        for saved in [false, true] {
            fs::write(
                &ready,
                json!({"version":2,"target":host.identity(),"paused":false,"time":now(),"busy":false}).to_string(),
            )
            .unwrap();
            let base = channel.clone();
            let project = root.clone();
            let worker = std::thread::spawn(move || {
                for _ in 0..300 {
                    if let Some(v) = read_json(&base.join("request.json")) {
                        assert_eq!(v["path"], project.join(MANIFEST).to_str().unwrap());
                        let id = v["id"].as_str().unwrap();
                        fs::write(base.join(format!("{id}.ack")), b"1").unwrap();
                        if saved {
                            fs::write(project.join("PlyMotion.prproj"), b"test-only").unwrap();
                        }
                        fs::write(
                            base.join(format!("{id}.reply")),
                            json!({"ok":true}).to_string(),
                        )
                        .unwrap();
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                panic!("missing request")
            });
            let result = bridge.send(&root, &job, &host);
            worker.join().unwrap();
            if saved {
                assert_eq!(result.unwrap()["state"], "saved");
            } else {
                assert!(result.is_err());
            }
            assert!(!channel.join("request.json").exists());
        }
        assert!(bridge.send(&root, &job, &host).is_err());
        assert_eq!(fs::read(target).unwrap(), b"test-only");
        fs::remove_dir_all(root).unwrap();
    }
}
