//! "What Anvil changes on your PC": every folder and file Anvil writes under its home, with what
//! each one is for and how much space it takes. Settings > About shows this list, and
//! docs/PRIVACY-AND-SAFETY.md describes the same layout (keep the two in step).

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::store::{HomeSource, Store};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FootprintEntry {
    /// Path relative to the Anvil home, with `/` separators (`profiles/`, `settings.json`).
    pub name: String,
    pub purpose: String,
    pub exists: bool,
    /// Total size of the file, or of every file under the folder.
    pub bytes: u64,
    /// Deleting it loses something the user made (profiles, results), not just a cache.
    pub user_data: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Footprint {
    pub home: String,
    pub source: HomeSource,
    pub entries: Vec<FootprintEntry>,
    pub total_bytes: u64,
}

/// (name, purpose, user data). Folders end in `/`.
const LAYOUT: &[(&str, &str, bool)] = &[
    ("settings.json", "Your settings.", true),
    ("profiles/", "Engine profiles, one TOML file each.", true),
    ("results/", "Benchmark results, one JSON file each.", true),
    ("capabilities/", "Saved history of measured engine capabilities.", true),
    ("models/", "The model library: GGUF files you downloaded through Anvil.", true),
    ("engines/", "Engines Anvil installed itself (llama.cpp builds, the Strata installer).", false),
    ("logs/", "Anvil's log, crash notes and the console of engines it started.", false),
    ("hub/", "Cached model lists, news and engine listings.", false),
    ("exports/", "Files you exported from Settings.", true),
    ("downloads.json", "The download queue, so downloads resume after a restart.", false),
    ("card-links.json", "The cards you put online behind a short link, so you can delete them.", true),
    ("hashes.json", "SHA-256 checksums of model files, so they are not hashed twice.", false),
    ("storage-speed.json", "Results of drive speed tests you ran.", false),
    ("chats/", "Your Chat conversations, one JSON file each, plus folders and memories (_library.json).", true),
    ("tools.json", "MCP servers you set up on the Tools page, with their settings and any API keys you typed.", true),
    ("skills/", "Skills: reusable prompts and the tools they need, one Markdown file each.", true),
];

/// Size of a file, or of everything under a folder (symlinks are not followed).
pub fn size_of(path: &Path) -> u64 {
    let Ok(meta) = std::fs::symlink_metadata(path) else { return 0 };
    if meta.is_file() {
        return meta.len();
    }
    if !meta.is_dir() {
        return 0;
    }
    std::fs::read_dir(path).map(|it| it.flatten().map(|e| size_of(&e.path())).sum()).unwrap_or(0)
}

pub fn footprint(store: &Store, source: HomeSource) -> Footprint {
    let entries: Vec<FootprintEntry> = LAYOUT
        .iter()
        .map(|(name, purpose, user_data)| {
            let path = store.root.join(name.trim_end_matches('/'));
            FootprintEntry { name: (*name).into(), purpose: (*purpose).into(), exists: path.exists(), bytes: size_of(&path), user_data: *user_data }
        })
        .collect();
    let total_bytes = entries.iter().map(|e| e.bytes).sum();
    Footprint { home: store.root.to_string_lossy().into_owned(), source, entries, total_bytes }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_every_known_entry_with_sizes() {
        let d = tempfile::tempdir().unwrap();
        let s = Store::open(d.path()).unwrap();
        std::fs::write(s.root.join("settings.json"), "{}").unwrap();
        std::fs::create_dir_all(s.models_dir().join("a/b")).unwrap();
        std::fs::write(s.models_dir().join("a/b/x.gguf"), vec![0u8; 1000]).unwrap();
        std::fs::write(s.models_dir().join("y.gguf"), vec![0u8; 24]).unwrap();
        let f = footprint(&s, HomeSource::Default);
        assert_eq!(f.source, HomeSource::Default);
        let get = |n: &str| f.entries.iter().find(|e| e.name == n).unwrap().clone();
        assert_eq!(get("models/").bytes, 1024);
        assert!(get("capabilities/").user_data);
        assert!(get("models/").exists && get("models/").user_data);
        assert_eq!(get("settings.json").bytes, 2);
        assert!(!get("exports/").exists);
        assert_eq!(f.total_bytes, 1026);
        // Every folder Store::open creates is on the list.
        for dir in ["profiles/", "results/", "models/", "engines/", "logs/"] {
            assert!(get(dir).exists, "{dir}");
        }
    }

    #[test]
    fn missing_paths_count_as_zero() {
        assert_eq!(size_of(Path::new("Z:/does/not/exist")), 0);
    }
}
