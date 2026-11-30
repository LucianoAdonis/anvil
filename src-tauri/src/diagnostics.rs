//! Logs and crash notes, both kept in `<Anvil home>/logs` so a bug report can attach them.
//!
//! - `anvil.log`: the app log, rotated at 5 MB, keeping the last 5 files.
//! - `crash-<timestamp>.txt`: written by the panic hook. The release profile aborts on panic, so
//!   this note is the only trace a crash leaves.

use std::io::Write;
use std::path::{Path, PathBuf};

use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};

pub const LOG_FILE_STEM: &str = "anvil";
const MAX_LOG_BYTES: u128 = 5 * 1024 * 1024;
const KEEP_LOG_FILES: usize = 5;

pub fn logs_dir(home: &Path) -> PathBuf {
    home.join("logs")
}

/// The log plugin: info and above to the rotating file, and to stdout in debug builds.
pub fn log_plugin<R: tauri::Runtime>(home: &Path) -> tauri::plugin::TauriPlugin<R> {
    let mut b = tauri_plugin_log::Builder::new()
        .clear_targets()
        .target(Target::new(TargetKind::Folder { path: logs_dir(home), file_name: Some(LOG_FILE_STEM.into()) }))
        .max_file_size(MAX_LOG_BYTES)
        .rotation_strategy(RotationStrategy::KeepSome(KEEP_LOG_FILES))
        .timezone_strategy(TimezoneStrategy::UseLocal)
        .level(log::LevelFilter::Info)
        // Dependencies are chatty at info (HTTP pools, webview internals).
        .level_for("reqwest", log::LevelFilter::Warn)
        .level_for("hyper", log::LevelFilter::Warn)
        .level_for("tao", log::LevelFilter::Warn)
        .level_for("wry", log::LevelFilter::Warn);
    if cfg!(debug_assertions) {
        b = b.target(Target::new(TargetKind::Stdout));
    }
    b.build()
}

/// The text of a crash note. Kept free of paths beyond the panic location, so it can be pasted
/// into a public issue as is.
pub fn crash_note(version: &str, when: &str, message: &str, location: Option<&str>, backtrace: &str) -> String {
    format!(
        "Anvil crash note\n\
         version: {version}\n\
         os: {os} {arch}\n\
         time: {when}\n\
         panic: {message}\n\
         at: {location}\n\
         \n\
         Please attach this file (and logs/anvil.log) to an issue: https://github.com/LucianoAdonis/anvil/issues\n\
         \n\
         backtrace:\n{backtrace}\n",
        os = std::env::consts::OS,
        arch = std::env::consts::ARCH,
        location = location.unwrap_or("unknown"),
    )
}

fn panic_message(info: &std::panic::PanicHookInfo<'_>) -> String {
    if let Some(s) = info.payload().downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = info.payload().downcast_ref::<String>() {
        s.clone()
    } else {
        "unknown panic payload".to_string()
    }
}

/// Write a crash note for every panic, then run the default hook (which prints to stderr).
pub fn install_panic_hook(home: &Path) {
    let dir = logs_dir(home);
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let now = chrono::Local::now();
        let message = panic_message(info);
        let location = info.location().map(|l| format!("{}:{}", l.file(), l.line()));
        let backtrace = std::backtrace::Backtrace::force_capture().to_string();
        let note = crash_note(env!("CARGO_PKG_VERSION"), &now.to_rfc3339(), &message, location.as_deref(), &backtrace);
        log::error!("panic: {message} at {}", location.as_deref().unwrap_or("unknown"));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join(format!("crash-{}.txt", now.format("%Y%m%d-%H%M%S")));
        if let Ok(mut f) = std::fs::File::create(&path) {
            let _ = f.write_all(note.as_bytes());
        }
        default_hook(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crash_note_has_the_essentials() {
        let n = crash_note("0.4.0", "2026-11-30T10:00:00+00:00", "boom", Some("src/x.rs:3"), "frame 0");
        assert!(n.contains("version: 0.4.0"));
        assert!(n.contains("panic: boom"));
        assert!(n.contains("at: src/x.rs:3"));
        assert!(n.contains("frame 0"));
        assert!(n.contains(std::env::consts::OS));
    }

    #[test]
    fn crash_note_without_location() {
        assert!(crash_note("1", "t", "m", None, "").contains("at: unknown"));
    }

    #[test]
    fn logs_live_under_home() {
        assert_eq!(logs_dir(Path::new("/h/Anvil")), Path::new("/h/Anvil").join("logs"));
    }
}
