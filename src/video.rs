mod premiere;

use crate::components::{self, Kind};
use crate::i18n::{message, tr};
use serde::Deserialize;
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tauri_plugin_dialog::DialogExt;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VideoSettings {
    width: u32,
    height: u32,
    fps: u32,
    crf: u32,
    bitrate: u32,
    frames: u32,
    sound: bool,
}

impl VideoSettings {
    fn validate(&self) -> Result<(), String> {
        if !(256..=3840).contains(&self.width)
            || !(256..=3840).contains(&self.height)
            || self.width % 2 != 0
            || self.height % 2 != 0
            || u64::from(self.width) * u64::from(self.height) > 3840 * 2160
            || ![24, 25, 30, 50, 60].contains(&self.fps)
            || self.crf > 40
            || self.bitrate > 100_000
            || (self.bitrate > 0 && self.bitrate < 500)
            || self.frames == 0
            || self.frames > self.fps * 600 + 1
        {
            return Err(tr("video.invalidSettings").into());
        }
        Ok(())
    }
}

fn ffmpeg(path: &Path) -> Command {
    let mut command = Command::new(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    command
}

fn resolve_ffmpeg(app: &tauri::AppHandle, path: Option<String>) -> Result<PathBuf, String> {
    let path = path.unwrap_or_default();
    let path = path.trim();
    if path.is_empty() {
        return components::bundled_ffmpeg(app);
    }
    if path == "system" {
        return Ok(PathBuf::from("ffmpeg"));
    }
    if let Some(managed) = components::resolve(app, path, Kind::Ffmpeg)? {
        return Ok(managed);
    }
    let path = PathBuf::from(path);
    if !path.is_absolute()
        || !path.is_file()
        || cfg!(windows)
            && !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    {
        return Err(tr("ffmpeg.fullPath").into());
    }
    path.canonicalize().map_err(|e| e.to_string())
}

fn ffmpeg_encoders(path: &Path) -> Result<String, String> {
    let mut child = ffmpeg(path)
        .args(["-hide_banner", "-encoders"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| message("ffmpeg.startFailed", &[("error", &e)]))?;
    let stdout = child.stdout.take().ok_or(tr("ffmpeg.cannotRead"))?;
    let output = std::thread::spawn(move || {
        let mut text = String::new();
        stdout
            .take(1_000_000)
            .read_to_string(&mut text)
            .map(|_| text)
    });
    let started = Instant::now();
    let result = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Err(e) => break Err(e.to_string()),
            _ => {}
        }
        if started.elapsed() > Duration::from_secs(10) {
            break Err(tr("ffmpeg.timeout").into());
        }
        std::thread::sleep(Duration::from_millis(25));
    };
    let status = match result {
        Ok(status) => status,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
    };
    if !status.success() {
        return Err(tr("ffmpeg.invalid").into());
    }
    output
        .join()
        .map_err(|_| tr("ffmpeg.cannotRead"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn pick_ffmpeg(app: tauri::AppHandle) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .set_title(tr("ffmpeg.choose"))
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = file.into_path().map_err(|e| e.to_string())?;
        Ok(Some(
            resolve_ffmpeg(&app, Some(path.to_string_lossy().into_owned()))?
                .to_string_lossy()
                .into_owned(),
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn check_ffmpeg(app: tauri::AppHandle, path: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let encoders = ffmpeg_encoders(&resolve_ffmpeg(&app, path)?)?;
        if !encoders.contains("libx264 ") {
            return Err(tr("ffmpeg.noH264").into());
        }
        Ok(if encoders.contains(" aac ") {
            tr("ffmpeg.ready")
        } else {
            tr("ffmpeg.noAudio")
        }
        .into())
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(crate) fn require_encoders(path: &Path, sound: bool) -> Result<(), String> {
    let encoders = ffmpeg_encoders(path)?;
    if !encoders.contains("libx264 ") || sound && !encoders.contains(" aac ") {
        return Err(tr("ffmpeg.missingEncoder").into());
    }
    Ok(())
}

struct Writer {
    pipe: Option<ChildStdin>,
    assets: Vec<PathBuf>,
    audio_written: usize,
    frames: u32,
}
impl Writer {
    fn asset(&mut self, path: PathBuf, bytes: &[u8]) -> Result<(), String> {
        fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
        let mut f = File::create_new(&path).map_err(|e| e.to_string())?;
        self.assets.push(path);
        f.write_all(bytes).map_err(|e| e.to_string())
    }
}
struct Export {
    id: String,
    settings: VideoSettings,
    ffmpeg_path: PathBuf,
    target: PathBuf,
    premiere: Option<premiere::Sequence>,
    audio_lengths: Vec<u32>,
    dir: PathBuf,
    child: Mutex<Option<Child>>,
    writer: Mutex<Writer>,
    cancelled: AtomicBool,
}

impl Export {
    fn new(target: PathBuf, settings: VideoSettings, ffmpeg_path: PathBuf) -> Result<Self, String> {
        Self::prepare(target, settings, ffmpeg_path, None)
    }

    fn prepare(
        target: PathBuf,
        settings: VideoSettings,
        ffmpeg_path: PathBuf,
        premiere: Option<premiere::Sequence>,
    ) -> Result<Self, String> {
        settings.validate()?;
        let audio_lengths = match &premiere {
            Some(sequence) => sequence.audio_lengths(&settings)?,
            None if settings.sound => vec![settings.frames],
            None => vec![],
        };
        let parent = target.parent().ok_or(tr("video.invalidDirectory"))?;
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let (id, dir) = loop {
            let id = format!(
                "{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            );
            let dir = parent.join(format!(".plymotion-export-{id}"));
            match fs::create_dir(&dir) {
                Ok(()) => break (id, dir),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(message("video.tempFailed", &[("error", &e)])),
            }
        };
        Ok(Self {
            id,
            settings,
            ffmpeg_path,
            target,
            premiere,
            audio_lengths,
            dir,
            child: Mutex::new(None),
            writer: Mutex::new(Writer {
                pipe: None,
                assets: vec![],
                audio_written: 0,
                frames: 0,
            }),
            cancelled: AtomicBool::new(false),
        })
    }

    fn check_cancelled(&self) -> Result<(), String> {
        if self.cancelled.load(Ordering::SeqCst) {
            Err(tr("video.cancelled").into())
        } else {
            Ok(())
        }
    }

    fn encoder(&self) -> Result<ChildStdin, String> {
        let mut slot = self.child.lock().unwrap();
        self.check_cancelled()?;
        let s = &self.settings;
        let mut cmd = ffmpeg(&self.ffmpeg_path);
        cmd.args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-y",
            "-f",
            "image2pipe",
            "-framerate",
        ])
        .arg(s.fps.to_string())
        .args(["-vcodec", "png", "-i", "pipe:0"]);
        if s.sound {
            let audio = self.dir.join("audio.wav");
            if !audio.is_file() {
                return Err(tr("video.noAudioTrack").into());
            }
            // The default AAC two-loop search can stall on a brief move sound
            // surrounded by silence, including ranges that end on a held board.
            cmd.arg("-i").arg(audio).args([
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
                "-c:a",
                "aac",
                "-aac_coder",
                "fast",
                "-b:a",
                "192k",
            ]);
        } else {
            cmd.arg("-an");
        }
        cmd.args([
            "-c:v", "libx264", "-preset", "medium", "-pix_fmt", "yuv420p", "-r",
        ])
        .arg(s.fps.to_string())
        .arg("-frames:v")
        .arg(s.frames.to_string());
        if s.bitrate == 0 {
            cmd.arg("-crf").arg(s.crf.to_string());
        } else {
            cmd.arg("-b:v").arg(format!("{}k", s.bitrate));
        }
        cmd.args(["-movflags", "+faststart"])
            .arg(self.dir.join("video.mp4"))
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(File::create(self.dir.join("ffmpeg.log")).map_err(|e| e.to_string())?);
        let mut child = cmd
            .spawn()
            .map_err(|e| message("ffmpeg.startFailed", &[("error", &e)]))?;
        let pipe = child.stdin.take().ok_or(tr("video.pipeFailed"))?;
        *slot = Some(child);
        Ok(pipe)
    }

    fn write(&self, kind: &str, bytes: &[u8]) -> Result<(), String> {
        self.check_cancelled()?;
        let mut writer = self.writer.lock().unwrap();
        self.check_cancelled()?;
        let native = self.premiere.as_ref().is_some_and(|s| s.native);
        if native && (kind.starts_with("png/") || kind == "manifest") {
            let path = premiere::layer_path(
                kind,
                bytes,
                &self.settings,
                &self.dir,
                &writer.assets,
                self.audio_lengths.len(),
            )?;
            return writer.asset(path, bytes);
        }
        let stem = native && kind.starts_with("stem/");
        if kind == "audio" || stem {
            let index = if stem {
                let id = kind[5..]
                    .parse::<usize>()
                    .map_err(|_| tr("video.invalidPcm"))?;
                if id == 0 || id != writer.audio_written {
                    return Err(tr("video.invalidPcm").into());
                }
                id - 1
            } else {
                writer.audio_written
            };
            let frames = *self
                .audio_lengths
                .get(index)
                .ok_or(tr("video.invalidPcm"))?;
            let samples = (u64::from(frames) * 48_000).div_ceil(u64::from(self.settings.fps));
            let channels = match bytes.get(20..24) {
                Some([1, 0, 1, 0]) => 1_u32,
                Some([1, 0, 2, 0]) => 2_u32,
                _ => return Err(tr("video.unsupportedChannels").into()),
            };
            let size = samples * u64::from(channels) * 2;
            if (self.premiere.is_some() && channels != 2)
                || writer.frames != 0
                || bytes.len() as u64 != 44 + size
                || bytes.get(..4) != Some(b"RIFF")
                || bytes.get(8..12) != Some(b"WAVE")
                || bytes.get(12..16) != Some(b"fmt ")
                || bytes.get(16..20) != Some(&16u32.to_le_bytes())
                || bytes.get(28..32) != Some(&(96_000 * channels).to_le_bytes())
                || bytes.get(32..34) != Some(&(2 * channels as u16).to_le_bytes())
                || bytes.get(40..44) != Some(&(size as u32).to_le_bytes())
                || bytes.get(24..28) != Some(&48_000u32.to_le_bytes())
                || bytes.get(34..36) != Some(&16u16.to_le_bytes())
                || bytes.get(36..40) != Some(b"data")
            {
                return Err(tr("video.invalidPcm").into());
            }
            if stem {
                return writer.asset(
                    self.dir.join(format!("Media/Audio/{}.wav", index + 1)),
                    bytes,
                );
            }
            let filename = if self.premiere.is_some() {
                premiere::wav(index)
            } else {
                "audio.wav".into()
            };
            fs::write(self.dir.join(filename), bytes).map_err(|e| e.to_string())?;
            writer.audio_written += 1;
            return Ok(());
        }
        if kind != "frame"
            || bytes.len() < 33
            || bytes.len() > 40_000_000
            || bytes[..8] != *b"\x89PNG\r\n\x1a\n"
            || &bytes[12..16] != b"IHDR"
            || bytes[16..20] != self.settings.width.to_be_bytes()
            || bytes[20..24] != self.settings.height.to_be_bytes()
            || writer.frames >= self.settings.frames
        {
            return Err(tr("video.invalidFrames").into());
        }
        if writer.audio_written != self.audio_lengths.len() {
            return Err(tr("video.noAudioTrack").into());
        }
        if writer.pipe.is_none() {
            writer.pipe = Some(self.encoder()?);
        }
        writer
            .pipe
            .as_mut()
            .unwrap()
            .write_all(bytes)
            .map_err(|e| message("video.interrupted", &[("error", &e), ("log", &self.log())]))?;
        writer.frames += 1;
        Ok(())
    }

    fn log(&self) -> String {
        fs::read_to_string(self.dir.join("ffmpeg.log"))
            .unwrap_or_default()
            .chars()
            .rev()
            .take(2000)
            .collect::<String>()
            .chars()
            .rev()
            .collect()
    }

    fn finish(&self) -> Result<String, String> {
        {
            let mut writer = self.writer.lock().unwrap();
            if writer.frames != self.settings.frames {
                return Err(tr("video.incomplete").into());
            }
            writer.pipe.take();
        }
        let started = Instant::now();
        loop {
            self.check_cancelled()?;
            let mut child = self.child.lock().unwrap();
            let status = child
                .as_mut()
                .ok_or(tr("video.notStarted"))?
                .try_wait()
                .map_err(|e| e.to_string())?;
            if let Some(status) = status {
                if !status.success() {
                    return Err(message("ffmpeg.encodingFailed", &[("log", &self.log())]));
                }
                self.check_cancelled()?;
                if let Some(sequence) = &self.premiere {
                    let entry = if sequence.native {
                        crate::premiere_bridge::MANIFEST
                    } else {
                        premiere::XML
                    };
                    if sequence.native && !self.dir.join(entry).is_file() {
                        return Err(tr("video.incomplete").into());
                    }
                    let xml = sequence.xml(&self.settings, &self.target)?;
                    fs::write(self.dir.join(premiere::XML), xml).map_err(|e| e.to_string())?;
                    if sequence.script {
                        fs::write(
                            self.dir.join(premiere::SCRIPT),
                            include_bytes!("../scripts/PlyMotion.jsx"),
                        )
                        .map_err(|e| e.to_string())?;
                    }
                    fs::remove_file(self.dir.join("ffmpeg.log")).map_err(|e| e.to_string())?;
                    self.check_cancelled()?;
                    // Publish the complete directory together. Do not merge
                    // files into an existing project on a repeated export.
                    if self.target.try_exists().map_err(|e| e.to_string())? {
                        return Err(tr("premiere.exists").into());
                    }
                    fs::rename(&self.dir, &self.target)
                        .map_err(|e| message("video.saveFailed", &[("error", &e)]))?;
                    return Ok(self.target.join(entry).to_string_lossy().into_owned());
                }
                // Only a completely encoded file replaces the chosen destination.
                fs::rename(self.dir.join("video.mp4"), &self.target)
                    .map_err(|e| message("video.saveFailed", &[("error", &e)]))?;
                return Ok(self.target.to_string_lossy().into_owned());
            }
            drop(child);
            if started.elapsed() > Duration::from_secs(600) {
                self.cancel();
                return Err(tr("video.timeout").into());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    fn cancel(&self) {
        let mut slot = self.child.lock().unwrap();
        self.cancelled.store(true, Ordering::SeqCst);
        if let Some(child) = slot.as_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for Export {
    fn drop(&mut self) {
        self.cancel();
        self.writer.lock().unwrap().pipe.take();
        self.child.lock().unwrap().take();
        if self.premiere.as_ref().is_some_and(|s| s.native) && self.dir.is_dir() {
            let writer = self.writer.lock().unwrap();
            for f in &writer.assets {
                let _ = fs::remove_file(f);
            }
            for category in premiere::CATEGORIES {
                let _ = fs::remove_dir(self.dir.join("Media").join(category));
            }
            let _ = fs::remove_dir(self.dir.join("Media"));
        }
        if self.premiere.is_some() {
            for index in 0..self.audio_lengths.len() {
                let _ = fs::remove_file(self.dir.join(premiere::wav(index)));
            }
            let _ = fs::remove_file(self.dir.join(premiere::XML));
            let _ = fs::remove_file(self.dir.join(premiere::SCRIPT));
        }
        for name in ["video.mp4", "audio.wav", "ffmpeg.log"] {
            let _ = fs::remove_file(self.dir.join(name));
        }
        let _ = fs::remove_dir(&self.dir);
    }
}

#[derive(Default)]
enum ExportSlot {
    #[default]
    Idle,
    Preparing,
    Running(Arc<Export>),
    Closed,
}

#[derive(Clone, Default)]
pub struct VideoState(Arc<Mutex<ExportSlot>>);
impl VideoState {
    fn start(
        &self,
        prepare: impl FnOnce() -> Result<Option<Export>, String>,
    ) -> Result<Option<String>, String> {
        {
            let mut slot = self.0.lock().unwrap();
            match *slot {
                ExportSlot::Closed => return Err(tr("app.closing").into()),
                ExportSlot::Idle => *slot = ExportSlot::Preparing,
                _ => return Err(tr("video.busy").into()),
            }
        }
        // The native picker can stay open indefinitely. Shutdown must never wait
        // for it, and a late picker result must not restart an export.
        let result = prepare();
        let mut slot = self.0.lock().unwrap();
        if matches!(*slot, ExportSlot::Closed) {
            return Err(tr("app.closing").into());
        }
        *slot = ExportSlot::Idle;
        let Some(job) = result? else {
            return Ok(None);
        };
        let id = job.id.clone();
        *slot = ExportSlot::Running(Arc::new(job));
        Ok(Some(id))
    }

    fn get(&self, id: &str) -> Result<Arc<Export>, String> {
        match &*self.0.lock().unwrap() {
            ExportSlot::Running(job) if job.id == id => Ok(job.clone()),
            _ => Err(tr("video.finished").into()),
        }
    }
    fn remove(&self, id: &str) {
        let mut slot = self.0.lock().unwrap();
        if matches!(&*slot, ExportSlot::Running(job) if job.id == id) {
            *slot = ExportSlot::Idle;
        }
    }
    pub fn shutdown(&self) {
        let slot = std::mem::replace(&mut *self.0.lock().unwrap(), ExportSlot::Closed);
        if let ExportSlot::Running(job) = slot {
            job.cancel();
        }
    }
}

#[tauri::command]
pub async fn start_video_export(
    app: tauri::AppHandle,
    state: tauri::State<'_, VideoState>,
    settings: VideoSettings,
    path: Option<String>,
    premiere: Option<premiere::Sequence>,
) -> Result<Option<String>, String> {
    settings.validate()?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.start(|| {
            let ffmpeg_path = resolve_ffmpeg(&app, path)?;
            require_encoders(&ffmpeg_path, settings.sound)?;
            if let Some(sequence) = premiere {
                let Some(folder) = app
                    .dialog()
                    .file()
                    .set_title(tr("premiere.folder"))
                    .blocking_pick_folder()
                else {
                    return Ok(None);
                };
                let parent = folder.into_path().map_err(|e| e.to_string())?;
                let target = sequence.destination(&parent)?;
                return Export::prepare(target, settings, ffmpeg_path, Some(sequence)).map(Some);
            }
            let Some(file) = app
                .dialog()
                .file()
                .add_filter(tr("video.filter"), &["mp4"])
                .set_file_name(tr("video.defaultFilename"))
                .blocking_save_file()
            else {
                return Ok(None);
            };
            let mut target = file.into_path().map_err(|e| e.to_string())?;
            if target.extension().is_none() {
                target.set_extension("mp4");
            }
            if !target
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("mp4"))
            {
                return Err(tr("video.extension").into());
            }
            Export::new(target, settings, ffmpeg_path).map(Some)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn write_video_data(
    request: tauri::ipc::Request<'_>,
    state: tauri::State<'_, VideoState>,
) -> Result<(), String> {
    let id = request
        .headers()
        .get("x-export-id")
        .and_then(|v| v.to_str().ok())
        .ok_or(tr("video.noTaskId"))?;
    let kind = request
        .headers()
        .get("x-export-kind")
        .and_then(|v| v.to_str().ok())
        .ok_or(tr("video.noDataType"))?
        .to_owned();
    let job = state.get(id)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(tr("video.binaryRequired").into());
    };
    // A ten-minute 48 kHz stereo WAV can exceed the frame IPC budget.
    let limit = if kind == "audio" || kind.starts_with("stem/") {
        44 + (600 * 48_000 + 2_000) * 4
    } else {
        60_000_000
    };
    if bytes.len() > limit {
        return Err(tr("video.chunkLimit").into());
    }
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || job.write(&kind, &bytes))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn finish_video_export(
    state: tauri::State<'_, VideoState>,
    bridge: tauri::State<'_, crate::premiere_bridge::Bridge>,
    id: String,
) -> Result<String, String> {
    let bridge = bridge.inner().clone();
    let job = state.get(&id)?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = job.finish();
        if result.is_ok() && job.premiere.as_ref().is_some_and(|s| s.native) {
            bridge.remember(&job.target);
        }
        state.remove(&id);
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn cancel_video_export(
    state: tauri::State<'_, VideoState>,
    id: String,
) -> Result<(), String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Ok(job) = state.get(&id) {
            job.cancel();
            state.remove(&id);
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(all(windows, target_arch = "x86_64"))]
    #[test]
    fn native_layers_are_published_together_with_the_xml_fallback() {
        let dir = std::env::temp_dir().join(format!("plymotion-layers-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let ffmpeg = components::materialize(&dir).unwrap();
        let target = dir.join("Chess");
        let prepare = || {
            let seq=serde_json::from_value(serde_json::json!({
                "name":"Chess","native":true,"script":false,"video":[{"name":"Move","start":0}],"beats":[],
                "audio":[{"name":"Board","clips":[{"name":"Move","start":0,"end":1}]}]
            })).unwrap();
            Export::prepare(
                target.clone(),
                VideoSettings {
                    width: 512,
                    height: 512,
                    fps: 30,
                    frames: 1,
                    crf: 20,
                    bitrate: 0,
                    sound: false,
                },
                ffmpeg.clone(),
                Some(seq),
            )
            .unwrap()
        };
        let png = include_bytes!("../icons/icon.png");
        let job = prepare();
        let staging = job.dir.clone();
        assert!(job.write("png/../1", png).is_err());
        assert!(job.write("png/Board/1/2", png).is_err());
        assert!(job.write("png/Audio/1", png).is_err());
        job.write("png/Board/1", png).unwrap();
        assert!(job.write("png/Board/1", png).is_err());
        job.cancel();
        drop(job);
        assert!(!staging.exists() && !target.exists());

        let job = prepare();
        let mut wav =
            b"RIFF....WAVEfmt \x10\0\0\0\x01\0\x02\0\x80\xbb\0\0\0\xee\x02\0\x04\0\x10\0data...."
                .to_vec();
        wav[4..8].copy_from_slice(&6436u32.to_le_bytes());
        wav[40..44].copy_from_slice(&6400u32.to_le_bytes());
        wav.resize(6444, 0);
        assert!(job.write("stem/1", &wav).is_err());
        job.write("audio", &wav).unwrap();
        job.write("stem/1", &wav).unwrap();
        job.write("png/Board/1", png).unwrap();
        job.write("frame", png).unwrap();
        let mut doc = serde_json::json!({"version":1,"width":512,"height":512,"fps":30,"frames":1,
            "clips":[{"file":"../elsewhere.png"}],"audio":[{"clips":[{"file":"Media/Audio/1.wav"}]}]});
        assert!(job.write("manifest", doc.to_string().as_bytes()).is_err());
        doc["clips"][0]["file"] = "Media/Board/1.png".into();
        job.write("manifest", doc.to_string().as_bytes()).unwrap();
        assert!(!target.exists());
        assert_eq!(
            PathBuf::from(job.finish().unwrap()),
            target.join(crate::premiere_bridge::MANIFEST)
        );
        drop(job);
        for f in [
            "PlyMotion.json",
            "PlyMotion.xml",
            "video.mp4",
            "Media/Board/1.png",
            "Media/Audio/1.wav",
        ] {
            assert!(target.join(f).is_file(), "{f}");
        }
        assert!(!target.join("PlyMotion.prproj").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(all(windows, target_arch = "x86_64"))]
    #[test]
    fn premiere_package_links_final_media_and_cleans_cancelled_exports() {
        let keep_sample = std::env::var_os("PLYMOTION_KEEP_PREMIERE_SAMPLE").is_some();
        let root = if keep_sample {
            std::env::current_dir().unwrap().join("artifacts")
        } else {
            std::env::temp_dir()
        };
        let dir = root.join(format!("plymotion-pr-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let ffmpeg = components::materialize(&dir).unwrap();
        let s = VideoSettings {
            width: 512,
            height: 512,
            fps: 30,
            frames: 60,
            crf: 20,
            bitrate: 0,
            sound: false,
        };
        let sequence = || {
            serde_json::from_value::<premiere::Sequence>(serde_json::json!({
            "name": "棋局 & test #1", "script": true,
            "video":[{"start":0,"name":"1. e4"},{"start":30,"name":"1... e5"}],
            "beats":[{"start":5,"name":"Beat <1>"}],
            "audio":[{"name":"SFX","clips":[{"start":10,"end":25,"name":"Move A"},{"start":30,"end":45,"name":"Move B"}]},
                {"name":"Audio","clips":[{"start":20,"end":35,"name":"Extra"}]}]
        })).unwrap()
        };
        let target = sequence().destination(&dir).unwrap();
        let prepare = || {
            Export::prepare(target.clone(), s.clone(), ffmpeg.clone(), Some(sequence())).unwrap()
        };
        let size = 15u32 * (48_000 / 30) * 4;
        let mut wav =
            b"RIFF....WAVEfmt \x10\0\0\0\x01\0\x02\0\x80\xbb\0\0\0\xee\x02\0\x04\0\x10\0data...."
                .to_vec();
        wav[4..8].copy_from_slice(&(size + 36).to_le_bytes());
        wav[40..44].copy_from_slice(&size.to_le_bytes());
        wav.resize(size as usize + 44, 0);
        let job = prepare();
        let temp = job.dir.clone();
        job.write("audio", &wav).unwrap();
        assert!(
            job.write("frame", include_bytes!("../icons/icon.png"))
                .is_err()
        );
        job.cancel();
        drop(job);
        assert!(!temp.exists() && !target.exists());
        let job = prepare();
        assert!(job.write("audio", &wav[0..44]).is_err());
        for _ in 0..3 {
            job.write("audio", &wav).unwrap();
        }
        assert!(job.write("audio", &wav).is_err());
        for _ in 0..s.frames {
            job.write("frame", include_bytes!("../icons/icon.png"))
                .unwrap();
        }
        let path = PathBuf::from(job.finish().unwrap());
        drop(job);
        assert_eq!(path, target.join(premiere::XML));
        assert_ne!(sequence().destination(&dir).unwrap(), target);
        let xml = fs::read_to_string(&path).unwrap();
        assert!(
            xml.contains("棋局 &amp; test #1")
                && xml.contains("%E6%A3%8B%E5%B1%80%20&amp;%20test%20%231")
        );
        assert!(xml.contains("<name>Beat &lt;1&gt;</name><in>5</in>"));
        assert!(xml.contains("<start>30</start><end>60</end><in>30</in><out>60</out>"));
        assert_eq!(xml.matches("<pathurl>").count(), 4);
        assert_eq!(xml.matches("<clipitem ").count(), 8);
        assert_eq!(xml.matches("premiereTrackType=").count(), 4);
        assert!(!xml.contains(".plymotion-export-"));
        assert!(target.join("video.mp4").is_file());
        assert_eq!(
            fs::read(target.join(premiere::SCRIPT)).unwrap(),
            include_bytes!("../scripts/PlyMotion.jsx")
        );
        for i in 0..3 {
            assert_eq!(fs::read(target.join(premiere::wav(i))).unwrap(), wav);
        }
        fs::remove_file(ffmpeg).unwrap();
        if keep_sample {
            println!("{}", path.display());
            return;
        }
        for file in fs::read_dir(&target).unwrap() {
            fs::remove_file(file.unwrap().path()).unwrap();
        }
        fs::remove_dir(target).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[cfg(all(windows, target_arch = "x86_64"))]
    #[test]
    fn embedded_encoder_exports_real_mp4_with_and_without_audio() {
        let dir = std::env::temp_dir().join(format!("plymotion-内置导出-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let ffmpeg = components::materialize(&dir).unwrap();
        fs::write(&ffmpeg, b"broken cache").unwrap();
        assert_eq!(components::materialize(&dir).unwrap(), ffmpeg);
        require_encoders(&ffmpeg, true).unwrap();
        for channels in [0_u32, 1, 2] {
            let sound = channels > 0;
            let frames = 90;
            let settings = VideoSettings {
                width: 512,
                height: 512,
                fps: 30,
                frames,
                crf: 20,
                bitrate: 0,
                sound,
            };
            let path = dir.join("test.mp4");
            let job = Export::new(path.clone(), settings, ffmpeg.clone()).unwrap();
            if sound {
                let size = frames * (48_000 / 30) * 2 * channels;
                let mut wav = b"RIFF....WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\xbb\0\0\0\x77\x01\0\x02\0\x10\0data....".to_vec();
                wav[22] = channels as u8;
                wav[28..32].copy_from_slice(&(96_000 * channels).to_le_bytes());
                wav[32] = (2 * channels) as u8;
                wav[4..8].copy_from_slice(&(size + 36).to_le_bytes());
                wav[40..44].copy_from_slice(&size.to_le_bytes());
                wav.resize(size as usize + 44, 0);
                for i in 0..2400 {
                    let v = (18_000.0 * (i as f64 * 0.08).sin() * (1.0 - i as f64 / 2400.0)) as i16;
                    let pos = 44 + (14_400 + i) * 2;
                    wav[pos..pos + 2].copy_from_slice(&v.to_le_bytes());
                }
                job.write("audio", &wav).unwrap();
            }
            for _ in 0..frames {
                job.write("frame", include_bytes!("../icons/icon.png"))
                    .unwrap();
            }
            job.finish().unwrap();
            drop(job);
            let bytes = fs::read(&path).unwrap();
            assert!(bytes.windows(4).any(|x| x == b"avc1"));
            assert_eq!(bytes.windows(4).any(|x| x == b"mp4a"), sound);
            let header = bytes.windows(4).position(|x| x == b"mvhd").unwrap();
            let clock = &bytes[header + 16..header + 24];
            let timescale = u32::from_be_bytes(clock[..4].try_into().unwrap());
            let duration = u32::from_be_bytes(clock[4..].try_into().unwrap());
            assert_eq!(duration, timescale * 3);
            fs::remove_file(path).unwrap();
        }
        fs::remove_file(ffmpeg).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn shutdown_does_not_wait_for_the_picker_or_accept_a_late_export() {
        let state = VideoState::default();
        assert!(state.start(|| Err("no encoder".into())).is_err());
        assert_eq!(state.start(|| Ok(None)), Ok(None));
        let result = state.start(|| {
            assert!(state.0.try_lock().is_ok());
            assert!(state.start(|| panic!("second picker")).is_err());
            state.shutdown();
            Ok(None)
        });
        assert!(result.is_err());
        state.shutdown();
        assert!(state.start(|| panic!("picker after exit")).is_err());
    }

    #[test]
    fn shutdown_cancels_an_export_even_when_a_writer_still_holds_it() {
        let state = VideoState::default();
        let settings = VideoSettings {
            width: 512,
            height: 512,
            fps: 30,
            frames: 1,
            crf: 20,
            bitrate: 0,
            sound: false,
        };
        let target = std::env::temp_dir().join("plymotion-shutdown-test.mp4");
        let id = state
            .start(|| Export::new(target, settings, "ffmpeg".into()).map(Some))
            .unwrap()
            .unwrap();
        let writer = state.get(&id).unwrap();
        let dir = writer.dir.clone();
        state.shutdown();
        assert!(writer.check_cancelled().is_err());
        assert!(state.get(&id).is_err());
        drop(writer);
        assert!(!dir.exists());
    }
}
