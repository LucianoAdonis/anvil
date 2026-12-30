//! Anvil core: everything the desktop app and the CLI share.
//!
//! Pure parsing and calculation live in small modules with unit tests
//! (`engines::probe`, `library::gguf`, `library::fit`, `profiles`, `bench::sse`,
//! `bench::metrics`, `hardware::parse_nvidia_smi`, `hf::parse_*`). Network and process code
//! sits on top of them and is kept thin.

pub mod advisor;
pub mod bench;
pub mod chat;
pub mod chats;
pub mod chat_presets;
pub mod chat_suggest;
pub mod command_import;
pub mod defaults;
pub mod delta_batch;
pub mod diagnostics;
pub mod downloads;
pub mod engines;
pub mod error;
pub mod exports;
pub mod feed;
pub mod footprint;
pub mod gpu_limit;
pub mod hardware;
pub mod hf;
pub mod integrations;
pub mod library;
pub mod machine;
pub mod optimize;
pub mod presets;
pub mod preflight;
pub mod profiles;
pub mod prompt_eval;
pub mod prompts;
pub mod secrets;
pub mod share;
pub mod source_folder;
pub mod storage;
pub mod store;
pub mod swap_import;
pub mod transfer;
pub mod tune;
pub mod workload;

pub use error::{Error, Result};
pub mod tools;
