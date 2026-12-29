mod language;

use std::collections::HashMap;
use std::fmt::{Display, Write};
use std::sync::{LazyLock, RwLock};
use tauri::Manager;

type Catalog = HashMap<String, String>;
static LOCALE: LazyLock<RwLock<&'static str>> =
    LazyLock::new(|| RwLock::new(language::detect("en")));

fn parse(data: &str) -> Catalog {
    serde_json::from_str(data).expect("invalid locale catalog")
}

fn catalog(name: &str) -> &'static Catalog {
    static EN: LazyLock<Catalog> = LazyLock::new(|| parse(include_str!("locales/en.json")));
    static CN: LazyLock<Catalog> = LazyLock::new(|| parse(include_str!("locales/zh-CN.json")));
    static TW: LazyLock<Catalog> = LazyLock::new(|| parse(include_str!("locales/zh-TW.json")));
    static JA: LazyLock<Catalog> = LazyLock::new(|| parse(include_str!("locales/ja.json")));
    static KO: LazyLock<Catalog> = LazyLock::new(|| parse(include_str!("locales/ko.json")));
    match name {
        "zh-CN" => &CN,
        "zh-TW" => &TW,
        "ja" => &JA,
        "ko" => &KO,
        _ => &EN,
    }
}

fn selected_language(preference: Option<&str>, browser_locale: &str) -> &'static str {
    match preference {
        Some(name @ ("zh-CN" | "zh-TW" | "en" | "ja" | "ko")) => language::resolve(name),
        _ => language::detect(browser_locale),
    }
}

// A reloading preview must never override the user's choice in the main window.
#[tauri::command]
pub fn application_locale(
    window: tauri::WebviewWindow,
    browser_locale: String,
    preference: Option<String>,
) -> &'static str {
    if window.label() == "main" {
        let next = selected_language(preference.as_deref(), &browser_locale);
        *LOCALE.write().unwrap() = next;
        if let Some(preview) = window.get_webview_window("preview") {
            let _ = preview.set_title(tr("preview.windowTitle"));
        }
    }
    locale()
}

pub fn locale() -> &'static str {
    *LOCALE.read().unwrap()
}

pub fn tr(key: &'static str) -> &'static str {
    catalog(locale())
        .get(key)
        .map(String::as_str)
        .unwrap_or(key)
}

// One pass keeps braces in filenames or external error messages literal.
pub fn message(key: &'static str, params: &[(&str, &dyn Display)]) -> String {
    let mut rest = tr(key);
    let mut result = String::with_capacity(rest.len());
    while let Some((prefix, tail)) = rest.split_once('{') {
        let Some((name, after)) = tail.split_once('}') else {
            break;
        };
        result.push_str(prefix);
        if let Some((_, value)) = params.iter().find(|(param, _)| *param == name) {
            let _ = write!(result, "{value}");
        }
        rest = after;
    }
    result.push_str(rest);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_choices_and_system_mode_select_the_matching_catalog() {
        let mut titles = std::collections::HashSet::new();
        for name in ["en", "zh-CN", "ja", "zh-TW", "ko"] {
            let selected = selected_language(Some(name), "de-DE");
            assert_eq!(selected, name);
            assert!(titles.insert(&catalog(selected)["preview.windowTitle"]));
        }
        let detected = language::detect("zh-HK");
        for choice in [None, Some("system"), Some(""), Some("xx")] {
            assert_eq!(selected_language(choice, "zh-HK"), detected);
        }
    }

    #[test]
    fn display_language() {
        for (tag, expected) in [
            ("zh", "zh-CN"),
            ("zh_CN", "zh-CN"),
            ("zh-SG", "zh-CN"),
            ("zh-Hans-HK", "zh-CN"),
            ("zh-Hant-CN", "zh-TW"),
            ("zh-CHS", "zh-CN"),
            ("zh-CHT", "zh-TW"),
            ("ZH_tw", "zh-TW"),
            ("zh-HK", "zh-TW"),
            ("zh-MO", "zh-TW"),
            ("en-GB", "en"),
            ("ja-JP", "ja"),
            ("ko-KR", "ko"),
            ("de-DE", "en"),
            ("", "en"),
        ] {
            assert_eq!(language::resolve(tag), expected, "{tag}");
        }
    }

    #[test]
    fn error_values_are_inserted_once_even_if_they_contain_placeholders() {
        let result = message(
            "video.interrupted",
            &[("error", &"error {log}"), ("log", &"log {error}")],
        );
        assert!(result.contains("error {log}"));
        assert!(result.contains("log {error}"));
    }
}
