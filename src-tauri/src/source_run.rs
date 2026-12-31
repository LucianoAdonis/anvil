//! Commands behind "Ask about a folder" in Chat (`anvil_core::source_folder`): pick a folder, read
//! it into memory, hand its PDF and Office files to the window, and find the parts for a question.
//! Nothing here writes to the folder.

use std::sync::{Arc, Mutex};

use anvil_core::source_folder::{Found, Index, Summary};
use anvil_core::{Error, Result};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::AppState;

/// Folders kept in memory, newest last: two chats can go back and forth without reading again.
const KEPT: usize = 2;

#[derive(Clone, Default)]
pub struct SourceFolders(Arc<Mutex<Vec<Index>>>);

impl SourceFolders {
    /// Run `f` on a thread that may wait, with the folders held.
    async fn with<T: Send + 'static>(&self, f: impl FnOnce(&mut Vec<Index>) -> Result<T> + Send + 'static) -> Result<T> {
        let kept = self.0.clone();
        tokio::task::spawn_blocking(move || f(&mut kept.lock().unwrap_or_else(|e| e.into_inner()))).await.map_err(|e| Error::Other(e.to_string()))?
    }
}

fn opened<'a>(kept: &'a mut [Index], path: &str) -> Result<&'a mut Index> {
    kept.iter_mut().find(|i| i.is_for(path)).ok_or_else(|| Error::Invalid("this folder is not open any more. Send the message again".into()))
}

/// The system's own folder window. `None` when it is closed without a choice.
#[tauri::command]
pub async fn source_pick(app: AppHandle, title: String) -> Result<Option<String>> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file().set_title(title);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.pick_folder(move |p| {
        let _ = tx.send(p);
    });
    match rx.await.ok().flatten() {
        Some(p) => Ok(Some(p.into_path().map_err(|e| Error::Other(e.to_string()))?.to_string_lossy().into_owned())),
        None => Ok(None),
    }
}

/// Read the folder, or only what changed in it since the last time.
#[tauri::command]
pub async fn source_open(state: State<'_, AppState>, folders: State<'_, SourceFolders>, path: String) -> Result<Summary> {
    let home = state.store.root.clone();
    folders
        .with(move |kept| {
            let before = kept.iter().position(|i| i.is_for(&path)).map(|i| kept.remove(i));
            let index = Index::open(&path, &home, before)?;
            let summary = index.summary();
            kept.push(index);
            if kept.len() > KEPT {
                kept.remove(0);
            }
            Ok(summary)
        })
        .await
}

/// The bytes of a PDF or Office file in the folder, for the window to read its text.
#[tauri::command]
pub async fn source_document(folders: State<'_, SourceFolders>, path: String, file: String) -> Result<tauri::ipc::Response> {
    let found = folders.with(move |kept| opened(kept, &path)?.document_path(&file)).await?;
    Ok(tauri::ipc::Response::new(tokio::fs::read(found).await?))
}

/// The text the window found in that file; `None` when it has none it can read.
#[tauri::command]
pub async fn source_document_text(folders: State<'_, SourceFolders>, path: String, file: String, text: Option<String>) -> Result<()> {
    folders
        .with(move |kept| {
            opened(kept, &path)?.set_document(&file, text);
            Ok(())
        })
        .await
}

#[tauri::command]
pub async fn source_search(folders: State<'_, SourceFolders>, path: String, question: String, before: String, chars: usize, overview: bool) -> Result<Found> {
    folders.with(move |kept| Ok(opened(kept, &path)?.search(&question, &before, chars.min(200_000), overview))).await
}
