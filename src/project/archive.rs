use super::{PROJECT_IO, project_path, read_manifest};
use crate::i18n::{message, tr};
use crate::media::{
    MAX_BYTES, asset_directory, is_source_filename, resource_path, source_filename,
};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
};

#[derive(Serialize)]
struct Candidate {
    file: String,
    name: String,
    bytes: u64,
}

#[derive(Serialize, Default)]
pub struct Report {
    files: Vec<Candidate>,
    backup: Option<String>,
}

fn references(path: &Path, used: &mut HashSet<PathBuf>) -> Result<(), String> {
    let (_, data) = read_manifest(path)?;
    let assets = &data["edits"]["assets"];
    if assets.is_null() {
        return Ok(());
    }
    for asset in assets.as_array().ok_or(tr("archive.invalidList"))? {
        let source = &asset["source"];
        if source["kind"] == "relative" {
            let target = resource_path(
                path,
                source["path"].as_str().ok_or(tr("media.invalidPath"))?,
            )?;
            if target.try_exists().map_err(|e| e.to_string())? {
                used.insert(target.canonicalize().map_err(|e| e.to_string())?);
            }
        }
    }
    Ok(())
}

// Never archive arbitrary user files, links or renamed/corrupt sidecars.
fn candidate(path: &Path, file: String) -> std::io::Result<Option<Candidate>> {
    if !is_source_filename(&file) {
        return Ok(None);
    }
    let meta = path.symlink_metadata()?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    File::open(path)?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)?;
    let Ok(content) = std::str::from_utf8(&bytes) else {
        return Ok(None);
    };
    if bytes.len() as u64 != meta.len() || file != source_filename(content) {
        return Ok(None);
    }
    let Ok(source) = serde_json::from_str::<serde_json::Value>(content) else {
        return Ok(None);
    };
    let Some(name) = source["name"].as_str() else {
        return Ok(None);
    };
    if source["kind"] != "embedded" || !source["data"].is_string() {
        return Ok(None);
    }
    Ok(Some(Candidate {
        file,
        name: name.to_owned(),
        bytes: meta.len(),
    }))
}

fn new_backup(directory: &Path) -> std::io::Result<PathBuf> {
    for n in 1.. {
        let backup = directory.with_extension(format!("assets-backup-{n}"));
        match fs::create_dir(&backup) {
            Ok(()) => return Ok(backup),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    unreachable!()
}

fn organize(path: &Path, confirmed: Option<Vec<String>>) -> Result<Report, String> {
    let _guard = PROJECT_IO.lock().map_err(|_| tr("project.writeError"))?;
    let mut used = HashSet::new();
    references(path, &mut used)?;
    let directory = resource_path(path, &asset_directory(path)?)?;
    if !directory.try_exists().map_err(|e| e.to_string())? {
        return Ok(Report::default());
    }
    if !directory
        .symlink_metadata()
        .map_err(|e| e.to_string())?
        .is_dir()
        || directory.canonicalize().map_err(|e| e.to_string())? != directory
    {
        return Err(tr("archive.regularFolder").into());
    }

    // A copied project can still point at the original project's media.
    let parent = directory.parent().ok_or(tr("project.invalidDirectory"))?;
    let current = parent.join(path.file_name().ok_or(tr("project.invalidFilename"))?);
    for entry in fs::read_dir(parent).map_err(|e| e.to_string())? {
        let sibling = entry.map_err(|e| e.to_string())?.path();
        if project_path(&sibling).is_ok() && sibling != current && !sibling.is_dir() {
            references(&sibling, &mut used).map_err(|e| {
                message(
                    "archive.unverified",
                    &[("path", &sibling.display()), ("error", &e)],
                )
            })?;
        }
    }
    let mut report = Report::default();
    for entry in fs::read_dir(&directory).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if !entry.file_type().map_err(|e| e.to_string())?.is_file()
            || used.contains(&path.canonicalize().map_err(|e| e.to_string())?)
        {
            continue;
        }
        if let Some(file) = candidate(&path, entry.file_name().to_string_lossy().into_owned())
            .map_err(|e| e.to_string())?
        {
            report.files.push(file);
        }
    }
    report.files.sort_by(|a, b| a.file.cmp(&b.file));
    let Some(confirmed) = confirmed else {
        return Ok(report);
    };
    // Re-scan on confirmation. Only use paths from the new scan for disk I/O.
    if !report.files.iter().map(|f| &f.file).eq(confirmed.iter()) {
        return Err(tr("archive.changed").into());
    }
    if !report.files.is_empty() {
        let backup = new_backup(&directory).map_err(|e| e.to_string())?;
        for item in &report.files {
            fs::rename(directory.join(&item.file), backup.join(&item.file)).map_err(|e| {
                message(
                    "archive.interrupted",
                    &[("path", &backup.display()), ("error", &e)],
                )
            })?;
        }
        report.backup = Some(backup.file_name().unwrap().to_string_lossy().into_owned());
    }
    Ok(report)
}

#[tauri::command]
pub async fn organize_project_assets(
    window: tauri::WebviewWindow,
    path: String,
    confirmed: Option<Vec<String>>,
) -> Result<Report, String> {
    if window.label() != "main" {
        return Err(tr("archive.mainOnly").into());
    }
    tauri::async_runtime::spawn_blocking(move || organize(Path::new(&path), confirmed))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::{read_project_with, write_project};
    use serde_json::{Value, json};
    use std::sync::atomic::{AtomicU64, Ordering};

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let dir = std::env::temp_dir().join(format!(
                "plymotion-archive-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&dir).unwrap();
            Self(dir)
        }
        fn project(&self) -> PathBuf {
            self.0.join("演示.plymotion")
        }
        fn assets(&self) -> PathBuf {
            self.0.join("演示.assets")
        }
        fn save(&self, names: &[&str]) {
            write_project(&self.project(), &manifest(names)).unwrap();
        }
        fn listed(&self) -> Vec<String> {
            organize(&self.project(), None)
                .unwrap()
                .files
                .into_iter()
                .map(|f| f.file)
                .collect()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            assert_eq!(self.0.parent(), Some(std::env::temp_dir().as_path()));
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    fn source(name: &str) -> Value {
        json!({ "kind": "embedded", "name": name, "data": "data:audio/wav;base64,AA==" })
    }
    fn manifest(names: &[&str]) -> String {
        let assets = names
            .iter()
            .map(|name| json!({ "source": source(name) }))
            .collect::<Vec<_>>();
        json!({ "schemaVersion": 4, "director": { "id": "classic", "version": 2 }, "edits": {"assets": assets} }).to_string()
    }

    #[test]
    fn relink_verifies_moved_assets_and_reuses_the_selected_directory() {
        let f = Fixture::new();
        f.save(&["a", "b"]);
        let original = fs::read(f.project()).unwrap();
        let moved = f.0.join("moved");
        fs::rename(f.assets(), &moved).unwrap();
        let a = moved.join(crate::media::source_filename(&source("a").to_string()));
        let b = moved.join(crate::media::source_filename(&source("b").to_string()));
        let mut label = String::new();
        let wrong = read_project_with(&f.project(), |requested| {
            label = requested.to_owned();
            Ok(b.clone())
        })
        .unwrap_err();
        assert_eq!(wrong, message("media.mismatch", &[("label", &label)]));
        assert!(read_project_with(&f.project(), |_| Err("cancel".into())).is_err());
        assert_eq!(fs::read(f.project()).unwrap(), original);
        let mut prompts = 0;
        let (content, count) = read_project_with(&f.project(), |_| {
            prompts += 1;
            Ok(a.clone())
        })
        .unwrap();
        assert_eq!((prompts, count), (1, 2));
        assert_eq!(content, manifest(&["a", "b"]));
        let alternate = f.0.join("different-name.plyasset");
        fs::copy(&b, &alternate).unwrap();
        fs::copy(&a, &b).unwrap();
        let mut choices = [a.clone(), alternate].into_iter();
        let result = read_project_with(&f.project(), |_| Ok(choices.next().unwrap())).unwrap();
        assert_eq!(result.0, content);
        assert_eq!(choices.len(), 0);
        let saved =
            crate::project::write_project_with_history(&f.project(), &content, Ok(&f.0)).unwrap();
        assert_eq!(saved.warning, None);
        assert_eq!(
            read_project_with(&f.project(), |_| panic!()).unwrap(),
            (content, 0)
        );
        assert!(a.is_file() && b.is_file());
    }

    #[test]
    fn failed_rename_removes_only_newly_created_sidecars() {
        let f = Fixture::new();
        f.save(&["a"]);
        fs::rename(f.project(), f.0.join("old.plymotion")).unwrap();
        fs::create_dir(f.project()).unwrap();
        assert!(write_project(&f.project(), &manifest(&["a", "b"])).is_err());
        assert_eq!(fs::read_dir(f.assets()).unwrap().count(), 1);
        assert!(
            f.assets()
                .join(source_filename(&source("a").to_string()))
                .is_file()
        );
        assert_eq!(fs::read_dir(&f.0).unwrap().count(), 3);
    }

    #[test]
    fn later_sidecar_conflict_rolls_back_earlier_new_files() {
        let f = Fixture::new();
        f.save(&["a"]);
        let conflict = f.assets().join(source_filename(&source("c").to_string()));
        fs::write(&conflict, "keep").unwrap();
        assert!(write_project(&f.project(), &manifest(&["b", "c"])).is_err());
        assert_eq!(fs::read_to_string(conflict).unwrap(), "keep");
        assert_eq!(fs::read_dir(f.assets()).unwrap().count(), 2);
        assert_eq!(
            read_project_with(&f.project(), |_| panic!()).unwrap().0,
            manifest(&["a"])
        );
        assert!(f.listed().is_empty());
    }

    #[test]
    fn archive_requires_fresh_confirmation_and_preserves_shared_or_unknown_files() {
        let f = Fixture::new();
        f.save(&["a"]);
        let saved = fs::read(f.project()).unwrap();
        f.save(&["a"]);
        assert!(f.listed().is_empty());
        f.save(&["b"]);
        let preview = f.listed();
        assert_eq!(preview.len(), 1);
        let sibling = f.0.join("副本.PLYMOTION");
        fs::write(&sibling, saved).unwrap();
        assert!(organize(&f.project(), Some(preview)).is_err());
        assert!(f.listed().is_empty());
        f.save(&[]);
        fs::write(f.assets().join("notes.plyasset"), b"notes").unwrap();
        fs::write(
            f.assets().join("0000000000000000.plyasset"),
            b"not a sidecar",
        )
        .unwrap();
        let list = f.listed();
        assert_eq!(list.len(), 1);
        fs::create_dir(f.0.join("演示.assets-backup-1")).unwrap();
        let result = organize(&f.project(), Some(list.clone())).unwrap();
        assert_eq!(result.files[0].name, "b");
        assert_eq!(result.backup.as_deref(), Some("演示.assets-backup-2"));
        let backup = f.0.join(result.backup.unwrap()).join(&list[0]);
        assert_eq!(
            fs::read_to_string(&backup).unwrap(),
            source("b").to_string()
        );
        assert!(f.listed().is_empty());
        assert_eq!(fs::read_dir(f.assets()).unwrap().count(), 3);
        assert_eq!(
            read_project_with(&sibling, |_| panic!()).unwrap().0,
            manifest(&["a"])
        );
        fs::copy(backup, f.assets().join(&list[0])).unwrap();
        assert_eq!(f.listed(), list);
        fs::write(sibling, b"unreadable project").unwrap();
        assert!(organize(&f.project(), Some(list)).is_err());
        assert_eq!(fs::read_dir(f.assets()).unwrap().count(), 4);
    }
}
