//! Tauri shell: exposes anvil-core to the React UI as commands, and long work as events.

mod commands;
mod downloads_run;
mod engines_run;

use std::sync::Arc;

use anvil_core::store::Store;

pub struct AppState {
    pub store: Store,
    pub jobs: Arc<commands::Jobs>,
    pub running: Arc<engines_run::RunningEngines>,
    pub downloads: Arc<downloads_run::Downloads>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let store = Store::open(Store::default_root()).expect("cannot create the Anvil folder");
    let log_dir = store.logs_dir();
    let downloads = Arc::new(downloads_run::Downloads::open(store.downloads_path(), store.models_dir()));
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(AppState {
            store,
            jobs: Arc::new(commands::Jobs::default()),
            running: Arc::new(engines_run::RunningEngines::with_log_dir(log_dir)),
            downloads: downloads.clone(),
        })
        .setup(move |app| {
            // Resume the download queue left by the last session.
            downloads.pump(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::hardware,
            commands::engines_detect,
            commands::engines_installed,
            commands::engine_install,
            commands::engine_start,
            commands::engine_stop,
            commands::engine_launch,
            commands::engine_logs,
            commands::strata_models,
            commands::engine_catalog,
            commands::suggested_models,
            commands::chat_send,
            commands::library_duplicates,
            commands::library_dedupe,
            commands::library_link_all,
            commands::hf_model_info,
            commands::engines_started,
            commands::library_scan,
            commands::gguf_info,
            commands::fit_estimate,
            commands::model_expose,
            commands::hf_search,
            commands::hf_files,
            commands::hf_download,
            commands::job_cancel,
            commands::profiles_list,
            commands::profile_save,
            commands::profile_delete,
            commands::profile_validate,
            commands::suites,
            commands::bench_run,
            commands::results_list,
            commands::result_delete,
            commands::result_markdown,
            commands::settings_get,
            commands::settings_save,
            commands::share_info,
            commands::result_share,
            commands::community_results,
            // Feature 2: Engine version checking
            commands::engine_check_update,
            // Feature 3: Multi-engine dashboard health monitoring
            commands::engine_health,
            commands::llamacpp_builds,
            commands::llamacpp_set_active,
            commands::llamacpp_remove_build,
            commands::engine_updates,
            commands::engine_runs,
            commands::engine_restart,
            commands::downloads_list,
            commands::download_enqueue,
            commands::download_pause,
            commands::download_resume,
            commands::download_cancel,
            commands::download_remove,
            commands::downloads_clear_finished,
            commands::library_adopt_plan,
            commands::library_adopt,
            commands::library_hash,
        ])
        .build(tauri::generate_context!())
        .expect("error while building the Anvil app")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                use tauri::Manager;
                app.state::<AppState>().running.stop_all();
            }
        });
}
