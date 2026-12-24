//! SkyPlanDL: talk, and a floor plan is built as you speak. This is the app itself: the window, the key, the files, and
//! everything that touches the network. The window's page (src/window) draws the plan and hears the microphone.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(feature = "drive")]
mod drive;
mod files;
mod key;
mod menu;
mod model;
mod models;
mod problems;
mod server;
mod voice;

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use serde_json::json;
use tauri::utils::config::BackgroundThrottlingPolicy;
#[cfg(target_os = "macos")]
use tauri::{RunEvent, TitleBarStyle, utils::config::WindowEffectsConfig, window::{Color, Effect, EffectState}};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// The window has a plan that is not saved.
#[derive(Default)]
struct Unsaved(AtomicBool);

/// Files asked for before the window could show them; `None` once it can.
struct Waiting(Mutex<Option<Vec<files::FileResult>>>);

#[tauri::command]
fn window_document(title: &str, unsaved: bool, window: WebviewWindow, state: State<'_, Unsaved>) {
    state.0.store(unsaved, Ordering::Relaxed);
    drop(window.set_title(title));
    #[cfg(target_os = "macos")]
    place_buttons(&window);
}

/// The window listens now: from here on files are told to it as they are opened.
#[tauri::command]
fn window_ready(waiting: State<'_, Waiting>) -> Option<files::FileResult> {
    waiting.0.lock().unwrap().take().and_then(|mut files| files.pop())
}

fn opened(app: &AppHandle, file: files::FileResult) {
    match app.state::<Waiting>().0.lock().unwrap().as_mut() {
        Some(files) => files.push(file),
        None => drop(app.emit("opened", file)),
    }
}

/// Goes on at once, or once the person has said that the plan may be lost.
fn may_lose(app: &AppHandle, then: impl FnOnce(&AppHandle) + Send + 'static) {
    if !app.state::<Unsaved>().0.load(Ordering::Relaxed) {
        return then(app);
    }
    let question = app
        .dialog()
        .message("Closing the window loses them.")
        .title("The plan has changes that are not saved.")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Close Without Saving".into(), "Keep Open".into()));
    let question = match app.get_webview_window("main") {
        Some(window) => question.parent(&window),
        None => question,
    };
    let app = app.clone();
    question.show(move |yes| {
        if yes {
            then(&app);
        }
    });
}

fn window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    // --demo plays the script, with no microphone and no network; --demo=2 twice as fast.
    let demo = std::env::args().find_map(|argument| match argument.strip_prefix("--demo") {
        Some("") => Some(1.0),
        Some(speed) => speed.strip_prefix('=')?.parse::<f64>().ok(),
        None => None,
    });
    let start = json!({ "demo": demo.is_some(), "demoSpeed": demo.unwrap_or(1.0), "platform": if cfg!(target_os = "macos") { "darwin" } else if cfg!(windows) { "win32" } else { "linux" } });

    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("SkyPlanDL")
        // Shown below, once it is set up.
        .visible(false)
        .inner_size(1280.0, 840.0)
        .min_inner_size(820.0, 560.0)
        .initialization_script(format!("window.skyStart = {start};"))
        // Nothing leads out of the app's own page.
        .on_navigation(|url| url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost"))
        // The plan goes on changing, and the voice speaking, behind other windows.
        .background_throttling(BackgroundThrottlingPolicy::Disabled);
    #[cfg(target_os = "macos")]
    let window = window
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .transparent(true)
        .background_color(Color(0, 0, 0, 0))
        .effects(WindowEffectsConfig { effects: vec![Effect::Sidebar], state: Some(EffectState::FollowsWindowActiveState), ..Default::default() });
    #[cfg(feature = "drive")]
    let window = window.focused(false);
    let window = window.build()?;
    #[cfg(target_os = "macos")]
    window.with_webview(keep_awake)?;
    window.show()?;
    #[cfg(target_os = "macos")]
    place_buttons(&window);
    Ok(window)
}

/// The close, minimise and zoom buttons in line with the others in the bar, which is 52 points high. macOS puts them back
/// when the window changes its size, its title or its look, so they are placed after each; Tauri's own setting for this
/// left them where macOS had them.
#[cfg(target_os = "macos")]
fn place_buttons(window: &WebviewWindow) {
    use objc2::encode::{Encode, Encoding};
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    const BAR: f64 = 52.0;
    const LEFT: f64 = 18.0;
    const APART: f64 = 23.0;
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Pair(f64, f64);
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Rect(Pair, Pair);
    // SAFETY: these are AppKit's NSPoint (or NSSize) and NSRect, by their layout and their names.
    unsafe impl Encode for Pair {
        const ENCODING: Encoding = Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
    }
    unsafe impl Encode for Rect {
        const ENCODING: Encoding = Encoding::Struct("CGRect", &[Pair::ENCODING, Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING])]);
    }
    let place = {
        let window = window.clone();
        move || {
            // In full screen the buttons are in a bar of the system's own.
            if window.is_fullscreen().unwrap_or(false) {
                return;
            }
            let Ok(native) = window.ns_window() else { return };
            let native = native.cast::<AnyObject>();
            // SAFETY: Tauri gives the window's own NSWindow, and this runs on the main thread. Views that are not there are left.
            unsafe {
                for index in 0..3_usize {
                    let button: *mut AnyObject = msg_send![native, standardWindowButton: index];
                    if button.is_null() {
                        continue;
                    }
                    let bar: *mut AnyObject = msg_send![button, superview];
                    let holder: *mut AnyObject = if bar.is_null() { bar } else { msg_send![bar, superview] };
                    if holder.is_null() {
                        continue;
                    }
                    let whole: Rect = msg_send![native, frame];
                    let mut frame: Rect = msg_send![holder, frame];
                    frame.0.1 = whole.1.1 - BAR;
                    frame.1.1 = BAR;
                    let _: () = msg_send![holder, setFrame: frame];
                    let own: Rect = msg_send![button, frame];
                    #[allow(clippy::cast_precision_loss)]
                    let at = Pair(LEFT + APART * index as f64, (BAR - own.1.1) / 2.0);
                    let _: () = msg_send![button, setFrameOrigin: at];
                }
            }
        }
    };
    drop(window.run_on_main_thread(place));
}

/// Covered by another window, a page counts as hidden and WebKit lets its timers run once a second: the plan would stop
/// growing while the person talks with a browser in front. WebKit's switch for this is not public, hence the question
/// whether it is there; without it the app works, only slower when covered.
#[cfg(target_os = "macos")]
fn keep_awake(webview: tauri::webview::PlatformWebview) {
    use objc2::runtime::AnyObject;
    use objc2::{msg_send, sel};
    let view = webview.inner().cast::<AnyObject>();
    // SAFETY: Tauri gives the window's own WKWebView, on the main thread, and the method is called only where it exists.
    unsafe {
        let has: bool = msg_send![view, respondsToSelector: sel!(_setWindowOcclusionDetectionEnabled:)];
        if has {
            let _: () = msg_send![view, _setWindowOcclusionDetectionEnabled: false];
        }
    }
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(reqwest::Client::new())
        .manage(model::Asks::default())
        .manage(model::Conversation(uuid::Uuid::new_v4().to_string()))
        .manage(voice::Live::default())
        .manage(Unsaved::default())
        .manage(Waiting(Mutex::new(Some(Vec::new()))))
        .invoke_handler(tauri::generate_handler![
            key::key_state,
            key::key_set,
            key::key_forget,
            model::model_ask,
            model::model_stop,
            models::models_state,
            models::models_choose,
            voice::live_start,
            voice::live_audio,
            voice::live_send,
            files::files_open,
            files::files_reopen,
            files::files_save,
            files::files_recent,
            files::files_houses,
            window_document,
            window_ready
        ])
        .menu(menu::menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            menu::QUIT => may_lose(app, |app| app.exit(0)),
            id => drop(app.emit("menu", id)),
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let closing = window.clone();
                may_lose(window.app_handle(), move |_| drop(closing.destroy()));
            }
            #[cfg(target_os = "macos")]
            if let (WindowEvent::Resized(_) | WindowEvent::Focused(_) | WindowEvent::ThemeChanged(_), Some(window)) = (event, window.app_handle().get_webview_window(window.label())) {
                place_buttons(&window);
            }
        })
        .setup(|app| {
            app.manage(files::Recent::load(app.handle()));
            app.manage(models::Chosen::load(app.handle()));
            let window = window(app.handle())?;
            #[cfg(feature = "drive")]
            drive::start(window);
            #[cfg(not(feature = "drive"))]
            drop(window);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the window could not be opened");
    app.run(|_app, _event| {
        #[cfg(target_os = "macos")]
        if let RunEvent::Opened { urls } = &_event {
            for path in urls.iter().filter_map(|url| url.to_file_path().ok()) {
                opened(_app, files::open(_app, &path));
            }
        }
    });
}
