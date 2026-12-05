//! Find model files on disk.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LibraryFile {
    pub path: String,
    /// The folder this file was found under.
    pub root: String,
    /// `publisher/repo` when the layout mirrors Hugging Face (`<root>/<publisher>/<repo>/<file>`).
    pub repo: Option<String>,
    pub file_name: String,
    pub size: u64,
    /// Vision projector (`mmproj-*.gguf`): belongs to a model, not a model of its own.
    pub mmproj: bool,
    /// Second and later parts of a split model (`-00002-of-00003.gguf`).
    pub extra_shard: bool,
}

/// Folders where engines keep GGUF files on this machine, that exist.
pub fn default_model_dirs(library_root: &Path) -> Vec<PathBuf> {
    let home = dirs::home_dir().unwrap_or_default();
    let mut v = vec![
        library_root.to_path_buf(),
        home.join(".lmstudio").join("models"),
        home.join(".cache").join("lm-studio").join("models"),
        home.join(".cache").join("llama.cpp"),
    ];
    if cfg!(windows) {
        v.push(PathBuf::from("C:\\ai\\models"));
    }
    v.into_iter().filter(|p| p.is_dir()).collect()
}

fn is_extra_shard(name: &str) -> bool {
    // "...-00002-of-00003.gguf"
    let lower = name.to_ascii_lowercase();
    let Some(stem) = lower.strip_suffix(".gguf") else { return false };
    let parts: Vec<&str> = stem.rsplitn(3, '-').collect();
    if parts.len() == 3 && parts[1] == "of" {
        if let Some(idx) = parts[2].rsplit('-').next() {
            return idx.chars().all(|c| c.is_ascii_digit()) && idx.trim_start_matches('0') != "1";
        }
    }
    false
}

/// Walk `root` (depth up to 6) and list `.gguf` files. Unreadable folders are skipped.
pub fn scan_dir(root: &Path) -> Vec<LibraryFile> {
    let mut out = Vec::new();
    walk(root, root, 0, &mut out);
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

fn walk(root: &Path, dir: &Path, depth: usize, out: &mut Vec<LibraryFile>) {
    if depth > 6 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        // Follow symlinks: LM Studio users often link model files in from another folder, and the
        // link's own metadata says 0 bytes (seen on a Mac, 2026-12-05). A broken link is skipped.
        let Ok(meta) = std::fs::metadata(&path) else { continue };
        if meta.is_dir() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with('.') {
                walk(root, &path, depth + 1, out);
            }
            continue;
        }
        let file_name = entry.file_name().to_string_lossy().to_string();
        if !file_name.to_ascii_lowercase().ends_with(".gguf") {
            continue;
        }
        let rel: Vec<String> = path
            .strip_prefix(root)
            .map(|r| r.components().map(|c| c.as_os_str().to_string_lossy().to_string()).collect())
            .unwrap_or_default();
        let repo = (rel.len() >= 3).then(|| format!("{}/{}", rel[0], rel[1]));
        out.push(LibraryFile {
            path: path.display().to_string(),
            root: root.display().to_string(),
            repo,
            mmproj: file_name.to_ascii_lowercase().starts_with("mmproj"),
            extra_shard: is_extra_shard(&file_name),
            file_name,
            size: meta.len(),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn linked_model_files_report_the_target_size() {
        let d = tempfile::tempdir().unwrap();
        let store = d.path().join("store");
        std::fs::create_dir_all(&store).unwrap();
        std::fs::write(store.join("real.gguf"), b"123456").unwrap();
        let lib = d.path().join("lib").join("pub").join("repo");
        std::fs::create_dir_all(&lib).unwrap();
        std::os::unix::fs::symlink(store.join("real.gguf"), lib.join("linked.gguf")).unwrap();
        std::os::unix::fs::symlink(store.join("gone.gguf"), lib.join("broken.gguf")).unwrap();
        let files = scan_dir(&d.path().join("lib"));
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].file_name, "linked.gguf");
        assert_eq!(files[0].size, 6);
    }

    #[test]
    fn finds_gguf_files_with_repo_and_flags() {
        let d = tempfile::tempdir().unwrap();
        let repo = d.path().join("unsloth").join("Qwen3.6-GGUF");
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::write(repo.join("Qwen3.6-Q4_K_M.gguf"), b"1234").unwrap();
        std::fs::write(repo.join("mmproj-F16.gguf"), b"12").unwrap();
        std::fs::write(repo.join("big-Q8_0-00001-of-00002.gguf"), b"1").unwrap();
        std::fs::write(repo.join("big-Q8_0-00002-of-00002.gguf"), b"1").unwrap();
        std::fs::write(repo.join("readme.md"), b"x").unwrap();
        std::fs::write(d.path().join("loose.gguf"), b"1").unwrap();
        let files = scan_dir(d.path());
        assert_eq!(files.len(), 5);
        let q = files.iter().find(|f| f.file_name == "Qwen3.6-Q4_K_M.gguf").unwrap();
        assert_eq!(q.repo.as_deref(), Some("unsloth/Qwen3.6-GGUF"));
        assert_eq!(q.size, 4);
        assert!(files.iter().find(|f| f.file_name == "mmproj-F16.gguf").unwrap().mmproj);
        assert!(!files.iter().find(|f| f.file_name.contains("00001")).unwrap().extra_shard);
        assert!(files.iter().find(|f| f.file_name.contains("00002-of")).unwrap().extra_shard);
        assert_eq!(files.iter().find(|f| f.file_name == "loose.gguf").unwrap().repo, None);
    }
}
