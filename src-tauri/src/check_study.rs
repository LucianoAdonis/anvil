use crate::AppState;
use anvil_core::bench::check_study as study;
use tauri::State;

/// Read local history only. The response never contains saved prompts, output or errors.
#[tauri::command(async)]
pub fn check_study(
    state: State<'_, AppState>,
    id: String,
    limit: usize,
    clean_only: bool,
) -> anvil_core::Result<study::Study> {
    let history = state.store.results().map_err(|_| {
        anvil_core::Error::Other(
            "Saved checks could not be read. Reopen the results and try again.".into(),
        )
    })?;
    study::study(&history, &id, limit, clean_only)
}
