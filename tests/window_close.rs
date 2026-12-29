//! Opt-in Windows smoke test. Build the frontend first, then run
//! cargo test --release --test window_close -- --ignored --test-threads=1
#![cfg(windows)]

#[path = "../src/i18n/language.rs"]
mod language;

use std::{
    process::{Child, Command},
    thread::sleep,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, WPARAM},
        UI::WindowsAndMessaging::{
            FindWindowExW, GetWindowThreadProcessId, IsWindowVisible, PostMessageW,
            SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_CLOSE,
        },
    },
    core::{PCWSTR, w},
};

struct TestApp(Child);

impl Drop for TestApp {
    fn drop(&mut self) {
        if matches!(self.0.try_wait(), Ok(None)) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

fn until<T>(description: &str, mut poll: impl FnMut() -> Option<T>) -> T {
    let start = Instant::now();
    loop {
        if let Some(value) = poll() {
            return value;
        }
        assert!(start.elapsed() < Duration::from_secs(12), "{description}");
        sleep(Duration::from_millis(50));
    }
}

fn owned_by(window: HWND, pid: u32) -> bool {
    let mut owner = 0;
    unsafe { GetWindowThreadProcessId(window, Some(&mut owner)) };
    owner == pid
}

fn find(pid: u32, class: PCWSTR, title: PCWSTR) -> Option<HWND> {
    let mut after = None;
    while let Ok(hwnd) = unsafe { FindWindowExW(None, after, class, title) } {
        if owned_by(hwnd, pid) {
            return Some(hwnd);
        }
        after = Some(hwnd);
    }
    None
}

fn request_close(pid: u32, hwnd: HWND) {
    assert!(owned_by(hwnd, pid));
    unsafe { PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0)) }.unwrap();
}

fn check_window_icons(hwnd: HWND) {
    use windows::{
        Win32::{
            Graphics::Gdi::{BITMAP, GetBitmapBits, GetObjectW, HBITMAP},
            UI::WindowsAndMessaging::{
                GetIconInfo, HICON, ICON_BIG, ICON_SMALL, ICONINFO, WM_GETICON,
            },
        },
        core::Owned,
    };
    fn bitmap(handle: HBITMAP) -> (BITMAP, Vec<u8>) {
        let mut info = BITMAP::default();
        let size = size_of::<BITMAP>() as i32;
        let read = unsafe {
            GetObjectW(
                handle.into(),
                size,
                Some(std::ptr::from_mut(&mut info).cast()),
            )
        };
        assert_eq!(read, size);
        let length = info.bmWidthBytes * info.bmHeight;
        let mut bits = vec![0; length as usize];
        let read = unsafe { GetBitmapBits(handle, length, bits.as_mut_ptr().cast()) };
        assert_eq!(read, length);
        (info, bits)
    }

    for kind in [ICON_SMALL, ICON_BIG] {
        let mut handle = 0;
        let delivered = unsafe {
            SendMessageTimeoutW(
                hwnd,
                WM_GETICON,
                WPARAM(kind as usize),
                LPARAM(0),
                SMTO_ABORTIFHUNG,
                3000,
                Some(&mut handle),
            )
        };
        assert_ne!(delivered.0, 0);
        assert_ne!(handle, 0, "window has no icon of type {kind}");
        let mut info = ICONINFO::default();
        unsafe { GetIconInfo(HICON(handle as _), &mut info) }.unwrap();
        // GetIconInfo creates bitmap copies. The window still owns the HICON.
        let color = unsafe { Owned::new(info.hbmColor) };
        let mask = unsafe { Owned::new(info.hbmMask) };
        let (rgba, pixels) = bitmap(*color);
        let (mono, bits) = bitmap(*mask);
        assert_eq!(rgba.bmBitsPixel, 32);
        assert_eq!(mono.bmBitsPixel, 1);
        let mut transparent = 0;
        let mut mismatches = 0;
        for y in 0..rgba.bmHeight as usize {
            for x in 0..rgba.bmWidth as usize {
                if pixels[y * rgba.bmWidthBytes as usize + x * 4 + 3] == 0 {
                    transparent += 1;
                    if bits[y * mono.bmWidthBytes as usize + x / 8] & (0x80 >> (x % 8)) == 0 {
                        mismatches += 1;
                    }
                }
            }
        }
        eprintln!(
            "{}px icon: {mismatches} mask errors in {transparent} transparent pixels",
            rgba.bmWidth
        );
        assert!(transparent > 0 && transparent < rgba.bmWidth * rgba.bmHeight);
        assert_eq!(mismatches, 0);
    }
}

enum Scenario {
    Normal,
    DuringStartup,
    AfterReady,
}

fn misdirected_close(pid: u32) {
    // Only the disposable child process is targeted, never an existing editor.
    let dispatcher = until("test dispatcher not found", || {
        find(pid, w!("Tao Thread Event Target"), PCWSTR::null())
    });
    assert!(owned_by(dispatcher, pid));
    let delivered = unsafe {
        SendMessageTimeoutW(
            dispatcher,
            WM_CLOSE,
            WPARAM(0),
            LPARAM(0),
            SMTO_ABORTIFHUNG,
            10000,
            None,
        )
    };
    assert_ne!(delivered.0, 0, "message was not delivered");
    assert!(owned_by(dispatcher, pid), "lost the event dispatcher");
}

fn check_shutdown(scenario: Scenario) {
    let profile = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target/window-close-test")
        .join(match scenario {
            Scenario::Normal => "normal",
            Scenario::DuringStartup => "startup",
            Scenario::AfterReady => "ready",
        });
    let mut app = TestApp(
        Command::new(env!("CARGO_BIN_EXE_ply-motion"))
            .env("WEBVIEW2_USER_DATA_FOLDER", profile)
            .spawn()
            .unwrap(),
    );
    let pid = app.0.id();
    if matches!(scenario, Scenario::DuringStartup) {
        misdirected_close(pid);
    }
    let locale = language::detect("en");
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("web/locales")
        .join(format!("{locale}.json"));
    let labels: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let title = windows::core::HSTRING::from(format!(
        "PlyMotion {} - {}",
        env!("CARGO_PKG_VERSION"),
        labels["project.sample"].as_str().unwrap()
    ));
    let main = until(
        "editor did not become visible with the project title",
        || {
            find(pid, PCWSTR::null(), PCWSTR(title.as_ptr()))
                .filter(|hwnd| unsafe { IsWindowVisible(*hwnd).as_bool() })
        },
    );
    if matches!(scenario, Scenario::AfterReady) {
        misdirected_close(pid);
    }
    if matches!(scenario, Scenario::Normal) {
        check_window_icons(main);
    }
    request_close(pid, main);
    let status = until("editor did not exit after close", || {
        app.0.try_wait().unwrap()
    });
    assert!(status.success(), "{status}");
}

#[test]
#[ignore = "launches a desktop window"]
fn window_icons_and_normal_close() {
    check_shutdown(Scenario::Normal);
}

#[test]
#[ignore = "launches a desktop window"]
fn dispatcher_survives_misdirected_close_after_ready() {
    check_shutdown(Scenario::AfterReady);
}

#[test]
#[ignore = "launches a desktop window"]
fn dispatcher_survives_misdirected_close_during_startup() {
    check_shutdown(Scenario::DuringStartup);
}
