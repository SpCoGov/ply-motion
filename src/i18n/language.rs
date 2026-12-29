pub(super) fn resolve(tag: &str) -> &'static str {
    let normalized = tag.trim().to_ascii_lowercase();
    let mut parts = normalized.split(['-', '_']);
    match parts.next() {
        Some("zh") => {
            let mut traditional = false;
            for part in parts {
                match part {
                    "hant" | "cht" => return "zh-TW",
                    "hans" | "chs" => return "zh-CN",
                    "tw" | "hk" | "mo" => traditional = true,
                    _ if part.len() == 1 => break,
                    _ => {}
                }
            }
            if traditional { "zh-TW" } else { "zh-CN" }
        }
        Some("ja") => "ja",
        Some("ko") => "ko",
        _ => "en",
    }
}

// WebView2 can report a browser language different from the Windows display language.
#[cfg(windows)]
fn system_locale() -> Option<String> {
    use windows::Win32::Globalization::{GetUserDefaultUILanguage, LCIDToLocaleName};
    let mut tag = [0u16; 85];
    let len = unsafe { LCIDToLocaleName(GetUserDefaultUILanguage().into(), Some(&mut tag), 0) };
    (len > 1).then(|| String::from_utf16_lossy(&tag[..len as usize - 1]))
}

#[cfg(not(windows))]
fn system_locale() -> Option<String> {
    None
}

pub(super) fn detect(fallback: &str) -> &'static str {
    resolve(system_locale().as_deref().unwrap_or(fallback))
}
