//! Tauri shell: exposes anvil-core to the React UI as commands, and long work as events.

mod appux;
mod commands;
mod desktop;
mod downloads_run;
mod diagnostics;
mod engine_guard;
mod engines_run;
mod engine_extras;
mod engine_settings;
mod llama_help;
mod mlx_run;
mod router_run;
mod source_run;
mod updates;
mod versions_run;
mod tools_run;
mod check_study;
mod prompt_eval;
mod workload;

use std::sync::Arc;

use anvil_core::store::Store;

pub struct AppState {
    pub store: Store,
    pub jobs: Arc<commands::Jobs>,
    pub running: Arc<engines_run::RunningEngines>,
    pub downloads: Arc<downloads_run::Downloads>,
}

/// The app's own program as an MCP server (`anvil-app mcp`), so an LLM app can use Anvil without
/// the separate command-line download. Ends the process when the client disconnects.
pub fn serve_mcp(read_only: bool) -> ! {
    let served = tokio::runtime::Runtime::new()
        .map_err(anvil_core::Error::from)
        .and_then(|rt| rt.block_on(anvil_core::tools::serve::serve_stdio(Store::default_root(), read_only)));
    if let Err(e) = &served {
        eprintln!("error: {e}");
    }
    std::process::exit(i32::from(served.is_err()));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // A GUI app on macOS starts with a bare PATH; add Homebrew's and the engines' folders so
    // `brew`, `bash install.sh`, `lms`, `ollama` and `strata` resolve (no-op on Windows).
    if let Some(path) = anvil_core::engines::install::augmented_path() {
        // SAFETY: first thing in run(), before Tauri, tokio or any other thread starts.
        unsafe { std::env::set_var("PATH", path) };
    }
    let home = Store::default_root();
    diagnostics::install_panic_hook(&home);
    let store = match Store::open(home.clone()) {
        Ok(s) => s,
        Err(e) => panic!(
            "cannot create the Anvil folder {} ({e}). Check that it is writable, or set ANVIL_HOME to another folder (or put portable.flag next to the app for portable mode).",
            home.display()
        ),
    };
    diagnostics::note_start(&home);
    // The llama.cpp build folders from Settings decide which builds exist and which is active.
    anvil_core::engines::builds::set_build_folders(&store.settings().unwrap_or_default().llamacpp_build_folders);
    let log_dir = store.logs_dir();
    // A download queue that does not parse is moved aside (not silently emptied and overwritten).
    let queue_path = store.downloads_path();
    if let Err(e) = anvil_core::downloads::DownloadQueue::load(&queue_path) {
        let aside = store.root.join(format!("downloads.corrupt-{}.json", chrono::Local::now().format("%Y%m%d-%H%M%S")));
        let moved = std::fs::rename(&queue_path, &aside).is_ok();
        log::error!("downloads.json could not be read ({e}); moved to {}", aside.display());
        store.add_problem(anvil_core::store::StoreProblem {
            area: "downloads".into(),
            file: queue_path.display().to_string(),
            error: format!("{e}; the download queue was reset"),
            moved_to: moved.then(|| aside.display().to_string()),
        });
    }
    let downloads = Arc::new(downloads_run::Downloads::open(
        store.downloads_path(),
        store.models_dir(),
        anvil_core::secrets::KeyStore::open(&store.root),
        store.settings().unwrap_or_default().downloads,
    ));
    let downloads_state = downloads.clone();
    let early_store = store.clone();
    tauri::Builder::default()
        // First, so a second launch hands over to this one before anything else starts.
        .plugin(desktop::single_instance())
        .plugin(diagnostics::log_plugin(&home))
        .plugin(desktop::window_state())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        // Used from Rust only (`source_run`); the window has no permission for it.
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            desktop::watch_startup(app.handle());
            // Resume the download queue left by the last session (#12).
            downloads.pump(app.handle());
            // Downloads wait while a benchmark runs (Settings, Downloads).
            {
                use tauri::Manager;
                let dl = downloads.clone();
                let handle = app.handle().clone();
                app.state::<AppState>().jobs.set_bench_hook(move |running| if running { dl.hold(&handle) } else { dl.release(&handle) });
            }
            // Engines the last session left running (Settings, or a crash): take them back.
            {
                use tauri::Manager;
                let state = app.state::<AppState>();
                state.running.set_keep(state.store.settings().unwrap_or_default().keep_engines_running);
                let taken = state.running.adopt_leftovers(app.handle());
                if !taken.is_empty() {
                    log::info!("took back {} engine run(s) left by the last session: {}", taken.len(), taken.join(", "));
                }
            }
            log::info!(
                "Anvil {} starting on {} {}",
                app.package_info().version,
                std::env::consts::OS,
                std::env::consts::ARCH
            );
            // Problems found before the log plugin existed (a reset settings or download queue).
            for p in early_store.problems() {
                log::error!("{} could not be read: {}{}", p.file, p.error, p.moved_to.as_ref().map(|m| format!(" (moved to {m})")).unwrap_or_default());
            }
            Ok(())
        })
        .manage(source_run::SourceFolders::default())
        .manage(updates::PendingUpdate::default())
        .manage(AppState {
            store,
            jobs: Arc::new(commands::Jobs::default()),
            running: Arc::new(engines_run::RunningEngines::with_log_dir(log_dir)),
            downloads: downloads_state,
        })
        .invoke_handler(tauri::generate_handler![
            commands::bench_preflight,
            desktop::notify_user,
            commands::app_info,
            commands::hardware,
            commands::hardware_advice,
            commands::hardware_check,
            commands::engines_detect,
            commands::engines_installed,
            commands::engine_install,
            commands::job_running,
            commands::engine_start,
            commands::engine_stop,
            commands::engine_stop_confirmed,
            commands::engine_launch,
            router_run::router_status,
            router_run::router_start,
            router_run::router_stop,
            router_run::router_load,
            router_run::router_unload,
            engine_settings::engine_effective,
            engine_settings::lmstudio_reload,
            engine_settings::lmstudio_loaded,
            commands::engine_logs,
            commands::strata_models,
            commands::engine_catalog,
            commands::suggested_models,
            commands::library_duplicates,
            commands::library_dedupe,
            commands::library_link_all,
            commands::hf_model_info,
            commands::engines_started,
            commands::library_scan,
            commands::model_maintenance,
            commands::gguf_info,
            commands::fit_estimate,
            commands::model_expose,
            commands::hf_search,
            commands::hf_files,
            commands::job_cancel,
            commands::profiles_list,
            commands::profile_save,
            commands::profile_delete,
            commands::profile_validate,
            commands::suites,
            commands::bench_run,
            commands::bench_active,
            commands::change_check,
            commands::trial_study,
            commands::performance_targets,
            commands::agent_capacity,
            commands::results_list,
            commands::results_summaries,
            commands::result_delete,
            commands::result_markdown,
            commands::settings_get,
            commands::settings_save,
            commands::share_info,
            commands::result_share,
            commands::result_share_preview,
            commands::result_withdraw,
            commands::card_link_make,
            commands::card_links,
            commands::card_link_delete,
            commands::community_results,
            // Feature 2: Engine version checking
            // Feature 3: Multi-engine dashboard health monitoring
            commands::engine_health,
            commands::bench_run_types,
            commands::bench_run_typed,
            commands::bench_repeat_preview,
            commands::bench_repeat_start,
            commands::verification_review,
            commands::capability_probe,
            commands::capabilities_list,
            commands::result_compare,
            commands::result_import_llmbench,
            commands::result_export_llmbench,
            commands::llamacpp_builds,
            commands::llamacpp_set_active,
            commands::llamacpp_remove_build,
            versions_run::engine_updates,
            versions_run::engine_versions,
            versions_run::engine_releases,
            versions_run::engine_versions_download,
            versions_run::engine_version_use,
            versions_run::engine_versions_remove,
            versions_run::engine_versions_add_folder,
            commands::engine_runs,
            commands::engine_restart,
            commands::engine_preflight,
            commands::engines_snapshot,
            commands::downloads_list,
            commands::download_enqueue,
            commands::download_pause,
            commands::download_resume,
            commands::download_cancel,
            commands::download_remove,
            commands::downloads_clear_finished,
            commands::library_adopt_plan,
            commands::library_adopt,
            commands::library_move_plan,
            commands::library_move,
            commands::library_remove_plan,
            commands::library_remove,
            commands::llamacpp_move_build,
            commands::library_hash,
            updates::check_for_updates,
            updates::install_update,
            updates::jobs_active,
            commands::feed_read,
            commands::feed_refresh,
            // Model Hub (Discover page)
            commands::hub_models,
            commands::hub_refresh,
            // Integrations and presets
            commands::integrations_list,
            commands::integration_target,
            commands::integration_render,
            commands::integration_environment,
            commands::integration_review,
            commands::integration_write,
            commands::integration_strata,
            commands::integration_tolerant_template,
            commands::presets_list,
            commands::preset_apply,
            commands::strata_presets,
            // Your build (Builds page)
            commands::build_budget,
            commands::build_view,
            // Storage insights (Hardware page, Models hint)
            commands::storage_overview,
            commands::storage_speed_test,
            commands::storage_hint,
            // Specialized models (Discover page)
            commands::specialized_models,
            commands::specialized_refresh,
            // Newcomer and power-user layer
            commands::profile_command_preview,
            commands::profiles_from_text,
            commands::bundle_export,
            commands::bundle_preview,
            commands::bundle_import,
            commands::footprint,
            // Engines installed from a release file
            commands::engine_install_release,
            // Optimize page: setup optimizer and prompt builder
            commands::optimize_setup,
            commands::tune_run,
            commands::tune_list,
            commands::prompts_get,
            commands::prompt_option_add,
            commands::prompt_option_remove,
            commands::prompt_save,
            commands::prompt_delete,
            check_study::check_study,
            prompt_eval::prompt_evaluate,
            prompt_eval::prompt_recipe_parse,
            prompt_eval::prompt_cases_parse,
            engine_extras::engines_presence,
            engine_extras::endpoint_keys,
            engine_extras::endpoint_key_set,
            engine_extras::endpoint_key_clear,
            engine_extras::hf_token,
            engine_extras::hf_token_set,
            engine_extras::hf_token_clear,
            engine_extras::model_ops_support,
            mlx_run::mlx_suggestions,
            mlx_run::mlx_download_plan,
            mlx_run::mlx_download,
            engine_extras::engine_local_models,
            engine_extras::model_pull_command,
            engine_extras::model_pull,
            engine_extras::model_load,
            engine_extras::model_unload,
            engine_extras::chat_vision_file,
            engine_extras::chat_model_reload,
            engine_extras::model_run_plan,
            engine_extras::model_run,
            // Chat page: saved chats, folders, memories, images
            source_run::source_pick,
            source_run::source_open,
            source_run::source_document,
            source_run::source_document_text,
            source_run::source_search,
            commands::chats_list,
            commands::chat_get,
            commands::chat_save,
            commands::chat_delete,
            commands::chat_library,
            commands::chat_folder_save,
            commands::chat_folder_delete,
            commands::chat_memory_save,
            commands::chat_memory_delete,
            commands::chat_avatars_save,
            commands::chat_title,
            commands::chats_export,
            commands::chats_import,
            commands::chat_model_caps,
            commands::chat_stream,
            // Chat presets, app defaults and suggested replies
            commands::chat_presets,
            commands::chat_preset_save,
            commands::chat_preset_delete,
            commands::chat_presets_restore,
            commands::chat_defaults_save,
            commands::chat_suggest,
            // Built-in default profiles and what a profile changes (Profiles page)
            commands::defaults_list,
            commands::default_hide,
            commands::defaults_restore,
            commands::default_apply,
            commands::profile_effect,
            // Tools: MCP servers, client configs, skills and the tool-calling loop
            tools_run::tools_view,
            tools_run::tools_setting_review,
            tools_run::tools_restrict,
            tools_run::tools_setting_save,
            tools_run::tools_setting_remove,
            tools_run::tools_prereqs,
            tools_run::tools_install_plan,
            tools_run::tools_install,
            tools_run::tools_launch_preview,
            tools_run::tools_test,
            tools_run::tools_clients,
            tools_run::tools_client_render,
            tools_run::tools_client_review,
            tools_run::tools_client_write,
            tools_run::skills_list,
            tools_run::skill_save,
            tools_run::skill_delete,
            tools_run::tools_model_support,
            tools_run::agent_run,
            tools_run::agent_approve,
            tools_run::agent_cancel,
            workload::workload_plan,
            appux::gpu_memory_limit,
            appux::export_save,
            appux::tips_dismissed,
            appux::tip_dismiss,
            appux::tips_restore,
            diagnostics::audit_data,
            diagnostics::diagnostics_info,
            diagnostics::diagnostics_bundle,
            diagnostics::log_frontend,
            appux::model_load_preview,
        ])
        .build(tauri::generate_context!())
        .expect("error while building the Anvil app")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                use tauri::Manager;
                let state = app.state::<AppState>();
                state.running.close(state.jobs.bench_active().is_some());
                tauri::async_runtime::block_on(tools_run::close_pooled());
            }
        });
}
