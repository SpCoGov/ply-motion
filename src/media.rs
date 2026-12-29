use crate::i18n::{message, tr};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};
pub const MAX_BYTES: u64 = 64 * 1024 * 1024;

pub fn resource_path(project: &Path, relative: &str) -> Result<PathBuf, String> {
    if relative.is_empty()
        || relative.len() > 1024
        || relative.contains(['\\', ':'])
        || relative
            .split('/')
            .any(|p| p.is_empty() || p == "." || p == "..")
        || relative.chars().any(char::is_control)
    {
        return Err(tr("media.relativePath").into());
    }
    let base = project
        .parent()
        .ok_or(tr("project.invalidDirectory"))?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let target = base.join(relative);
    let existing = target
        .ancestors()
        .find(|p| p.exists())
        .ok_or(tr("media.invalidDirectory"))?;
    if !existing
        .canonicalize()
        .map_err(|e| e.to_string())?
        .starts_with(&base)
    {
        return Err(tr("media.outsideProject").into());
    }
    Ok(target)
}

pub fn is_source_filename(filename: &str) -> bool {
    filename
        .strip_suffix(".plyasset")
        .is_some_and(|s| s.len() == 16 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn read_asset(path: &Path, remaining: u64) -> Result<String, String> {
    let mut source = String::new();
    File::open(path)
        .map_err(|e| message("media.readFailed", &[("error", &e)]))?
        .take(remaining + 1)
        .read_to_string(&mut source)
        .map_err(|e| message("media.readFailed", &[("error", &e)]))?;
    if source.len() as u64 > remaining {
        return Err(tr("media.sizeLimit").into());
    }
    Ok(source)
}

pub fn hydrate(
    path: &Path,
    content: &str,
    mut relocate: impl FnMut(&str) -> Result<PathBuf, String>,
) -> Result<(String, usize), String> {
    let mut data: serde_json::Value = serde_json::from_str(content).map_err(|e| e.to_string())?;
    let mut total = content.len() as u64;
    let mut changed = false;
    let mut relocated = 0;
    let mut relocated_dir: Option<PathBuf> = None;
    if let Some(assets) = data["edits"]["assets"].as_array_mut() {
        if assets.len() > 139 {
            return Err(tr("media.countLimit").into());
        }
        for asset in assets {
            if asset["source"]["kind"] != "relative" {
                continue;
            }
            let relative = asset["source"]["path"]
                .as_str()
                .ok_or(tr("media.invalidPath"))?;
            let requested = resource_path(path, relative)?;
            let label = format!(
                "{} ({relative})",
                asset["source"]["name"]
                    .as_str()
                    .unwrap_or(tr("media.assets"))
            );
            let remaining = MAX_BYTES.saturating_sub(total);
            let source = if requested.is_file() {
                read_asset(&requested, remaining)?
            } else {
                let filename = requested
                    .file_name()
                    .and_then(|s| s.to_str())
                    .ok_or(tr("media.invalidFilename"))?;
                let fingerprinted = is_source_filename(filename);
                // A corrupt or mismatched sibling must not prevent manually
                // locating the right file in a different directory.
                let sibling = relocated_dir
                    .as_ref()
                    .filter(|_| fingerprinted)
                    .map(|dir| dir.join(filename))
                    .filter(|p| p.is_file() && !p.is_symlink())
                    .and_then(|p| read_asset(&p, remaining).ok())
                    .filter(|raw| source_filename(raw) == filename);
                relocated += 1;
                if let Some(source) = sibling {
                    source
                } else {
                    let found = relocate(&label)?;
                    let source = read_asset(&found, remaining)?;
                    if fingerprinted && source_filename(&source) != filename {
                        return Err(message("media.mismatch", &[("label", &label)]));
                    }
                    relocated_dir = found.parent().map(Path::to_path_buf);
                    source
                }
            };
            total += source.len() as u64;
            let source: serde_json::Value = serde_json::from_str(&source)
                .map_err(|e| message("media.invalidFile", &[("error", &e)]))?;
            if source["kind"] != "embedded" {
                return Err(tr("media.chooseOriginal").into());
            }
            asset["source"] = source;
            changed = true;
        }
    }
    let content = if changed {
        serde_json::to_string(&data).map_err(|e| e.to_string())?
    } else {
        content.to_owned()
    };
    Ok((content, relocated))
}

pub fn asset_directory(path: &Path) -> Result<String, String> {
    Ok(format!(
        "{}.assets",
        path.file_stem()
            .ok_or(tr("project.invalidFilename"))?
            .to_string_lossy()
    ))
}

pub fn source_filename(source: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    source.hash(&mut hash);
    format!("{:016x}.plyasset", hash.finish())
}

// A save owns only the files it successfully created with create_new. Keep
// rollback armed until the project file itself has been atomically replaced.
#[derive(Default)]
pub struct PendingAssets {
    created: Vec<PathBuf>,
}

impl PendingAssets {
    pub fn commit(mut self) {
        self.created.clear();
    }
}

impl Drop for PendingAssets {
    fn drop(&mut self) {
        for path in &self.created {
            let _ = fs::remove_file(path);
        }
    }
}

pub fn externalize(path: &Path, content: &str) -> Result<(String, PendingAssets), String> {
    let mut pending = PendingAssets::default();
    let mut data: serde_json::Value = serde_json::from_str(content).map_err(|e| e.to_string())?;
    let mut changed = false;
    if let Some(assets) = data["edits"]["assets"].as_array_mut() {
        for asset in assets {
            if asset["source"]["kind"] != "embedded" {
                continue;
            }
            let source = serde_json::to_string(&asset["source"]).map_err(|e| e.to_string())?;
            let relative = format!("{}/{}", asset_directory(path)?, source_filename(&source));
            let target = resource_path(path, &relative)?;
            fs::create_dir_all(target.parent().ok_or(tr("media.invalidDirectory"))?)
                .map_err(|e| e.to_string())?;
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&target)
            {
                Ok(mut file) => {
                    pending.created.push(target);
                    file.write_all(source.as_bytes())
                        .and_then(|_| file.sync_all())
                        .map_err(|error| {
                            message("media.originalUnchanged", &[("error", &error)])
                        })?;
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    let mut existing = Vec::new();
                    File::open(&target)
                        .map_err(|e| e.to_string())?
                        .take(source.len() as u64 + 1)
                        .read_to_end(&mut existing)
                        .map_err(|e| e.to_string())?;
                    if existing != source.as_bytes() {
                        return Err(tr("media.conflict").into());
                    }
                }
                Err(error) => return Err(message("media.writeFailed", &[("error", &error)])),
            }
            asset["source"] = serde_json::json!({ "kind": "relative", "path": relative, "name": asset["source"]["name"] });
            changed = true;
        }
    }
    let content = if changed {
        serde_json::to_string(&data).map_err(|e| e.to_string())?
    } else {
        content.to_owned()
    };
    Ok((content, pending))
}
