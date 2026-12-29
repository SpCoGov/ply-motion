// Each family is one picker entry. Keep aliases so localised and English
// searches find the same font without loading font files into the webview.
#[tauri::command]
pub async fn system_fonts() -> Result<Vec<Vec<String>>, String> {
    tauri::async_runtime::spawn_blocking(families)
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(windows)]
fn families() -> Result<Vec<Vec<String>>, String> {
    use std::collections::BTreeSet;
    use windows::{
        Win32::Graphics::DirectWrite::{
            DWRITE_FACTORY_TYPE_SHARED, DWRITE_FONT_PROPERTY_ID_FAMILY_NAME,
            DWRITE_FONT_PROPERTY_ID_WIN32_FAMILY_NAME, DWriteCreateFactory, IDWriteFactory3,
            IDWriteLocalizedStrings,
        },
        core::{BOOL, w},
    };

    fn names(strings: IDWriteLocalizedStrings) -> Vec<String> {
        let mut aliases = Vec::new();
        let mut preferred = 0;
        // DirectWrite returns complete family names, including those longer
        // than LOGFONTW's 31 usable UTF-16 characters.
        unsafe {
            let preferred_locale = match crate::i18n::locale() {
                "zh-CN" => w!("zh-cn"),
                "zh-TW" => w!("zh-tw"),
                "ja" => w!("ja-jp"),
                "ko" => w!("ko-kr"),
                _ => w!("en-us"),
            };
            for locale in [preferred_locale, w!("en-us")] {
                let mut index = 0;
                let mut found = BOOL::default();
                if strings
                    .FindLocaleName(locale, &mut index, &mut found)
                    .is_ok()
                    && found.as_bool()
                {
                    preferred = index;
                    break;
                }
            }
            for index in 0..strings.GetCount() {
                let Ok(len) = strings.GetStringLength(index) else {
                    continue;
                };
                if len == 0 || len > 256 {
                    continue;
                }
                // GetString includes a trailing NUL which GetStringLength excludes.
                let mut buf = vec![0; len as usize + 1];
                if strings.GetString(index, &mut buf).is_err() {
                    continue;
                }
                let name = String::from_utf16_lossy(&buf[..len as usize])
                    .trim()
                    .to_owned();
                if !name.is_empty() && !name.starts_with('@') && !aliases.contains(&name) {
                    if index == preferred {
                        aliases.insert(0, name);
                    } else {
                        aliases.push(name);
                    }
                }
            }
        }
        aliases
    }

    // Create, use and release the interfaces on the same worker thread.
    unsafe {
        let factory: IDWriteFactory3 =
            DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED).map_err(|e| e.to_string())?;
        let set = factory.GetSystemFontSet().map_err(|e| e.to_string())?;
        let mut result = BTreeSet::new();
        for index in 0..set.GetFontCount() {
            // Some faces, such as Arial Black, also have their own Windows
            // family name. Read both from the cached system font set.
            for property in [
                DWRITE_FONT_PROPERTY_ID_FAMILY_NAME,
                DWRITE_FONT_PROPERTY_ID_WIN32_FAMILY_NAME,
            ] {
                let mut strings = None;
                let mut found = BOOL::default();
                if set
                    .GetPropertyValues3(index, property, &mut found, &mut strings)
                    .is_err()
                    || !found.as_bool()
                {
                    continue;
                }
                if let Some(strings) = strings {
                    let family = names(strings);
                    if !family.is_empty() {
                        result.insert(family);
                    }
                }
            }
        }
        Ok(result.into_iter().collect())
    }
}

#[cfg(not(windows))]
fn families() -> Result<Vec<Vec<String>>, String> {
    Ok(Vec::new())
}
