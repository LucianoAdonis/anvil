//! Find model files on disk.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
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
    /// Bytes of the whole model: for the first part of a split model, every part found next to
    /// it summed (a 94 GB model in 3 parts read as its 10 MB first part); else `size`.
    #[serde(default)]
    pub model_size: u64,
    /// Parts of a split model found on disk (1 when not split).
    #[serde(default)]
    pub shards: u32,
    /// Parts the split model's name says it has (`-of-00003` -> 3; 1 when not split). Fewer
    /// `shards` than this: an incomplete download that cannot load.
    #[serde(default)]
    pub shards_expected: u32,
    /// Other paths of this same file (hard links, such as the copy LM Studio sees after "Add to
    /// LM Studio"), listed once instead of as more rows (`dedupe_links`).
    #[serde(default)]
    pub also_at: Vec<String>,
}

impl LibraryFile {
    /// A split model with parts missing on disk.
    pub fn incomplete(&self) -> bool {
        !self.extra_shard && self.shards < self.shards_expected
    }
}

/// Collapse paths that are the same file on disk (hard links, or two roots reaching one folder)
/// into one row: the first in `preferred` order keeps the row (pass the Anvil library first),
/// the others go to its `also_at`. `same` decides whether two paths are one file.
pub fn dedupe_links(files: Vec<LibraryFile>, preferred: &[PathBuf], same: impl Fn(&Path, &Path) -> bool) -> Vec<LibraryFile> {
    let rank = |f: &LibraryFile| preferred.iter().position(|p| Path::new(&f.path).starts_with(p)).unwrap_or(preferred.len());
    let mut sorted = files;
    sorted.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| a.path.cmp(&b.path)));
    let mut out: Vec<LibraryFile> = Vec::new();
    for f in sorted {
        // Only files of the same size can be one file; that keeps the comparison cheap.
        if let Some(kept) = out.iter_mut().find(|k| k.size == f.size && k.file_name.eq_ignore_ascii_case(&f.file_name) && same(Path::new(&k.path), Path::new(&f.path))) {
            kept.also_at.push(f.path);
            continue;
        }
        out.push(f);
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

/// Folders where engines keep GGUF files on this machine, that exist.
pub fn default_model_dirs(library_root: &Path) -> Vec<PathBuf> {
    model_dir_candidates(library_root).into_iter().filter(|p| p.is_dir()).collect()
}

/// Known roots before checking the filesystem. Maintenance refuses linked paths.
pub(super) fn model_dir_candidates(library_root: &Path) -> Vec<PathBuf> {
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
    v
}

/// A vision projector rather than a model, by its file name: `mmproj` anywhere in it
/// (`mmproj-F16.gguf`, `gemma-3-12b-mmproj-f16.gguf`, `model.mmproj-Q8_0.gguf`).
pub fn is_projector_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".gguf") && lower.contains("mmproj")
}

/// `(index, total)` from a split part's name (`name-00002-of-00003.gguf` -> `(2, 3)`).
pub fn shard_of(name: &str) -> Option<(u32, u32)> {
    let lower = name.to_ascii_lowercase();
    let stem = lower.strip_suffix(".gguf")?;
    let parts: Vec<&str> = stem.rsplitn(3, '-').collect();
    if parts.len() == 3 && parts[1] == "of" {
        let total = parts[0].parse().ok()?;
        let idx = parts[2].rsplit('-').next()?.parse().ok()?;
        return Some((idx, total));
    }
    None
}

/// Every part of the split model `path` belongs to that exists in its folder, in order (just
/// `path` when it is not split). Engines load the first part and find the rest beside it.
pub fn model_parts(path: &Path) -> Vec<PathBuf> {
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    if shard_of(&name).is_none() {
        return vec![path.to_path_buf()];
    }
    let key = crate::storage::service::model_key(&name).to_ascii_lowercase();
    let total = shard_of(&name).map(|s| s.1);
    let dir = path.parent().unwrap_or(Path::new("."));
    let mut parts: Vec<(u32, PathBuf)> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| {
                    let n = e.file_name().to_string_lossy().to_string();
                    let (idx, t) = shard_of(&n)?;
                    (Some(t) == total && crate::storage::service::model_key(&n).to_ascii_lowercase() == key).then(|| (idx, e.path()))
                })
                .collect()
        })
        .unwrap_or_default();
    parts.sort();
    if parts.is_empty() {
        return vec![path.to_path_buf()];
    }
    parts.into_iter().map(|p| p.1).collect()
}

/// Bytes of the whole model at `path`: all its split parts summed (see `model_parts`).
pub fn model_bytes(path: &Path) -> std::io::Result<u64> {
    let own = std::fs::metadata(path)?.len();
    let parts = model_parts(path);
    if parts.len() <= 1 {
        return Ok(own);
    }
    Ok(parts.iter().map(|p| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)).sum())
}

/// Total bytes and part count for an estimate that requires every part. A later shard,
/// duplicate index, gap, missing file or unreadable size must never yield a partial fit.
pub fn complete_model_bytes(path: &Path) -> Option<(u64, u32)> {
    let split = shard_of(path.file_name()?.to_str()?);
    let count = match split {
        None => 1,
        Some((1, n)) if n > 0 => n,
        _ => return None,
    };
    let parts = model_parts(path);
    if parts.len() != count as usize {
        return None;
    }
    let mut total = 0u64;
    for (i, part) in parts.iter().enumerate() {
        if split.is_some() && shard_of(part.file_name()?.to_str()?) != Some((i as u32 + 1, count)) {
            return None;
        }
        let metadata = std::fs::metadata(part).ok()?;
        if !metadata.is_file() || metadata.len() == 0 {
            return None;
        }
        total = total.checked_add(metadata.len())?;
    }
    Some((total, count))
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
    sum_split_models(&mut out);
    out
}

/// Fill `model_size` and `shards`: the first part of a split model carries the whole model.
fn sum_split_models(files: &mut [LibraryFile]) {
    let group = |f: &LibraryFile| {
        let dir = Path::new(&f.path).parent().map(|p| p.display().to_string()).unwrap_or_default();
        let total = shard_of(&f.file_name).map(|s| s.1).unwrap_or(0);
        format!("{dir}|{}|{total}", crate::storage::service::model_key(&f.file_name).to_ascii_lowercase())
    };
    let keys: Vec<String> = files.iter().map(group).collect();
    let totals: Vec<(u64, u32)> = keys
        .iter()
        .enumerate()
        .map(|(i, k)| {
            if shard_of(&files[i].file_name).is_none() {
                return (files[i].size, 1);
            }
            keys.iter().zip(files.iter()).filter(|(k2, _)| *k2 == k).fold((0, 0), |(b, n), (_, f)| (b + f.size, n + 1))
        })
        .collect();
    for (f, (bytes, n)) in files.iter_mut().zip(totals) {
        f.model_size = if f.extra_shard { f.size } else { bytes };
        f.shards = n;
        f.shards_expected = shard_of(&f.file_name).map_or(1, |s| s.1.max(1));
    }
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
            mmproj: is_projector_name(&file_name),
            extra_shard: is_extra_shard(&file_name),
            file_name,
            size: meta.len(),
            model_size: meta.len(),
            shards: 1,
            shards_expected: 1,
            also_at: Vec::new(),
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
        assert_eq!(q.model_size, 4);
    }

    #[test]
    fn projectors_are_found_by_name_anywhere() {
        assert!(is_projector_name("mmproj-F16.gguf"));
        assert!(is_projector_name("gemma-3-12b-it-mmproj-f16.gguf"));
        assert!(is_projector_name("Model.MMPROJ-Q8_0.gguf"));
        assert!(!is_projector_name("Qwen3-8B-Q4_K_M.gguf"));
        assert!(!is_projector_name("mmproj-notes.txt"));
    }

    #[test]
    fn hard_linked_copies_are_one_row() {
        let lib = PathBuf::from("/lib");
        let lm = PathBuf::from("/lm");
        let f = |path: &str| LibraryFile { path: path.into(), file_name: "a.gguf".into(), size: 5, ..Default::default() };
        let files = vec![f("/lm/u/r/a.gguf"), f("/lib/u/r/a.gguf"), LibraryFile { size: 6, ..f("/lm/x/a.gguf") }];
        let same = |a: &Path, b: &Path| a.ends_with("u/r/a.gguf") && b.ends_with("u/r/a.gguf");
        let out = dedupe_links(files, &[lib, lm], same);
        assert_eq!(out.len(), 2);
        let kept = out.iter().find(|x| x.path == "/lib/u/r/a.gguf").unwrap();
        assert_eq!(kept.also_at, vec!["/lm/u/r/a.gguf".to_string()]);
    }

    #[test]
    fn a_profile_needs_one_readable_file_for_every_index_starting_at_one() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("Model-Q4-00001-of-00003.gguf");
        let last = dir.path().join("Model-Q4-00003-of-00003.gguf");
        std::fs::write(&first, b"12").unwrap();
        std::fs::write(&last, b"345").unwrap();
        assert!(complete_model_bytes(&first).is_none());
        std::fs::write(dir.path().join("Model-Q4-00004-of-00003.gguf"), b"6789").unwrap();
        assert!(complete_model_bytes(&first).is_none(), "a fourth part cannot replace the missing second part");
        std::fs::rename(dir.path().join("Model-Q4-00004-of-00003.gguf"), dir.path().join("Model-Q4-00002-of-00003.gguf")).unwrap();
        assert_eq!(complete_model_bytes(&first), Some((9, 3)));
        assert!(complete_model_bytes(&last).is_none(), "engines need the first part");
        let single = dir.path().join("single.gguf");
        std::fs::write(&single, b"12").unwrap();
        assert_eq!(complete_model_bytes(&single), Some((2, 1)));
        assert!(complete_model_bytes(dir.path()).is_none());
    }

    #[test]
    fn split_models_are_sized_from_every_part() {
        let d = tempfile::tempdir().unwrap();
        let repo = d.path().join("unsloth").join("Big-GGUF");
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::write(repo.join("Big-Q4_K_M-00001-of-00003.gguf"), vec![0u8; 10]).unwrap();
        std::fs::write(repo.join("Big-Q4_K_M-00002-of-00003.gguf"), vec![0u8; 500]).unwrap();
        std::fs::write(repo.join("Big-Q4_K_M-00003-of-00003.gguf"), vec![0u8; 400]).unwrap();
        std::fs::write(repo.join("Big-Q8_0-00001-of-00002.gguf"), vec![0u8; 7]).unwrap();
        std::fs::write(repo.join("mmproj-F16.gguf"), vec![0u8; 3]).unwrap();
        let files = scan_dir(d.path());
        let first = files.iter().find(|f| f.file_name == "Big-Q4_K_M-00001-of-00003.gguf").unwrap();
        assert_eq!((first.size, first.model_size, first.shards), (10, 910, 3));
        let q8 = files.iter().find(|f| f.file_name.starts_with("Big-Q8_0")).unwrap();
        assert_eq!((q8.model_size, q8.shards, q8.shards_expected), (7, 1, 2), "a missing part is not invented");
        assert!(q8.incomplete());
        assert!(!first.incomplete());
        assert_eq!(first.shards_expected, 3);
        let first_path = Path::new(&first.path);
        assert_eq!(model_bytes(first_path).unwrap(), 910);
        assert_eq!(model_parts(first_path).len(), 3);
        assert_eq!(model_parts(&repo.join("mmproj-F16.gguf")).len(), 1);
        assert_eq!(shard_of("x-00002-of-00010.gguf"), Some((2, 10)));
        assert_eq!(shard_of("x-Q4_K_M.gguf"), None);
    }
}
