//! How Anvil behaves as a desktop app: one copy at a time (a second launch brings the first
//! window to the front instead of starting a second router on the same port), the window
//! keeps its size and place between sessions, and system notifications for long work that
//! ends while the window is in the background.

use anvil_core::Result;
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_notification::NotificationExt;

use crate::AppState;

/// The window's label (tauri.conf.json leaves it at the default).
const MAIN: &str = "main";

/// The updater relaunches with `open -n -g`. In that case even set_focus can leave
/// WKWebView occluded. Ask LaunchServices to activate this running bundle once,
/// without the new-instance flag. Never open a bare executable or a different app.
#[cfg(target_os = "macos")]
pub fn watch_startup<R: Runtime>(app: &AppHandle<R>) {
    use tauri::Listener;

    let (hidden, wait) = tokio::sync::oneshot::channel();
    let listener = app.once("anvil:startup-hidden", move |_| {
        let _ = hidden.send(());
    });
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // Disarm even if the UI fails to load. A later reload must not raise the app.
        let signal = tokio::time::timeout(std::time::Duration::from_secs(5), wait).await;
        app.unlisten(listener);
        if !matches!(signal, Ok(Ok(()))) {
            return;
        }
        let Some(window) = app.get_webview_window(MAIN) else { return };
        if !matches!(window.is_visible(), Ok(true))
            || !matches!(window.is_minimized(), Ok(false))
            || !matches!(window.is_focused(), Ok(false))
        {
            return;
        }
        let Ok(exe) = std::env::current_exe() else { return };
        let Some(bundle) = exe.ancestors().nth(3) else { return };
        if bundle.extension().is_none_or(|ext| ext != "app") || !exe.starts_with(bundle.join("Contents/MacOS")) {
            return;
        }
        log::info!("main window: requesting activation before the first visible frame");
        let result = tokio::process::Command::new("/usr/bin/open").arg(bundle).output().await;
        if !result.is_ok_and(|out| out.status.success()) {
            log::warn!("could not activate Anvil through LaunchServices");
            let _ = window.set_focus();
        }
    });
}

/// Bring the main window to the front: shown, not minimized, focused.
pub fn focus_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// The plugin that keeps Anvil to one copy. Registered first, as the plugin asks.
pub fn single_instance<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri_plugin_single_instance::init(|app, _args, _cwd| {
        log::info!("a second launch of Anvil was sent to the open window");
        focus_main(app);
    })
}

/// The plugin that saves the window's size, place and maximized state on exit and restores
/// them at start. Visibility is left alone so the window always opens.
pub fn window_state<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    use tauri_plugin_window_state::StateFlags;
    tauri_plugin_window_state::Builder::default()
        .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED | StateFlags::FULLSCREEN)
        .build()
}

/// The main window is in front: visible, not minimized and focused.
fn in_front<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.get_webview_window(MAIN)
        .map(|w| w.is_focused().unwrap_or(false) && w.is_visible().unwrap_or(true) && !w.is_minimized().unwrap_or(false))
        .unwrap_or(false)
}

/// Show a system notification, only while Anvil is in the background and Settings allows it
/// (Privacy and updates: notify me when long work finishes). Returns whether one was shown.
#[tauri::command]
pub fn notify_user(app: AppHandle, state: State<'_, AppState>, title: String, body: String) -> Result<bool> {
    if !state.store.settings().map(|s| s.notifications).unwrap_or(true) || in_front(&app) {
        return Ok(false);
    }
    let title: String = title.chars().take(80).collect();
    let body: String = body.chars().take(240).collect();
    match app.notification().builder().title(title).body(body).show() {
        Ok(()) => Ok(true),
        Err(e) => {
            log::warn!("could not show a notification: {e}");
            Ok(false)
        }
    }
}
