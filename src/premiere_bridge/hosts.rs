use super::{QUEUE, now, read_json};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};

#[cfg(windows)]
#[path = "windows.rs"]
mod platform;
#[cfg(not(windows))]
mod platform {
    use super::*;
    pub fn candidates() -> Vec<PathBuf> {
        vec![]
    }
    pub fn identify(_: &Path) -> Option<(String, [u32; 3])> {
        None
    }
    pub fn running() -> HashSet<PathBuf> {
        HashSet::new()
    }
}

#[derive(Clone, Debug)]
pub(super) struct Host {
    pub path: PathBuf,
    pub name: String,
    pub version: [u32; 3],
}

fn normalized(p: &Path) -> String {
    p.to_string_lossy()
        .trim_start_matches(r"\\?\")
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_lowercase()
}

impl Host {
    // Match CEP's hostApplication path whether it reports the application
    // folder or its executable. Both sides also check the full folder name.
    pub fn identity(&self) -> String {
        normalized(self.path.parent().unwrap())
    }
    pub fn dir(&self, data: &Path) -> PathBuf {
        let id = self
            .identity()
            .encode_utf16()
            .fold(0u32, |v, c| v.wrapping_mul(31).wrapping_add(c as u32));
        data.join(QUEUE).join(format!("pr-{id:08x}"))
    }
    pub fn compatible(&self) -> bool {
        (24..=26).contains(&self.version[0]) && self.version[..2] <= [26, 9][..]
    }
    pub fn running(&self, processes: &HashSet<PathBuf>) -> bool {
        processes
            .iter()
            .any(|p| normalized(p) == normalized(&self.path))
    }
    pub fn heartbeat(&self, dir: &Path) -> Option<Value> {
        read_json(&dir.join("ready.json")).filter(|v| {
            v["version"] == 2
                && v["target"] == self.identity()
                && v["time"].as_u64().is_some_and(|t| t.abs_diff(now()) < 5000)
        })
    }
    pub fn status(&self, data: &Path, processes: &HashSet<PathBuf>) -> Value {
        let running = self.running(processes);
        let state = if running {
            self.heartbeat(&self.dir(data))
        } else {
            None
        };
        let [major, minor, patch] = self.version;
        json!({"path":self.path,"name":self.name,"version":format!("{major}.{minor}.{patch}"),
            "compatible":self.compatible(),"running":running,
            "online":state.is_some(),"busy":state.as_ref().is_some_and(|v|v["busy"]==true),
            "paused":state.as_ref().is_some_and(|v|v["paused"]==true)})
    }
}

fn collect(
    paths: impl Iterator<Item = PathBuf>,
    identify: impl Fn(&Path) -> Option<(String, [u32; 3])>,
) -> Vec<Host> {
    let mut by_path = HashMap::new();
    for path in paths {
        let key = normalized(&path);
        if by_path.contains_key(&key) {
            continue;
        }
        if let Some((name, version)) = identify(&path) {
            by_path.insert(
                key,
                Host {
                    path,
                    name,
                    version,
                },
            );
        }
    }
    let mut result: Vec<_> = by_path.into_values().collect();
    result.sort_by(|a, b| b.version.cmp(&a.version).then(a.path.cmp(&b.path)));
    result
}

pub(super) fn running() -> HashSet<PathBuf> {
    platform::running()
}
pub(super) fn detect(processes: &HashSet<PathBuf>) -> Vec<Host> {
    collect(
        platform::candidates()
            .into_iter()
            .chain(processes.iter().cloned()),
        platform::identify,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn discovery_filters_stale_entries_and_identifies_running_copy_by_full_path() {
        let apps = collect(
            [
                "F:/gone/PR.exe",
                "G:/PR/PR.exe",
                "g:/pr/pr.exe",
                "C:/PR/PR.exe",
            ]
            .into_iter()
            .map(PathBuf::from),
            |p| {
                if p.starts_with("F:/") {
                    None
                } else {
                    Some((
                        "Premiere".into(),
                        if p.starts_with("G:/") {
                            [25, 4, 1]
                        } else {
                            [24, 1, 0]
                        },
                    ))
                }
            },
        );
        assert_eq!(apps.len(), 2);
        assert_eq!(apps[0].version, [25, 4, 1]);
        let running = HashSet::from([PathBuf::from("c:/pr/pr.exe")]);
        assert!(apps[1].running(&running));
        assert!(!apps[0].running(&running));
        assert_ne!(
            apps[0].dir(Path::new("data")),
            apps[1].dir(Path::new("data"))
        );
    }
    #[test]
    fn list_local_premiere_installations_without_launching() {
        let procs = running();
        let apps = detect(&procs);
        for app in &apps {
            assert!(app.path.is_file());
            println!(
                "Premiere detected {:?} {:?} running={}",
                app.path,
                app.version,
                app.running(&procs)
            );
        }
    }
}
