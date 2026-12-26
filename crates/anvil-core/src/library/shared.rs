//! Shared storage: one copy of each model file, linked into every engine that reads a folder.
//!
//! - `find_duplicates` spots the same model stored more than once (the disk space to win back).
//! - `link_plan` says where each library file should appear for each engine.
//! - `dedupe_into_links` replaces a verified duplicate with a hard link to the library copy.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::link::{self, LinkMode};
use super::scan::LibraryFile;
use crate::{Error, Result};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DuplicateGroup {
    pub file_name: String,
    pub size: u64,
    /// Every path holding this file, sorted.
    pub paths: Vec<String>,
    /// Bytes that one copy would save: size * (paths.len() - 1), but 0 for copies that are
    /// already hard links of each other is not known here (see `same_inode`).
    pub wasted_bytes: u64,
}

/// Group files that are the same model stored more than once: same file name (case-insensitive)
/// and same size, in at least two different paths. Vision projectors (`mmproj`) count like any
/// other file. Groups are sorted by `wasted_bytes` descending, then file name; `paths` sorted;
/// `file_name` is the name as found in the first path (after sorting).
pub fn find_duplicates(files: &[LibraryFile]) -> Vec<DuplicateGroup> {
    // Group by (lowercase filename, size)
    let mut groups: std::collections::HashMap<(String, u64), Vec<String>> = std::collections::HashMap::new();
    
    for file in files {
        let key = (file.file_name.to_lowercase(), file.size);
        groups.entry(key).or_default().push(file.path.clone());
    }

    let mut result: Vec<DuplicateGroup> = Vec::new();

    for ((lower_name, size), paths) in groups {
        // Keep only groups with at least two distinct paths
        let mut distinct_paths: Vec<String> = paths.into_iter().collect::<std::collections::HashSet<_>>().into_iter().collect();
        
        if distinct_paths.len() < 2 {
            continue;
        }

        // Sort the paths
        distinct_paths.sort();

        // Get file_name from the first path (after sorting)
        let first_path = &distinct_paths[0];
        let file_name_from_path = Path::new(first_path)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| lower_name.clone());

        // Calculate wasted bytes: size * (paths.len() - 1)
        let wasted_bytes = size * (distinct_paths.len() as u64 - 1);

        result.push(DuplicateGroup {
            file_name: file_name_from_path,
            size,
            paths: distinct_paths,
            wasted_bytes,
        });
    }

    // Sort groups by wasted_bytes descending then file_name ascending
    result.sort_by(|a, b| {
        b.wasted_bytes.cmp(&a.wasted_bytes).then_with(|| a.file_name.cmp(&b.file_name))
    });

    result
}

/// Drop paths that are hard links of a path already in the group (they take no extra space),
/// recompute `wasted_bytes`, and drop groups left with a single real copy. `is_same(a, b)` tells
/// whether two paths are the same file on disk.
pub fn collapse_linked(groups: Vec<DuplicateGroup>, is_same: impl Fn(&str, &str) -> bool) -> Vec<DuplicateGroup> {
    let mut out: Vec<DuplicateGroup> = groups
        .into_iter()
        .filter_map(|mut g| {
            let mut distinct: Vec<String> = Vec::new();
            for p in &g.paths {
                if !distinct.iter().any(|d| is_same(d, p)) {
                    distinct.push(p.clone());
                }
            }
            if distinct.len() < 2 {
                return None;
            }
            g.wasted_bytes = g.size * (distinct.len() as u64 - 1);
            g.paths = distinct;
            Some(g)
        })
        .collect();
    out.sort_by(|a, b| b.wasted_bytes.cmp(&a.wasted_bytes).then_with(|| a.file_name.cmp(&b.file_name)));
    out
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LinkTarget {
    pub source: String,
    pub target: String,
}

/// Where each library file should appear in LM Studio's models folder
/// (`<lmstudio_models>/<publisher>/<repo>/<file>`), for files under `library_root` whose `repo`
/// is known. Files whose repo is unknown go to `<lmstudio_models>/anvil/library/<file>`.
/// Extra shards are included (split models need every part). Files that already live under
/// `lmstudio_models` are skipped.
pub fn link_plan(files: &[LibraryFile], library_root: &Path, lmstudio_models: &Path) -> Vec<LinkTarget> {
    let mut out = Vec::new();
    for f in files {
        let p = Path::new(&f.path);
        if !p.starts_with(library_root) || p.starts_with(lmstudio_models) {
            continue;
        }
        let rel: PathBuf = match &f.repo {
            Some(r) => r.split('/').collect::<PathBuf>().join(&f.file_name),
            None => PathBuf::from("anvil").join("library").join(&f.file_name),
        };
        out.push(LinkTarget { source: f.path.clone(), target: lmstudio_models.join(rel).display().to_string() });
    }
    out
}

/// Lowercase hex, as release files and sums files write a SHA-256.
pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// SHA-256 of a file, streamed.
pub fn sha256_file(path: &Path) -> Result<String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut f = std::fs::File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 8 << 20];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(hex(&h.finalize()))
}

/// Replace `duplicate` with a hard link to `keep`, only after checking both files have the same
/// size and SHA-256. The duplicate is renamed aside first and restored if linking fails, so a
/// failure never loses the file.
pub fn dedupe_into_links(keep: &Path, duplicate: &Path) -> Result<LinkMode> {
    let (a, b) = (std::fs::metadata(keep)?, std::fs::metadata(duplicate)?);
    if a.len() != b.len() {
        return Err(Error::Invalid("the files differ in size".into()));
    }
    if sha256_file(keep)? != sha256_file(duplicate)? {
        return Err(Error::Invalid("the files have the same name and size but different contents".into()));
    }
    if super::adopt::is_same_file(keep, duplicate) {
        return Ok(LinkMode::Existing);
    }
    // Link the real file when `keep` is a symlink (a relative one would break beside `duplicate`).
    let keep = std::fs::canonicalize(keep)?;
    let aside = duplicate.with_extension("anvil-dedupe");
    std::fs::rename(duplicate, &aside)?;
    match std::fs::hard_link(&keep, duplicate) {
        Ok(()) => {
            std::fs::remove_file(&aside)?;
            Ok(LinkMode::HardLink)
        }
        Err(e) => {
            std::fs::rename(&aside, duplicate)?;
            Err(Error::Other(format!("could not link (different drive?): {e}")))
        }
    }
}

/// Link every planned file into place (hard link, else symlink; never copies).
pub fn apply_links(plan: &[LinkTarget]) -> Vec<(LinkTarget, std::result::Result<LinkMode, String>)> {
    plan.iter()
        .map(|t| (t.clone(), link::expose(Path::new(&t.source), Path::new(&t.target), false).map_err(|e| e.to_string())))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f(path: &str, name: &str, size: u64, repo: Option<&str>) -> LibraryFile {
        LibraryFile {
            path: path.into(),
            root: "/r".into(),
            repo: repo.map(str::to_string),
            file_name: name.into(),
            size,
            mmproj: name.starts_with("mmproj"),
            extra_shard: false,
            model_size: size,
            shards: 1,
            ..Default::default()
        }
    }

    #[test]
    fn finds_duplicates_by_name_and_size() {
        let files = vec![
            f("/lm/u/Q/Qwen-Q4.gguf", "Qwen-Q4.gguf", 20, Some("u/Q")),
            f("/ai/u/Q/qwen-q4.gguf", "qwen-q4.gguf", 20, Some("u/Q")),
            f("/anvil/u/Q/Qwen-Q4.gguf", "Qwen-Q4.gguf", 20, Some("u/Q")),
            f("/lm/x/y/small.gguf", "small.gguf", 5, None),
            f("/ai/x/y/small.gguf", "small.gguf", 5, None),
            f("/ai/x/y/other.gguf", "other.gguf", 5, None),
            f("/lm/x/y/diffsize.gguf", "diffsize.gguf", 7, None),
            f("/ai/x/y/diffsize.gguf", "diffsize.gguf", 8, None),
        ];
        let d = find_duplicates(&files);
        assert_eq!(d.len(), 2);
        assert_eq!(d[0].wasted_bytes, 40);
        assert_eq!(d[0].paths, vec!["/ai/u/Q/qwen-q4.gguf", "/anvil/u/Q/Qwen-Q4.gguf", "/lm/u/Q/Qwen-Q4.gguf"]);
        assert_eq!(d[0].file_name, "qwen-q4.gguf");
        assert_eq!(d[0].size, 20);
        assert_eq!(d[1].file_name, "small.gguf");
        assert_eq!(d[1].wasted_bytes, 5);
        assert!(find_duplicates(&[]).is_empty());
    }

    #[test]
    fn hard_linked_copies_are_not_duplicates() {
        let g = |paths: &[&str]| DuplicateGroup {
            file_name: "m.gguf".into(),
            size: 10,
            paths: paths.iter().map(|p| p.to_string()).collect(),
            wasted_bytes: 10 * (paths.len() as u64 - 1),
        };
        // "/lib/m" and "/lm/m" are one file (adopted with a hard link); "/ai/m" is a real copy.
        let same = |a: &str, b: &str| a == b || (a.starts_with("/lib") && b.starts_with("/lm")) || (a.starts_with("/lm") && b.starts_with("/lib"));
        let out = collapse_linked(vec![g(&["/ai/m", "/lib/m", "/lm/m"]), g(&["/lib/m", "/lm/m"])], same);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].paths, vec!["/ai/m", "/lib/m"]);
        assert_eq!(out[0].wasted_bytes, 10);
    }

    #[test]
    fn same_path_twice_is_not_a_duplicate() {
        let files = vec![f("/a/m.gguf", "m.gguf", 3, None), f("/a/m.gguf", "m.gguf", 3, None)];
        assert!(find_duplicates(&files).is_empty());
    }

    #[test]
    fn plans_links_into_lm_studio() {
        let root = Path::new("/home/me/Anvil/models");
        let lm = Path::new("/home/me/.lmstudio/models");
        let files = vec![
            f("/home/me/Anvil/models/unsloth/Qwen-GGUF/q.gguf", "q.gguf", 1, Some("unsloth/Qwen-GGUF")),
            f("/home/me/Anvil/models/loose.gguf", "loose.gguf", 1, None),
            f("/c/ai/models/x/y/z.gguf", "z.gguf", 1, Some("x/y")),
        ];
        let plan = link_plan(&files, root, lm);
        assert_eq!(plan.len(), 2);
        assert!(plan[0].target.replace('\\', "/").ends_with(".lmstudio/models/unsloth/Qwen-GGUF/q.gguf"));
        assert!(plan[1].target.replace('\\', "/").ends_with(".lmstudio/models/anvil/library/loose.gguf"));
    }

    #[test]
    fn dedupe_links_identical_files_and_refuses_different_ones() {
        let d = tempfile::tempdir().unwrap();
        let keep = d.path().join("keep.gguf");
        let dup = d.path().join("dup.gguf");
        std::fs::write(&keep, b"same bytes").unwrap();
        std::fs::write(&dup, b"same bytes").unwrap();
        assert_eq!(dedupe_into_links(&keep, &dup).unwrap(), LinkMode::HardLink);
        assert_eq!(std::fs::read(&dup).unwrap(), b"same bytes");
        let other = d.path().join("other.gguf");
        std::fs::write(&other, b"diff bytes").unwrap();
        assert!(dedupe_into_links(&keep, &other).is_err());
        assert_eq!(std::fs::read(&other).unwrap(), b"diff bytes", "never lost");
    }
}
