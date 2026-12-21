//! Move a model (or a llama.cpp build) to another folder or drive instead of deleting it to
//! free space.
//!
//! A model moves with everything it needs: every part of a split model, and the vision
//! projector next to it (moved when nothing else in that folder uses it, else copied). Its path
//! under the folder it was found in is kept, so `C:\ai\models\unsloth\Qwen.gguf` moved to
//! `E:\Anvil\models` lands at `E:\Anvil\models\unsloth\Qwen.gguf`.
//!
//! - Same drive: a rename, instant.
//! - Another drive: each file is copied to `<target>.anvil-part`, synced, checked for size and
//!   renamed into place. The originals are removed only after every copy is in place, so a
//!   failure or a stop leaves the model where it was (and removes the partial copies).
//!
//! Before anything moves, a file that another program holds open (an engine that has the
//! model loaded, on Windows) stops the move with a message, instead of a copy that can never
//! remove its source. The caller then points profiles at the new paths
//! ([`rewrite_profile`]) and adds the destination to the scanned folders when it is new, so
//! the moved model stays in the library.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};

use super::scan::{self, LibraryFile};
use crate::profiles::Profile;
use crate::{Error, Result};

/// What happens to one file.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MoveAction {
    Move,
    /// A projector other models in its folder still use: copied, the original stays.
    Copy,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MoveItem {
    pub from: String,
    pub to: String,
    pub size: u64,
    pub action: MoveAction,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MovePlan {
    pub items: Vec<MoveItem>,
    /// Bytes written to the destination (everything when it is another drive, else only copies).
    pub total_bytes: u64,
    /// Bytes freed where the model was.
    pub freed_bytes: u64,
    pub dest_root: String,
    /// The destination is on the same drive: the move is a rename and takes no time.
    pub same_drive: bool,
    /// The destination is not a folder Anvil scans yet; it is added so the model stays listed.
    pub adds_folder: bool,
    /// Other paths of this same file (hard links, such as LM Studio's copy). After a move to
    /// another drive they keep their own copy of the data, so the space they hold is not freed.
    pub linked_elsewhere: Vec<String>,
    /// The model sits in an engine's own folder (LM Studio): that engine stops seeing it.
    pub leaves_engine_folder: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MoveOutcome {
    /// `(old path, new path)` of every file that moved or was copied.
    pub moved: Vec<(String, String)>,
    /// The new path of the model itself (the row that was picked).
    pub new_path: String,
    /// Originals that could not be removed after the copy (the copy is in place and used).
    pub left_behind: Vec<String>,
    /// Profiles that now point at the new paths (filled by the caller).
    #[serde(default)]
    pub profiles_updated: Vec<String>,
    /// The destination was added to the scanned folders (filled by the caller).
    #[serde(default)]
    pub folder_added: bool,
}

/// Progress of a move: bytes written so far, of `total`, and the file being written.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct MoveProgress {
    pub done: u64,
    pub total: u64,
    pub file: String,
}

/// Paths compare without regard to separators, and case-insensitively on Windows.
pub fn same_path(a: &str, b: &str) -> bool {
    let norm = |s: &str| {
        let t = s.replace('\\', "/");
        let t = t.trim_end_matches('/').to_string();
        if cfg!(windows) || t.as_bytes().get(1) == Some(&b':') { t.to_ascii_lowercase() } else { t }
    };
    norm(a) == norm(b)
}

fn under(path: &Path, root: &Path) -> bool {
    let p = path.to_string_lossy().replace('\\', "/");
    let r = root.to_string_lossy().replace('\\', "/");
    let r = r.trim_end_matches('/');
    let (p, r) = if cfg!(windows) || r.as_bytes().get(1) == Some(&b':') { (p.to_ascii_lowercase(), r.to_ascii_lowercase()) } else { (p, r.to_string()) };
    p == r || p.starts_with(&format!("{r}/"))
}

/// The engine whose own folder holds `root`, when it is one (moving out of it hides the model
/// from that engine).
pub fn engine_folder_name(root: &str) -> Option<&'static str> {
    let r = root.replace('\\', "/").to_ascii_lowercase();
    if r.contains("/.lmstudio/") || r.ends_with("/.lmstudio/models") || r.contains("/lm-studio/") {
        Some("LM Studio")
    } else if r.contains("/.cache/llama.cpp") {
        Some("llama.cpp's download cache")
    } else if r.contains("/.ollama/") {
        Some("Ollama")
    } else {
        None
    }
}

/// Plan moving `file` (a row of the library, `all` being the whole library) into `dest_root`.
/// `scanned` are the folders the library scans now; `same_drive` tells whether two existing
/// paths are on one volume (`adopt::same_drive`). Reads nothing but the folder of the model.
pub fn plan(file: &LibraryFile, all: &[LibraryFile], dest_root: &Path, scanned: &[PathBuf], same_drive: impl Fn(&Path, &Path) -> bool) -> Result<MovePlan> {
    let src = PathBuf::from(&file.path);
    let root = PathBuf::from(&file.root);
    if !src.is_file() {
        return Err(Error::Invalid(format!("{} is not on disk any more; rescan the library", file.path)));
    }
    if dest_root.as_os_str().is_empty() || !dest_root.is_absolute() {
        return Err(Error::Invalid("pick a full folder path to move the model to".into()));
    }
    let rel_dir = src.parent().and_then(|p| p.strip_prefix(&root).ok()).map(Path::to_path_buf).unwrap_or_default();
    let dest_dir = dest_root.join(&rel_dir);
    if under(&dest_dir, src.parent().unwrap_or(&root)) && under(src.parent().unwrap_or(&root), &dest_dir) {
        return Err(Error::Invalid("the model is already in that folder".into()));
    }

    // The model's own files: every part of a split model.
    let parts = scan::model_parts(&src);
    let mut items: Vec<MoveItem> = Vec::new();
    for p in &parts {
        let size = std::fs::metadata(p).map_err(|e| Error::io_at(p, e))?.len();
        let name = p.file_name().unwrap_or_default();
        items.push(MoveItem { from: p.to_string_lossy().into(), to: dest_dir.join(name).to_string_lossy().into(), size, action: MoveAction::Move });
    }

    // A projector next to it goes along: moved when no other model in the folder stays, else copied.
    let folder = src.parent().unwrap_or(&root);
    let in_folder = |f: &&LibraryFile| Path::new(&f.path).parent().is_some_and(|d| d == folder);
    let moving = |f: &LibraryFile| parts.iter().any(|p| same_path(&p.to_string_lossy(), &f.path));
    if !file.mmproj {
        let others_stay = all.iter().filter(in_folder).any(|f| !f.mmproj && !moving(f));
        for proj in all.iter().filter(in_folder).filter(|f| f.mmproj) {
            let name = Path::new(&proj.path).file_name().unwrap_or_default();
            let size = std::fs::metadata(&proj.path).map(|m| m.len()).unwrap_or(proj.size);
            let action = if others_stay { MoveAction::Copy } else { MoveAction::Move };
            items.push(MoveItem { from: proj.path.clone(), to: dest_dir.join(name).to_string_lossy().into(), size, action });
        }
    }

    for it in &items {
        if Path::new(&it.to).exists() {
            return Err(Error::Invalid(format!("{} already exists; move or remove it first", it.to)));
        }
    }

    // Same drive: the nearest existing folder of the destination tells.
    let mut probe = dest_dir.clone();
    while !probe.exists() {
        match probe.parent() {
            Some(p) if p != probe => probe = p.to_path_buf(),
            _ => break,
        }
    }
    let same = probe.exists() && same_drive(&src, &probe);
    let total_bytes = items.iter().filter(|i| !same || i.action == MoveAction::Copy).map(|i| i.size).sum();
    let freed_bytes = if same { 0 } else { items.iter().filter(|i| i.action == MoveAction::Move).map(|i| i.size).sum() };
    let adds_folder = !scanned.iter().any(|s| under(&dest_dir, s));
    Ok(MovePlan {
        items,
        total_bytes,
        freed_bytes,
        dest_root: dest_root.to_string_lossy().into(),
        same_drive: same,
        adds_folder,
        linked_elsewhere: if same { vec![] } else { file.also_at.clone() },
        leaves_engine_folder: engine_folder_name(&file.root).map(str::to_string),
    })
}

/// True when another program holds `path` open so that it cannot be removed (Windows: an
/// engine with the model loaded). Elsewhere a loaded model can move; the engine keeps its copy
/// in memory until it is restarted.
pub fn in_use(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // No sharing at all: fails while any other handle is open.
        match std::fs::OpenOptions::new().read(true).share_mode(0).open(path) {
            Ok(_) => false,
            Err(e) => e.raw_os_error() == Some(32), // ERROR_SHARING_VIOLATION
        }
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
}

fn part_path(target: &Path) -> PathBuf {
    let mut s = target.as_os_str().to_owned();
    s.push(".anvil-part");
    PathBuf::from(s)
}

const CHUNK: usize = 8 << 20;

fn copy_with_progress(from: &Path, to: &Path, done: &mut u64, total: u64, cancel: &AtomicBool, progress: &mut dyn FnMut(MoveProgress)) -> Result<()> {
    let mut src = std::fs::File::open(from).map_err(|e| Error::io_at(from, e))?;
    let mut dst = std::fs::File::create(to).map_err(|e| Error::io_at(to, e))?;
    let mut buf = vec![0u8; CHUNK];
    let name = from.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let mut last = std::time::Instant::now();
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(Error::Other("stopped".into()));
        }
        let n = src.read(&mut buf).map_err(|e| Error::io_at(from, e))?;
        if n == 0 {
            break;
        }
        dst.write_all(&buf[..n]).map_err(|e| Error::io_at(to, e))?;
        *done += n as u64;
        if last.elapsed().as_millis() >= 250 {
            progress(MoveProgress { done: *done, total, file: name.clone() });
            last = std::time::Instant::now();
        }
    }
    dst.sync_all().map_err(|e| Error::io_at(to, e))?;
    progress(MoveProgress { done: *done, total, file: name });
    Ok(())
}

/// Remove `dir` and its parents while they are empty, stopping at `stop` (never removed).
pub(crate) fn prune_empty(dir: &Path, stop: &Path) {
    let mut d = dir.to_path_buf();
    while under(&d, stop) && !same_path(&d.to_string_lossy(), &stop.to_string_lossy()) {
        if std::fs::remove_dir(&d).is_err() {
            break;
        }
        match d.parent() {
            Some(p) => d = p.to_path_buf(),
            None => break,
        }
    }
}

/// Carry out `plan` (from [`plan`], made just before). `root` is the folder the model was found
/// in: emptied folders under it are removed, never the root itself.
pub fn run(plan: &MovePlan, root: &Path, cancel: &AtomicBool, progress: &mut dyn FnMut(MoveProgress)) -> Result<MoveOutcome> {
    for it in plan.items.iter().filter(|i| i.action == MoveAction::Move) {
        if in_use(Path::new(&it.from)) {
            return Err(Error::Invalid(format!(
                "{} is open in another program (an engine with this model loaded?). Stop or unload it, then move it.",
                Path::new(&it.from).file_name().unwrap_or_default().to_string_lossy()
            )));
        }
    }
    for it in &plan.items {
        if Path::new(&it.to).exists() {
            return Err(Error::Invalid(format!("{} already exists; move or remove it first", it.to)));
        }
        if let Some(d) = Path::new(&it.to).parent() {
            std::fs::create_dir_all(d).map_err(|e| Error::io_at(d, e))?;
        }
    }
    let new_path = plan.items.first().map(|i| i.to.clone()).unwrap_or_default();
    let mut moved = Vec::new();

    if plan.same_drive {
        // Renames first; a copy only for a projector that stays.
        let mut done_renames: Vec<(&MoveItem, bool)> = Vec::new();
        let mut written = 0;
        let r: Result<()> = (|| {
            for it in &plan.items {
                match it.action {
                    MoveAction::Move => {
                        std::fs::rename(&it.from, &it.to).map_err(|e| Error::io_at(Path::new(&it.from), e))?;
                        done_renames.push((it, true));
                    }
                    MoveAction::Copy => {
                        let part = part_path(Path::new(&it.to));
                        let r = copy_with_progress(Path::new(&it.from), &part, &mut written, plan.total_bytes, cancel, progress)
                            .and_then(|_| std::fs::rename(&part, &it.to).map_err(|e| Error::io_at(&part, e)));
                        if r.is_err() {
                            let _ = std::fs::remove_file(&part);
                        }
                        r?;
                        done_renames.push((it, false));
                    }
                }
            }
            Ok(())
        })();
        if let Err(e) = r {
            for (it, renamed) in done_renames.into_iter().rev() {
                if renamed {
                    let _ = std::fs::rename(&it.to, &it.from);
                } else {
                    let _ = std::fs::remove_file(&it.to);
                }
            }
            return Err(e);
        }
        moved.extend(plan.items.iter().map(|i| (i.from.clone(), i.to.clone())));
        if let Some(d) = plan.items.first().and_then(|i| Path::new(&i.from).parent()) {
            prune_empty(d, root);
        }
        return Ok(MoveOutcome { moved, new_path, left_behind: vec![], profiles_updated: vec![], folder_added: false });
    }

    // Another drive: copy everything, then remove the originals.
    let mut placed: Vec<PathBuf> = Vec::new();
    let mut written = 0;
    for it in &plan.items {
        let to = Path::new(&it.to);
        let part = part_path(to);
        let r = copy_with_progress(Path::new(&it.from), &part, &mut written, plan.total_bytes, cancel, progress).and_then(|_| {
            let got = std::fs::metadata(&part).map_err(|e| Error::io_at(&part, e))?.len();
            if got != it.size {
                return Err(Error::Other(format!("the copy of {} has {got} bytes, expected {}", it.from, it.size)));
            }
            std::fs::rename(&part, to).map_err(|e| Error::io_at(&part, e))
        });
        if let Err(e) = r {
            let _ = std::fs::remove_file(&part);
            for p in &placed {
                let _ = std::fs::remove_file(p);
            }
            if let Some(d) = to.parent() {
                prune_empty(d, Path::new(&plan.dest_root));
            }
            return Err(e);
        }
        placed.push(to.to_path_buf());
    }
    let mut left_behind = Vec::new();
    for it in &plan.items {
        moved.push((it.from.clone(), it.to.clone()));
        if it.action == MoveAction::Move && std::fs::remove_file(&it.from).is_err() {
            left_behind.push(it.from.clone());
        }
    }
    if let Some(d) = plan.items.first().and_then(|i| Path::new(&i.from).parent()) {
        prune_empty(d, root);
    }
    Ok(MoveOutcome { moved, new_path, left_behind, profiles_updated: vec![], folder_added: false })
}

/// Point a profile's model, draft model and projector at their new paths. True when it changed.
pub fn rewrite_profile(p: &mut Profile, moved: &[(String, String)]) -> bool {
    let swap = |v: &mut String| -> bool {
        match moved.iter().find(|(from, _)| same_path(from, v)) {
            Some((_, to)) => {
                *v = to.clone();
                true
            }
            None => false,
        }
    };
    let mut changed = swap(&mut p.model);
    if let Some(d) = p.draft_model.as_mut() {
        changed |= swap(d);
    }
    if let Some(m) = p.mmproj.as_mut() {
        changed |= swap(m);
    }
    changed
}

/// Move a folder (a llama.cpp build) to `to`, which must not exist: a rename on the same drive,
/// else a copy of every file followed by removing the original. A failed copy is removed.
pub fn move_dir(from: &Path, to: &Path, cancel: &AtomicBool) -> Result<()> {
    if to.exists() {
        return Err(Error::Invalid(format!("{} already exists", to.display())));
    }
    if let Some(p) = to.parent() {
        std::fs::create_dir_all(p).map_err(|e| Error::io_at(p, e))?;
    }
    let mut files = Vec::new();
    collect_files(from, &mut files)?;
    if let Some(f) = files.iter().find(|f| in_use(f)) {
        return Err(Error::Invalid(format!("{} is in use (is this build running?). Stop it, then move it.", f.display())));
    }
    if std::fs::rename(from, to).is_ok() {
        return Ok(());
    }
    let r: Result<()> = (|| {
        for f in &files {
            if cancel.load(Ordering::Relaxed) {
                return Err(Error::Other("stopped".into()));
            }
            let rel = f.strip_prefix(from).map_err(|e| Error::Other(e.to_string()))?;
            let dst = to.join(rel);
            if let Some(p) = dst.parent() {
                std::fs::create_dir_all(p).map_err(|e| Error::io_at(p, e))?;
            }
            std::fs::copy(f, &dst).map_err(|e| Error::io_at(f, e))?;
        }
        Ok(())
    })();
    if let Err(e) = r {
        let _ = std::fs::remove_dir_all(to);
        return Err(e);
    }
    std::fs::remove_dir_all(from).map_err(|e| Error::io_at(from, e))
}

fn collect_files(dir: &Path, out: &mut Vec<PathBuf>) -> Result<()> {
    for e in std::fs::read_dir(dir).map_err(|e| Error::io_at(dir, e))? {
        let e = e?;
        let p = e.path();
        if e.file_type()?.is_dir() {
            collect_files(&p, out)?;
        } else {
            out.push(p);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(p: &Path, bytes: usize) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, vec![7u8; bytes]).unwrap();
    }

    fn lib(root: &Path) -> Vec<LibraryFile> {
        scan::scan_dir(root)
    }

    fn row<'a>(all: &'a [LibraryFile], name: &str) -> &'a LibraryFile {
        all.iter().find(|f| f.file_name == name).unwrap()
    }

    fn no_cancel() -> AtomicBool {
        AtomicBool::new(false)
    }

    #[test]
    fn plan_keeps_the_relative_folder_and_takes_all_parts() {
        let src = tempfile::tempdir().unwrap();
        let dst = tempfile::tempdir().unwrap();
        let dir = src.path().join("unsloth").join("Big-GGUF");
        write(&dir.join("Big-Q4-00001-of-00002.gguf"), 10);
        write(&dir.join("Big-Q4-00002-of-00002.gguf"), 20);
        write(&dir.join("mmproj-F16.gguf"), 5);
        let all = lib(src.path());
        let f = row(&all, "Big-Q4-00001-of-00002.gguf");
        let p = plan(f, &all, dst.path(), &[src.path().to_path_buf()], |_, _| false).unwrap();
        assert_eq!(p.items.len(), 3);
        assert!(p.items.iter().all(|i| i.action == MoveAction::Move));
        assert_eq!(Path::new(&p.items[0].to), dst.path().join("unsloth").join("Big-GGUF").join("Big-Q4-00001-of-00002.gguf"));
        assert_eq!(p.total_bytes, 35);
        assert_eq!(p.freed_bytes, 35);
        assert!(p.adds_folder);
        assert!(!p.same_drive);
    }

    #[test]
    fn a_shared_projector_is_copied_not_moved() {
        let src = tempfile::tempdir().unwrap();
        let dst = tempfile::tempdir().unwrap();
        write(&src.path().join("a").join("m1-Q4.gguf"), 10);
        write(&src.path().join("a").join("m1-Q8.gguf"), 12);
        write(&src.path().join("a").join("mmproj-F16.gguf"), 5);
        let all = lib(src.path());
        let p = plan(row(&all, "m1-Q4.gguf"), &all, dst.path(), &[], |_, _| false).unwrap();
        let proj = p.items.iter().find(|i| i.from.ends_with("mmproj-F16.gguf")).unwrap();
        assert_eq!(proj.action, MoveAction::Copy);
        assert_eq!(p.freed_bytes, 10);
    }

    #[test]
    fn plan_refuses_an_existing_target_and_the_same_folder() {
        let src = tempfile::tempdir().unwrap();
        write(&src.path().join("m.gguf"), 4);
        let all = lib(src.path());
        assert!(plan(row(&all, "m.gguf"), &all, src.path(), &[], |_, _| true).is_err());
        let dst = tempfile::tempdir().unwrap();
        write(&dst.path().join("m.gguf"), 4);
        assert!(plan(row(&all, "m.gguf"), &all, dst.path(), &[], |_, _| false).is_err());
        assert!(plan(row(&all, "m.gguf"), &all, Path::new("relative"), &[], |_, _| false).is_err());
    }

    #[test]
    fn a_scanned_destination_adds_no_folder() {
        let src = tempfile::tempdir().unwrap();
        let dst = tempfile::tempdir().unwrap();
        write(&src.path().join("m.gguf"), 4);
        let all = lib(src.path());
        let p = plan(row(&all, "m.gguf"), &all, &dst.path().join("models"), &[dst.path().to_path_buf()], |_, _| false).unwrap();
        assert!(!p.adds_folder);
    }

    #[test]
    fn copy_move_lands_every_file_and_removes_originals_and_empty_folders() {
        let src = tempfile::tempdir().unwrap();
        let dst = tempfile::tempdir().unwrap();
        let dir = src.path().join("pub").join("repo");
        write(&dir.join("m-Q4.gguf"), 3 * CHUNK + 17);
        write(&dir.join("mmproj-m.gguf"), 9);
        let all = lib(src.path());
        let p = plan(row(&all, "m-Q4.gguf"), &all, dst.path(), &[], |_, _| false).unwrap();
        let mut seen = Vec::new();
        let out = run(&p, src.path(), &no_cancel(), &mut |m| seen.push(m)).unwrap();
        let target = dst.path().join("pub").join("repo").join("m-Q4.gguf");
        assert_eq!(Path::new(&out.new_path), target);
        assert_eq!(std::fs::metadata(&target).unwrap().len(), (3 * CHUNK + 17) as u64);
        assert!(dst.path().join("pub").join("repo").join("mmproj-m.gguf").is_file());
        assert!(!dir.exists(), "emptied folders are removed");
        assert!(src.path().exists(), "the root stays");
        assert!(out.left_behind.is_empty());
        assert_eq!(seen.last().unwrap().done, p.total_bytes);
        assert!(!part_path(&target).exists());
    }

    #[test]
    fn a_stopped_move_leaves_the_model_where_it_was() {
        let src = tempfile::tempdir().unwrap();
        let dst = tempfile::tempdir().unwrap();
        write(&src.path().join("m.gguf"), 2 * CHUNK);
        let all = lib(src.path());
        let p = plan(row(&all, "m.gguf"), &all, dst.path(), &[], |_, _| false).unwrap();
        let stop = AtomicBool::new(true);
        assert!(run(&p, src.path(), &stop, &mut |_| {}).is_err());
        assert!(src.path().join("m.gguf").is_file());
        assert!(!dst.path().join("m.gguf").exists());
        assert!(!part_path(&dst.path().join("m.gguf")).exists());
    }

    #[test]
    fn same_drive_move_is_a_rename() {
        let base = tempfile::tempdir().unwrap();
        let src = base.path().join("src");
        write(&src.join("x").join("m.gguf"), 5);
        let all = lib(&src);
        let dest = base.path().join("dst");
        let p = plan(row(&all, "m.gguf"), &all, &dest, &[], |_, _| true).unwrap();
        assert!(p.same_drive);
        assert_eq!(p.total_bytes, 0);
        let out = run(&p, &src, &no_cancel(), &mut |_| {}).unwrap();
        assert!(dest.join("x").join("m.gguf").is_file());
        assert!(!src.join("x").exists());
        assert_eq!(out.moved.len(), 1);
    }

    #[test]
    fn profiles_follow_the_moved_files() {
        let mut p = Profile::from_toml("name = \"a\"\nengine = \"llamacpp\"\nmodel = \"C:\\\\ai\\\\models\\\\m.gguf\"\ndraft_model = \"C:/ai/models/d.gguf\"\n").unwrap();
        let moved = vec![
            ("C:/ai/models/m.gguf".to_string(), "E:/Anvil/models/m.gguf".to_string()),
            ("C:\\ai\\models\\d.gguf".to_string(), "E:\\Anvil\\models\\d.gguf".to_string()),
        ];
        assert!(rewrite_profile(&mut p, &moved));
        assert_eq!(p.model, "E:/Anvil/models/m.gguf");
        assert_eq!(p.draft_model.as_deref(), Some("E:\\Anvil\\models\\d.gguf"));
        assert!(!rewrite_profile(&mut p, &moved));
    }

    #[test]
    fn move_dir_moves_a_build_folder() {
        let base = tempfile::tempdir().unwrap();
        let from = base.path().join("b100");
        write(&from.join("llama-server"), 3);
        write(&from.join("lib").join("x.so"), 2);
        let to = base.path().join("elsewhere").join("b100");
        move_dir(&from, &to, &no_cancel()).unwrap();
        assert!(to.join("lib").join("x.so").is_file());
        assert!(!from.exists());
    }

    #[test]
    fn engine_folders_are_named() {
        assert_eq!(engine_folder_name("C:\\Users\\me\\.lmstudio\\models"), Some("LM Studio"));
        assert_eq!(engine_folder_name("E:/Anvil/models"), None);
    }
}
