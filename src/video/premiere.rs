//! Premiere imports Final Cut Pro 7 XML (xmeml). Keep the document and all
//! referenced files in one directory, with URLs pointing at its final location.
use super::VideoSettings;
use crate::i18n::tr;
use serde::Deserialize;
use std::{
    fmt::Write,
    path::{Path, PathBuf},
};

pub(super) const XML: &str = "PlyMotion.xml";
pub(super) const SCRIPT: &str = "PlyMotion.jsx";
pub(super) const CATEGORIES: [&str; 9] = [
    "Board", "Pieces", "NAG", "Effects", "Marks", "Images", "Text", "Graphics", "Audio",
];

// IPC never provides a local path. Only accept numbered image slots and
// a final timeline whose media references all belong to this export.
pub(super) fn layer_path(
    kind: &str,
    bytes: &[u8],
    settings: &VideoSettings,
    dir: &Path,
    files: &[PathBuf],
    audio_count: usize,
) -> Result<PathBuf, String> {
    let invalid = tr("video.invalidSettings");
    if kind == "manifest" {
        let doc: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| invalid)?;
        let clips = doc["clips"].as_array().ok_or(invalid)?;
        let audio = doc["audio"].as_array().ok_or(invalid)?;
        if doc["version"] != 1
            || doc["frames"] != settings.frames
            || doc["fps"] != settings.fps
            || doc["width"] != settings.width
            || doc["height"] != settings.height
            || clips.is_empty()
        {
            return Err(invalid.into());
        }
        let written: std::collections::HashSet<_> = files
            .iter()
            .map(|p| {
                p.strip_prefix(dir)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/")
            })
            .collect();
        let mut count = 0;
        for track in audio {
            for c in track["clips"].as_array().ok_or(invalid)? {
                count += 1;
                let path = format!("Media/Audio/{count}.wav");
                if c["file"] != path || !written.contains(&path) {
                    return Err(invalid.into());
                }
            }
        }
        if count != audio_count
            || clips.iter().any(|c| {
                !c["file"]
                    .as_str()
                    .is_some_and(|p| p.ends_with(".png") && written.contains(p))
            })
        {
            return Err(invalid.into());
        }
        return Ok(dir.join(crate::premiere_bridge::MANIFEST));
    }
    let mut parts = kind.split('/');
    let (Some("png"), Some(group), Some(number), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(invalid.into());
    };
    let index = number.parse::<u32>().map_err(|_| invalid)?;
    if group == "Audio"
        || !CATEGORIES.contains(&group)
        || index == 0
        || bytes.len() < 33
        || bytes[..8] != *b"\x89PNG\r\n\x1a\n"
        || &bytes[12..16] != b"IHDR"
        || ![16, 20]
            .into_iter()
            .all(|i| (1..=8192).contains(&u32::from_be_bytes(bytes[i..i + 4].try_into().unwrap())))
    {
        return Err(tr("video.invalidFrames").into());
    }
    Ok(dir.join("Media").join(group).join(format!("{index}.png")))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Sequence {
    name: String,
    #[serde(default)]
    pub(super) native: bool,
    pub(super) script: bool,
    video: Vec<Point>,
    beats: Vec<Point>,
    audio: Vec<Track>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Point {
    name: String,
    start: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Track {
    name: String,
    clips: Vec<Clip>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Clip {
    name: String,
    start: u32,
    end: u32,
}

pub(super) fn wav(index: usize) -> String {
    format!("audio-{:04}.wav", index + 1)
}

fn escaped(value: &str) -> String {
    let mut text = String::new();
    for ch in value.chars() {
        match ch {
            '&' => text.push_str("&amp;"),
            '<' => text.push_str("&lt;"),
            '>' => text.push_str("&gt;"),
            '\0'..='\u{1f}' | '\u{fffe}' | '\u{ffff}' => text.push(' '),
            _ => text.push(ch),
        }
    }
    text
}

fn file_url(path: &Path) -> Result<String, String> {
    let url = tauri::Url::from_file_path(path).map_err(|_| tr("video.invalidDirectory"))?;
    Ok(escaped(&url.as_str().replacen(
        "file:///",
        "file://localhost/",
        1,
    )))
}

impl Sequence {
    pub(super) fn destination(&self, parent: &Path) -> Result<PathBuf, String> {
        let name: String = self
            .name
            .chars()
            .take(64)
            .map(|c| {
                if c.is_control() || r#"\/:*?"<>|"#.contains(c) {
                    '_'
                } else {
                    c
                }
            })
            .collect();
        let name = name.trim_matches([' ', '.']);
        let base = if name.is_empty() {
            "PlyMotion".to_owned()
        } else {
            format!("PlyMotion - {name}")
        };
        for number in 1..=9999 {
            let path = if number == 1 {
                parent.join(&base)
            } else {
                parent.join(format!("{base} ({number})"))
            };
            if !path.try_exists().map_err(|e| e.to_string())? {
                return Ok(path);
            }
        }
        Err(tr("video.invalidDirectory").into())
    }

    pub(super) fn audio_lengths(&self, s: &VideoSettings) -> Result<Vec<u32>, String> {
        let valid = !s.sound
            && self.video.first().is_some_and(|p| p.start == 0)
            && self.video.windows(2).all(|p| p[0].start < p[1].start)
            && self
                .video
                .iter()
                .chain(&self.beats)
                .all(|p| p.start < s.frames)
            && self.audio.iter().all(|t| {
                !t.clips.is_empty()
                    && t.clips.iter().all(|c| c.start < c.end && c.end <= s.frames)
                    && t.clips.windows(2).all(|p| p[0].end <= p[1].start)
            });
        if !valid {
            return Err(tr("video.invalidSettings").into());
        }
        Ok(self
            .audio
            .iter()
            .flat_map(|t| t.clips.iter().map(|c| c.end - c.start))
            .collect())
    }

    pub(super) fn xml(&self, s: &VideoSettings, dir: &Path) -> Result<String, String> {
        let frames = s.frames;
        let rate = format!(
            "<rate><timebase>{}</timebase><ntsc>FALSE</ntsc></rate>",
            s.fps
        );
        let picture = format!(
            "<samplecharacteristics>{rate}<width>{}</width><height>{}</height><anamorphic>FALSE</anamorphic><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics>",
            s.width, s.height
        );
        let pcm = "<samplecharacteristics><depth>16</depth><samplerate>48000</samplerate></samplecharacteristics>";
        let timecode = format!(
            "<timecode>{rate}<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>"
        );
        let mut xml = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="5">
<sequence id="sequence-1">
<name>{}</name><duration>{frames}</duration>{rate}{timecode}
<media><video><format>{picture}</format><track>
"#,
            escaped(&self.name)
        );
        let video_url = file_url(&dir.join("video.mp4"))?;
        for (i, cut) in self.video.iter().enumerate() {
            let start = cut.start;
            let end = self.video.get(i + 1).map_or(frames, |next| next.start);
            writeln!(xml, r#"<clipitem id="video-{i}"><name>{}</name><enabled>TRUE</enabled><duration>{frames}</duration>{rate}<start>{start}</start><end>{end}</end><in>{start}</in><out>{end}</out>"#, escaped(&cut.name)).unwrap();
            if i == 0 {
                writeln!(xml, r#"<file id="board"><name>video.mp4</name><pathurl>{video_url}</pathurl>{rate}<duration>{frames}</duration>{timecode}<media><video>{picture}</video></media></file>"#).unwrap();
            } else {
                xml.push_str("<file id=\"board\"/>");
            }
            xml.push_str("</clipitem>\n");
        }
        write!(xml, "</track></video>\n<audio><numOutputChannels>2</numOutputChannels><format>{pcm}</format>\n").unwrap();

        // Premiere's FCP7 interchange represents a stereo track as two linked
        // channel tracks. Both refer to the same two-channel PCM source.
        let mut offset = 0;
        for (t, track) in self.audio.iter().enumerate() {
            for channel in 0..2 {
                let source = channel + 1;
                writeln!(xml, r#"<track currentExplodedTrackIndex="{channel}" totalExplodedTrackCount="2" premiereTrackType="Stereo"><name>{}</name>"#, escaped(&track.name)).unwrap();
                for (i, clip) in track.clips.iter().enumerate() {
                    let index = offset + i;
                    let (start, end) = (clip.start, clip.end);
                    let length = end - start;
                    writeln!(xml, r#"<clipitem id="audio-{index}-{channel}" premiereChannelType="stereo"><name>{}</name><enabled>TRUE</enabled><duration>{length}</duration>{rate}<start>{start}</start><end>{end}</end><in>0</in><out>{length}</out>"#, escaped(&clip.name)).unwrap();
                    if channel == 0 {
                        let path = wav(index);
                        let url = file_url(&dir.join(&path))?;
                        writeln!(xml, r#"<file id="wav-{index}"><name>{path}</name><pathurl>{url}</pathurl>{rate}<duration>{length}</duration>{timecode}<media><audio>{pcm}<channelcount>2</channelcount></audio></media></file>"#).unwrap();
                    } else {
                        write!(xml, r#"<file id="wav-{index}"/>"#).unwrap();
                    }
                    write!(xml, "<sourcetrack><mediatype>audio</mediatype><trackindex>{source}</trackindex></sourcetrack>").unwrap();
                    for pair in 0..2 {
                        write!(xml, "<link><linkclipref>audio-{index}-{pair}</linkclipref><mediatype>audio</mediatype><trackindex>{}</trackindex><clipindex>{}</clipindex><groupindex>1</groupindex></link>", 2 * t + pair + 1, i + 1).unwrap();
                    }
                    xml.push_str("</clipitem>\n");
                }
                writeln!(xml, "<enabled>TRUE</enabled><locked>FALSE</locked><outputchannelindex>{source}</outputchannelindex></track>").unwrap();
            }
            offset += track.clips.len();
        }
        xml.push_str("</audio></media>\n");
        for beat in &self.beats {
            writeln!(
                xml,
                "<marker><name>{}</name><in>{}</in><out>-1</out></marker>",
                escaped(&beat.name),
                beat.start
            )
            .unwrap();
        }
        xml.push_str("</sequence>\n</xmeml>\n");
        Ok(xml)
    }
}
