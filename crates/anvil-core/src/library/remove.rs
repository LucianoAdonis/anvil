//! Delete a model from disk to free space, and say first how much that really frees.
//!
//! A model goes with every part of a split model and with its vision projector when no other
//! model in the folder uses it. The library hard-links files into engine folders (LM Studio)
//! instead of copying them, so a file's data stays on disk while any of its names is left:
//! the plan removes every name the library knows (`LibraryFile::also_at`), and on macOS and
//! Linux it also notices names outside the scanned folders (more links than it found), in
//! which case it cannot promise the space.
//!
//! Files are deleted, not moved to the Trash or Recycle Bin: models are large and a Trash that
//! keeps them frees nothing. The UI asks first and lists every file.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::relocate::{engine_folder_name, in_use, prune_empty, same_path};
use super::scan::{self, LibraryFile};
use crate::{Error, Result};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RemoveItem {
    pub path: String,
    pub size: u64,
    /// Another name of a file already listed (a hard link): removing it frees no more space.
    pub link: bool,
    pub projector: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RemovePlan {
    /// Every path that is deleted: the model's parts, its projector, and their other names.
    pub items: Vec<RemoveItem>,
    /// Bytes the disk gets back.
    pub freed_bytes: u64,
    /// A projector kept because another model in the folder uses it.
    pub kept_projectors: Vec<String>,
    /// Engines whose own folder held a name of the model: they stop seeing it.
    pub engines: Vec<String>,
    /// Some file has names outside the folders Anvil scans (macOS and Linux tell): their data
    /// stays on disk until those are removed too, so `freed_bytes` may not come back.
    pub unseen_links: bool,
    /// Profiles that point at the model (filled by the caller): they will not start until
    /// pointed at another file.
    #[serde(default)]
    pub profiles: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct RemoveOutcome {
    pub removed: Vec<String>,
    /// Paths that could not be deleted, with why.
    pub failed: Vec<(String, String)>,
    pub freed_bytes: u64,
}

/// Names of one file the OS counts (hard links), when it can tell.
fn link_count(path: &Path) -> Option<u64> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        std::fs::metadata(path).ok().map(|m| m.nlink())
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        None
    }
}

/// Plan deleting `file` (a row of the library; `all` is the whole library, hard links folded
/// into `also_at` by `scan::dedupe_links`).
pub fn plan(file: &LibraryFile, all: &[LibraryFile]) -> Result<RemovePlan> {
    let src = PathBuf::from(&file.path);
    if !src.is_file() {
        return Err(Error::Invalid(format!("{} is not on disk any more; rescan the library", file.path)));
    }
    let row_of = |p: &str| all.iter().find(|f| same_path(&f.path, p));
    let mut items: Vec<RemoveItem> = Vec::new();
    let mut freed = 0u64;
    let mut unseen = false;
    let mut add = |path: &Path, projector: bool, items: &mut Vec<RemoveItem>| -> Result<()> {
        let p = path.to_string_lossy().to_string();
        let size = std::fs::metadata(path).map_err(|e| Error::io_at(path, e))?.len();
        let links: Vec<String> = row_of(&p).map(|r| r.also_at.clone()).unwrap_or_default();
        if link_count(path).is_some_and(|n| n > 1 + links.len() as u64) {
            unseen = true;
        }
        freed += size;
        items.push(RemoveItem { path: p, size, link: false, projector });
        for l in links {
            items.push(RemoveItem { path: l, size, link: true, projector });
        }
        Ok(())
    };

    let parts = if file.mmproj { vec![src.clone()] } else { scan::model_parts(&src) };
    for p in &parts {
        add(p, file.mmproj, &mut items)?;
    }

    // Its projector goes too when no other model in the folder stays.
    let mut kept = Vec::new();
    if !file.mmproj {
        let folder = src.parent().unwrap_or(Path::new(""));
        let in_folder = |f: &&LibraryFile| Path::new(&f.path).parent().is_some_and(|d| d == folder);
        let going = |f: &LibraryFile| parts.iter().any(|p| same_path(&p.to_string_lossy(), &f.path));
        let others_stay = all.iter().filter(in_folder).any(|f| !f.mmproj && !going(f));
        for proj in all.iter().filter(in_folder).filter(|f| f.mmproj) {
            if others_stay {
                kept.push(proj.path.clone());
            } else {
                add(Path::new(&proj.path), true, &mut items)?;
            }
        }
    }

    let mut engines: Vec<String> = Vec::new();
    for it in &items {
        if let Some(e) = engine_folder_name(&it.path) {
            if !engines.iter().any(|x| x == e) {
                engines.push(e.to_string());
            }
        }
    }
    Ok(RemovePlan { items, freed_bytes: if unseen { 0 } else { freed }, kept_projectors: kept, engines, unseen_links: unseen, profiles: vec![] })
}

/// Carry out `plan` (made just before). Refuses when an engine holds a file open (Windows),
/// before anything is deleted. Emptied folders under `root` (the folder the model was found
/// in) are removed, never `root` itself.
pub fn run(plan: &RemovePlan, root: &Path) -> Result<RemoveOutcome> {
    let busy: Vec<&str> = plan.items.iter().filter(|i| in_use(Path::new(&i.path))).map(|i| i.path.as_str()).collect();
    if !busy.is_empty() {
        return Err(Error::Invalid(format!("{} is open in a running engine; unload the model or stop the engine first", busy.join(", "))));
    }
    let mut out = RemoveOutcome::default();
    for it in &plan.items {
        let p = Path::new(&it.path);
        match std::fs::remove_file(p) {
            Ok(()) => out.removed.push(it.path.clone()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => out.removed.push(it.path.clone()),
            Err(e) => out.failed.push((it.path.clone(), e.to_string())),
        }
    }
    // Space comes back for a file once every one of its names is gone: a file's other names
    // follow it in the plan (`link`).
    let gone = |path: &str| out.removed.iter().any(|r| same_path(r, path));
    if !plan.unseen_links {
        for (n, it) in plan.items.iter().enumerate().filter(|(_, i)| !i.link) {
            let names = std::iter::once(it).chain(plan.items[n + 1..].iter().take_while(|i| i.link));
            if names.into_iter().all(|i| gone(&i.path)) {
                out.freed_bytes += it.size;
            }
        }
    }
    if let Some(dir) = plan.items.first().and_then(|i| Path::new(&i.path).parent()) {
        prune_empty(dir, root);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::adopt;

    fn write(p: &Path, bytes: usize) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, vec![7u8; bytes]).unwrap();
    }

    fn lib(roots: &[PathBuf]) -> Vec<LibraryFile> {
        let files = roots.iter().flat_map(|r| scan::scan_dir(r)).collect();
        scan::dedupe_links(files, roots, adopt::is_same_file)
    }

    fn row<'a>(all: &'a [LibraryFile], name: &str) -> &'a LibraryFile {
        all.iter().find(|f| f.file_name == name).unwrap()
    }

    #[test]
    fn takes_every_part_and_the_projector_when_nothing_else_uses_it() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("unsloth").join("Big-GGUF");
        write(&dir.join("Big-Q4-00001-of-00002.gguf"), 10);
        write(&dir.join("Big-Q4-00002-of-00002.gguf"), 20);
        write(&dir.join("mmproj-F16.gguf"), 5);
        let all = lib(&[root.path().to_path_buf()]);
        let p = plan(row(&all, "Big-Q4-00001-of-00002.gguf"), &all).unwrap();
        assert_eq!(p.items.len(), 3);
        assert_eq!(p.freed_bytes, 35);
        assert!(p.kept_projectors.is_empty() && p.engines.is_empty() && !p.unseen_links);
        let out = run(&p, root.path()).unwrap();
        assert_eq!((out.removed.len(), out.freed_bytes), (3, 35));
        assert!(out.failed.is_empty());
        assert!(!dir.exists(), "emptied folders go");
        assert!(root.path().exists(), "the library folder itself stays");
    }

    #[test]
    fn keeps_a_projector_another_model_in_the_folder_uses() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("g").join("Gemma-GGUF");
        write(&dir.join("Gemma-Q4.gguf"), 10);
        write(&dir.join("Gemma-Q8.gguf"), 20);
        write(&dir.join("mmproj-F16.gguf"), 5);
        let all = lib(&[root.path().to_path_buf()]);
        let p = plan(row(&all, "Gemma-Q4.gguf"), &all).unwrap();
        assert_eq!(p.items.len(), 1);
        assert_eq!(p.freed_bytes, 10);
        assert_eq!(p.kept_projectors.len(), 1);
        run(&p, root.path()).unwrap();
        assert!(dir.join("Gemma-Q8.gguf").exists() && dir.join("mmproj-F16.gguf").exists());
    }

    #[test]
    fn removes_every_hard_link_the_library_knows_so_the_space_comes_back() {
        let lib_root = tempfile::tempdir().unwrap();
        let lms = tempfile::tempdir().unwrap();
        let lms_root = lms.path().join(".lmstudio").join("models");
        let model = lib_root.path().join("q").join("Qwen-GGUF").join("Qwen-Q4.gguf");
        write(&model, 64);
        let link = lms_root.join("q").join("Qwen-GGUF").join("Qwen-Q4.gguf");
        std::fs::create_dir_all(link.parent().unwrap()).unwrap();
        std::fs::hard_link(&model, &link).unwrap();
        let all = lib(&[lib_root.path().to_path_buf(), lms_root.clone()]);
        let p = plan(row(&all, "Qwen-Q4.gguf"), &all).unwrap();
        assert_eq!(p.items.len(), 2, "the model and LM Studio's name for it");
        assert!(p.items[1].link);
        assert_eq!(p.freed_bytes, 64, "counted once");
        assert_eq!(p.engines, ["LM Studio"]);
        let out = run(&p, lib_root.path()).unwrap();
        assert_eq!(out.freed_bytes, 64);
        assert!(!model.exists() && !link.exists());
    }

    #[cfg(unix)]
    #[test]
    fn promises_no_space_when_a_name_lives_outside_the_scanned_folders() {
        let root = tempfile::tempdir().unwrap();
        let hidden = tempfile::tempdir().unwrap();
        let model = root.path().join("a").join("A-GGUF").join("A-Q4.gguf");
        write(&model, 8);
        std::fs::hard_link(&model, hidden.path().join("A-Q4.gguf")).unwrap();
        let all = lib(&[root.path().to_path_buf()]);
        let p = plan(row(&all, "A-Q4.gguf"), &all).unwrap();
        assert!(p.unseen_links);
        assert_eq!(p.freed_bytes, 0);
        assert_eq!(run(&p, root.path()).unwrap().freed_bytes, 0);
        assert!(hidden.path().join("A-Q4.gguf").exists(), "never touches files outside the plan");
    }

    #[test]
    fn a_file_that_is_gone_already_is_an_error_before_anything_is_deleted() {
        let root = tempfile::tempdir().unwrap();
        let model = root.path().join("m.gguf");
        write(&model, 4);
        let all = lib(&[root.path().to_path_buf()]);
        let f = row(&all, "m.gguf").clone();
        std::fs::remove_file(&model).unwrap();
        assert!(plan(&f, &all).is_err());
    }
}
