#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use crate::i18n::{message, tr};

mod components;
mod engine;
mod fonts;
mod i18n;
mod mcp;
mod premiere_bridge;
mod media;
mod preview;
mod project;
mod video;

const WINDOW_BACKGROUND: tauri::window::Color = tauri::window::Color(27, 27, 27, 255);

fn stop_background_jobs(app: &tauri::AppHandle) {
    use tauri::Manager;
    app.state::<video::VideoState>().shutdown();
    app.state::<engine::EngineState>().stop_all();
    app.state::<mcp::McpState>().stop();
}

// Only after the editor has approved closing. With a broken runtime proxy even
// a successful WM_CLOSE leaves the event loop alive. AppHandle::exit can then
// skip RunEvent::Exit, so stop our child processes and server first.
fn exit_after_dispatch_failure(app: &tauri::AppHandle, error: tauri::Error) {
    eprintln!("{}", message("app.dispatchFailed", &[("error", &error)]));
    stop_background_jobs(app);
    app.exit(0);
}

#[cfg(windows)]
fn protect_event_dispatcher() {
    use windows::{
        Win32::{
            Foundation::{HWND, LPARAM, LRESULT, WPARAM},
            System::Threading::GetCurrentThreadId,
            UI::{
                Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
                WindowsAndMessaging::{EnumThreadWindows, GetClassNameW, WM_CLOSE, WM_NCDESTROY},
            },
        },
        core::BOOL,
    };

    // Tao's zero-size event target has WS_VISIBLE to receive WM_PAINT, so a
    // process-level close can mistake it for the editor while the latter loads.
    // Tao itself uses DestroyWindow on exit, which must pass through as usual.
    unsafe extern "system" fn filter(
        hwnd: HWND,
        msg: u32,
        w: WPARAM,
        l: LPARAM,
        id: usize,
        _: usize,
    ) -> LRESULT {
        if msg == WM_CLOSE {
            return LRESULT(0);
        }
        if msg == WM_NCDESTROY {
            let _ = unsafe { RemoveWindowSubclass(hwnd, Some(filter), id) };
        }
        unsafe { DefSubclassProc(hwnd, msg, w, l) }
    }

    unsafe extern "system" fn install(hwnd: HWND, _: LPARAM) -> BOOL {
        let mut class = [0u16; 64];
        let len = unsafe { GetClassNameW(hwnd, &mut class) } as usize;
        if class[..len]
            .iter()
            .copied()
            .eq("Tao Thread Event Target".encode_utf16())
        {
            if !unsafe { SetWindowSubclass(hwnd, Some(filter), 1, 0) }.as_bool() {
                eprintln!("{}", tr("app.windowProtection"));
            }
        }
        BOOL(1)
    }

    // Only this app's UI thread, before the first WebView pumps window messages.
    let _ = unsafe { EnumThreadWindows(GetCurrentThreadId(), Some(install), LPARAM(0)) };
}

#[cfg(windows)]
fn set_window_icons(hwnd: windows::Win32::Foundation::HWND, scale: f64) {
    use windows::Win32::{
        Foundation::{LPARAM, WPARAM},
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::{
            ICON_BIG, ICON_SMALL, IDI_APPLICATION, IMAGE_ICON, LR_SHARED, LoadImageW, SendMessageW,
            WM_SETICON,
        },
    };

    // tauri-build embeds icon.ico at IDI_APPLICATION (32512). Loading that group
    // directly preserves the 1-bit AND mask used by Task Manager, which Tao
    // 0.35.3 loses when converting the first ICO frame through RGBA.
    let Ok(module) = (unsafe { GetModuleHandleW(None) }) else {
        return;
    };
    for (kind, logical_size) in [(ICON_SMALL, 16.), (ICON_BIG, 32.)] {
        let size = (logical_size * scale).round() as i32;
        // Windows owns the shared handles. Tao retains its original icon.
        let icon = unsafe {
            LoadImageW(
                Some(module.into()),
                IDI_APPLICATION,
                IMAGE_ICON,
                size,
                size,
                LR_SHARED,
            )
        };
        match icon {
            Ok(icon) => unsafe {
                SendMessageW(
                    hwnd,
                    WM_SETICON,
                    Some(WPARAM(kind as usize)),
                    Some(LPARAM(icon.0 as isize)),
                );
            },
            Err(error) => eprintln!(
                "{}",
                message("app.iconFailed", &[("size", &size), ("error", &error)])
            ),
        }
    }
}

#[cfg(windows)]
fn configure_window(window: &tauri::WebviewWindow) {
    use windows::Win32::Graphics::Dwm::{DWMWA_CAPTION_COLOR, DwmSetWindowAttribute};

    // Older Windows versions keep the native dark theme if a custom caption color is unsupported.
    if let Ok(hwnd) = window.hwnd() {
        set_window_icons(hwnd, window.scale_factor().unwrap_or(1.0));
        let tauri::window::Color(r, g, b, _) = WINDOW_BACKGROUND;
        let color = u32::from_le_bytes([r, g, b, 0]);
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_CAPTION_COLOR,
                std::ptr::from_ref(&color).cast(),
                size_of_val(&color) as u32,
            );
        }
    }

    if let Err(error) = window.with_webview(|webview| unsafe {
        let result = webview
            .controller()
            .CoreWebView2()
            .and_then(|core| core.Settings())
            .and_then(|settings| settings.SetAreDefaultContextMenusEnabled(false));
        if let Err(error) = result {
            eprintln!("{}", message("app.defaultMenu", &[("error", &error)]));
        }
    }) {
        eprintln!("{}", message("app.webview", &[("error", &error)]));
    }
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(video::VideoState::default())
        .manage(premiere_bridge::Bridge::default())
        .manage(project::ProjectState::default())
        .manage(engine::EngineState::default())
        .manage(mcp::McpState::default())
        .setup(|app| {
            #[cfg(windows)]
            {
                use tauri::Manager;
                if let Some(main) = app.get_webview_window("main") {
                    configure_window(&main);
                    project::register_file_drop(&main)?;
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            use tauri::Manager;
            #[cfg(windows)]
            if let tauri::WindowEvent::ScaleFactorChanged { scale_factor, .. } = event {
                if let Ok(hwnd) = window.hwnd() {
                    set_window_icons(hwnd, *scale_factor);
                }
            }
            if window.label() != "main" {
                return;
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                if let Some(preview) = window.get_webview_window("preview") {
                    if let Err(error) = preview.close() {
                        exit_after_dispatch_failure(window.app_handle(), error);
                    }
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<project::ProjectState>().needs_confirmation() {
                    api.prevent_close();
                    if let Some(webview) = window.get_webview_window(window.label()) {
                        if let Err(error) =
                            webview.eval("window.dispatchEvent(new Event('plymotion-close'))")
                        {
                            eprintln!("{}", message("app.confirmClose", &[("error", &error)]));
                        }
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            i18n::application_locale,
            fonts::system_fonts,
            mcp::mcp_status,
            mcp::mcp_client_script,
            mcp::set_mcp_enabled,
            mcp::take_mcp_request,
            mcp::complete_mcp_request,
            preview::open_preview,
            preview::close_preview,
            components::component_catalog,
            components::component_progress,
            components::install_component,
            components::uninstall_component,
            components::export_ffmpeg_source,
            engine::pick_engine,
            components::export_stockfish_source,
            engine::start_engine,
            engine::engine_exchange,
            engine::stop_engine,
            project::open_project,
            project::save_project,
            project::export_animation_presets,
            project::snapshots::list_project_snapshots,
            project::snapshots::save_project_draft,
            project::snapshots::read_project_snapshot,
            project::snapshots::remove_project_snapshot,
            project::archive::organize_project_assets,
            project::project_ready,
            project::close_project_window,
            video::pick_ffmpeg,
            video::check_ffmpeg,
            premiere_bridge::premiere_panel_status,
            premiere_bridge::start_premiere,
            premiere_bridge::install_premiere_panel,
            premiere_bridge::send_premiere_project,
            video::start_video_export,
            video::write_video_data,
            video::finish_video_export,
            video::cancel_video_export
        ])
        .build(tauri::generate_context!())
        .unwrap_or_else(|error| panic!("{}", message("app.startFailed", &[("error", &error)])));
    #[cfg(windows)]
    protect_event_dispatcher();
    app.run(|app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            stop_background_jobs(app);
        }
    });
}
