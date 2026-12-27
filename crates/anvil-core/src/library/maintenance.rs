//! A bounded, on-demand metadata inventory. This never invokes the normal scanner
//! (which follows model links), opens a model for reading or changes any files.
use crate::{downloads::DownloadState, Error, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io::Read,
    path::{Component, Path, PathBuf},
};

#[cfg(unix)]
#[path = "maintenance/unix.rs"]
mod sys;
#[cfg(windows)]
#[path = "maintenance/windows.rs"]
mod sys;

const MAX_ENTRIES: usize = 20_000;
const MAX_ASSETS: usize = 2_000;
const MAX_DEPTH: usize = 6;
const MAX_PATH: usize = 2048;
const MAX_ROOTS: usize = 64;
const MAX_CONFIG: u64 = 1024 * 1024;
const MAX_SAFE: u64 = (1 << 53) - 1;

#[derive(Debug, Serialize)]
pub struct Review {
    pub roots: Vec<String>,
    pub settings_known: bool,
    pub report: Option<Report>,
}

#[derive(Debug, Serialize)]
pub struct Report {
    pub visited: usize,
    pub skipped: usize,
    pub other_links: usize,
    pub limited: bool,
    pub files: usize,
    pub projectors: usize,
    pub copy_bytes: Option<u64>,
    pub linked_bytes: Option<u64>,
    pub assets: Vec<Asset>,
}

#[derive(Debug, Serialize)]
pub struct Asset {
    /// Relative source name only. Links never expose out-of-scope targets.
    pub path: String,
    pub bytes: Option<u64>,
    pub include: bool,
    pub same_as: Option<String>,
    pub target: Option<String>,
    pub candidate: Option<String>,
    pub flags: Vec<Flag>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Flag {
    InternalLink,
    MissingLink,
    OutsideLink,
    UnknownLink,
    Unsupported,
    Active,
    Paused,
    Finished,
    Untracked,
    MissingPart,
    MoveCopy,
    LinkBackup,
    Empty,
    IsolatedProjector,
    Alias,
    Collision,
    WindowsName,
    IdentityUnknown,
    Changing,
}

#[derive(Debug)]
enum Node {
    Directory,
    File(u64, Option<sys::Identity>),
    Link(Option<PathBuf>),
    Other,
}

#[derive(Default)]
struct Walk {
    visited: usize,
    skipped: usize,
    limited: bool,
    other_links: usize,
    assets: usize,
    nodes: BTreeMap<PathBuf, Node>,
}

impl Walk {
    fn next(&mut self) -> bool {
        if self.visited >= MAX_ENTRIES || self.assets >= MAX_ASSETS {
            self.limited = true;
            return false;
        }
        self.visited += 1;
        true
    }

    fn register(&mut self, path: PathBuf, node: Node) {
        if recognized(&path) {
            if !matches!(node, Node::Directory) {
                self.assets += 1;
            }
        } else if matches!(node, Node::Link(_)) {
            self.other_links += 1;
        }
        self.nodes.insert(path, node);
    }

    fn descend(&mut self, depth: usize) -> bool {
        if depth >= MAX_DEPTH {
            self.limited = true;
            return false;
        }
        true
    }
}

fn recognized(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|x| x.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    [
        ".gguf",
        ".gguf.part",
        ".gguf.part.chunks.json",
        ".gguf.anvil-part",
        ".anvil-dedupe",
    ]
    .iter()
    .any(|s| lower.ends_with(s))
}

fn relative(path: &Path) -> String {
    path.components()
        .map(|p| p.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

fn safe_add(total: Option<u64>, add: u64) -> Option<u64> {
    total?.checked_add(add).filter(|n| *n <= MAX_SAFE)
}

fn windows_problem(path: &str) -> bool {
    path.split('/').any(|piece| {
        // Win32 recognizes superscript device numbers and spaces before an extension.
        let stem = piece
            .split('.')
            .next()
            .unwrap_or(piece)
            .trim_end_matches(' ')
            .replace(['¹', '²', '³'], "1");
        piece.ends_with(['.', ' '])
            || crate::profiles::is_windows_reserved(&stem)
            || stem.eq_ignore_ascii_case("CONIN$")
            || stem.eq_ignore_ascii_case("CONOUT$")
            || piece.contains(['<', '>', ':', '"', '\\', '|', '?', '*'])
            || piece.chars().any(|c| c.is_control())
    })
}

fn collisions<'a>(paths: impl Iterator<Item = &'a str>) -> HashSet<String> {
    let mut seen = HashSet::new();
    let mut clashes = HashSet::new();
    for path in paths {
        let name = path.to_lowercase();
        if !seen.insert(name.clone()) {
            clashes.insert(name);
        }
    }
    // A file can also collide with a differently cased directory.
    for name in &seen {
        for (i, _) in name.match_indices('/') {
            let parent = &name[..i];
            if seen.contains(parent) {
                clashes.insert(parent.to_owned());
                clashes.insert(name.clone());
            }
        }
    }
    clashes
}

fn allowed_root(dir: &Path) -> bool {
    if !dir.is_absolute()
        || dir.parent().is_none()
        || dir.components().count() > 64
        || dir.as_os_str().len() > MAX_PATH
        || dir.components().any(|c| matches!(c, Component::ParentDir))
    {
        return false;
    }
    #[cfg(windows)]
    if !matches!(dir.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
    {
        return false;
    }
    true
}

#[derive(Deserialize, Default)]
struct Config {
    #[serde(default)]
    model_dirs: Vec<String>,
}

fn config(home: &Path) -> Option<Config> {
    // Read only the configured roots, without invoking Store::settings recovery.
    let file = match sys::settings(home) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(Config::default()),
        Ok(f) => f,
        Err(_) => return None,
    };
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_CONFIG {
        return None;
    }
    let mut text = String::new();
    file.take(MAX_CONFIG + 1).read_to_string(&mut text).ok()?;
    if text.len() as u64 > MAX_CONFIG {
        return None;
    }
    serde_json::from_str(crate::store::strip_bom(&text)).ok()
}

/// A null selection lists candidate folders only. Recheck the allowlist when
/// choosing one, so a removed entry or arbitrary client path cannot be scanned.
pub fn review(
    home: &Path,
    selection: Option<&str>,
    queue: &[(PathBuf, DownloadState)],
) -> Result<Review> {
    let config = config(home);
    let mut known = config.is_some();
    let mut roots = Vec::new();
    for dir in super::scan::model_dir_candidates(&home.join("models"))
        .into_iter()
        .chain(
            config
                .unwrap_or_default()
                .model_dirs
                .into_iter()
                .map(PathBuf::from),
        )
    {
        if roots.len() >= MAX_ROOTS {
            known = false;
            break;
        }
        if !allowed_root(&dir) {
            known = false;
            continue;
        }
        let Some(name) = dir.to_str() else {
            known = false;
            continue;
        };
        if !roots.iter().any(|r| r == name) {
            roots.push(name.to_owned());
        }
    }
    let report = match selection {
        None => None,
        Some(name) if roots.iter().any(|r| r == name) => Some(inspect(Path::new(name), queue)?),
        Some(_) => {
            return Err(Error::Invalid(
                "That folder is no longer available. Reload the model folders.".into(),
            ))
        }
    };
    Ok(Review {
        roots,
        settings_known: known,
        report,
    })
}

fn inspect(dir: &Path, queue: &[(PathBuf, DownloadState)]) -> Result<Report> {
    if !allowed_root(dir) {
        return Err(Error::Invalid("Choose a local model folder.".into()));
    }
    let mut walk = Walk::default();
    sys::walk(dir, &mut walk).map_err(|_| {
        Error::Invalid(
            "Folder unavailable, inaccessible or linked. Choose a direct local folder.".into(),
        )
    })?;
    Ok(build(dir, walk, queue))
}

// Resolve only against previously observed names. Never access the target.
// Reject parent traversal after a new path segment: it could be a link itself.
fn link_destination(root: &Path, path: &Path, target: &Path) -> std::result::Result<PathBuf, Flag> {
    // Path::components collapses a trailing slash and "/.", both of which
    // require a directory. Do not mistake a regular file for a resolved link.
    let raw = target.to_str().ok_or(Flag::UnknownLink)?;
    if raw.ends_with('/')
        || raw.ends_with("/.")
        || (cfg!(windows) && (raw.ends_with('\\') || raw.ends_with("\\.")))
    {
        return Err(Flag::UnknownLink);
    }
    let mut relative = PathBuf::new();
    let segments = if target.is_absolute() {
        target.strip_prefix(root).map_err(|_| Flag::OutsideLink)?
    } else {
        relative = path.parent().unwrap_or(Path::new("")).to_path_buf();
        target
    };
    let mut added = false;
    for part in segments.components() {
        match part {
            Component::CurDir => (),
            Component::Normal(x) => {
                relative.push(x);
                added = true;
            }
            Component::ParentDir if !added => {
                if !relative.pop() {
                    return Err(Flag::OutsideLink);
                }
            }
            _ => return Err(Flag::UnknownLink),
        }
    }
    Ok(relative)
}

fn link_status(
    root: &Path,
    path: &Path,
    target: &Path,
    walk: &Walk,
    folded: &HashSet<String>,
) -> (Flag, Option<PathBuf>) {
    let dest = match link_destination(root, path, target) {
        Ok(dest) => dest,
        Err(flag) => return (flag, None),
    };
    let status = match walk.nodes.get(&dest) {
        Some(Node::File(n, _)) if *n > 0 => Flag::InternalLink,
        Some(_) => Flag::UnknownLink,
        None if dest.as_os_str().is_empty()
            || walk.limited
            || walk.skipped > 0
            || dest.ancestors().any(|a| {
                matches!(walk.nodes.get(a), Some(Node::Link(_) | Node::Other))
                    || (!walk.nodes.contains_key(a) && folded.contains(&relative(a).to_lowercase()))
            }) =>
        {
            Flag::UnknownLink
        }
        None => Flag::MissingLink,
    };
    (status, Some(dest))
}

fn transfer_states(root: &Path, queue: &[(PathBuf, DownloadState)]) -> HashMap<PathBuf, Flag> {
    let mut flags = HashMap::new();
    for (path, state) in queue {
        let Ok(path) = path.strip_prefix(root) else {
            continue;
        };
        let flag = match state {
            DownloadState::Queued | DownloadState::Running => Flag::Active,
            DownloadState::Paused => Flag::Paused,
            _ => Flag::Finished,
        };
        let status = flags
            .entry(crate::downloads::part_path(path))
            .or_insert(flag);
        if flag == Flag::Active || *status == Flag::Finished {
            *status = flag;
        }
    }
    flags
}

fn build(root: &Path, walk: Walk, queue: &[(PathBuf, DownloadState)]) -> Report {
    let mut r = Report {
        visited: walk.visited,
        skipped: walk.skipped,
        other_links: walk.other_links,
        limited: walk.limited,
        files: 0,
        projectors: 0,
        copy_bytes: Some(0),
        linked_bytes: Some(0),
        assets: vec![],
    };
    let transfers = transfer_states(root, queue);
    let folded: HashSet<_> = walk
        .nodes
        .keys()
        .map(|p| relative(p).to_lowercase())
        .collect();
    let mut regular = Vec::new();
    let mut folders = HashSet::new();
    let mut candidates: HashMap<&str, Vec<String>> = HashMap::new();
    for (path, node) in &walk.nodes {
        if !matches!(node, Node::File(n, _) if *n > 0) || !recognized(path) {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|x| x.to_str())
            .unwrap_or_default();
        if !name.to_ascii_lowercase().ends_with(".gguf") {
            continue;
        }
        regular.push(relative(path));
        candidates.entry(name).or_default().push(relative(path));
        if !super::scan::is_projector_name(name) {
            folders.insert(path.parent());
        }
    }
    let conflicts = collisions(regular.iter().map(String::as_str));
    let mut identities = HashMap::new();
    for (path, node) in &walk.nodes {
        if !recognized(path) || matches!(node, Node::Directory) {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|x| x.to_str())
            .unwrap_or_default();
        let lower = name.to_ascii_lowercase();
        let mut a = Asset {
            path: relative(path),
            bytes: None,
            include: false,
            flags: vec![],
            same_as: None,
            target: None,
            candidate: None,
        };
        match node {
            Node::File(size, id) => {
                a.bytes = (*size <= MAX_SAFE).then_some(*size);
                if lower.ends_with(".part") || lower.ends_with(".chunks.json") {
                    let part = if lower.ends_with(".chunks.json") {
                        path.with_file_name(&name[..name.len() - ".chunks.json".len()])
                    } else {
                        path.clone()
                    };
                    a.flags
                        .push(*transfers.get(&part).unwrap_or(&Flag::Untracked));
                    if part != *path
                        && !walk.limited
                        && walk.skipped == 0
                        && !folded.contains(&relative(&part).to_lowercase())
                    {
                        a.flags.push(Flag::MissingPart);
                    }
                } else if lower.ends_with(".anvil-part") {
                    a.flags.push(Flag::MoveCopy);
                } else if lower.ends_with(".anvil-dedupe") {
                    a.flags.push(Flag::LinkBackup);
                } else if *size == 0 {
                    a.flags.push(Flag::Empty);
                } else {
                    a.include = true;
                    r.files += 1;
                    r.copy_bytes = safe_add(r.copy_bytes, *size);
                    if super::scan::is_projector_name(name) {
                        r.projectors += 1;
                        if !folders.contains(&path.parent()) && !walk.limited && walk.skipped == 0 {
                            a.flags.push(Flag::IsolatedProjector);
                        }
                    }
                    if windows_problem(&a.path) {
                        a.flags.push(Flag::WindowsName);
                    }
                    if conflicts.contains(&a.path.to_lowercase()) {
                        a.flags.push(Flag::Collision);
                    }
                    if let Some(identity) = id {
                        match identities.entry(identity) {
                            std::collections::hash_map::Entry::Vacant(v) => {
                                v.insert((a.path.clone(), *size));
                                r.linked_bytes = safe_add(r.linked_bytes, *size);
                            }
                            std::collections::hash_map::Entry::Occupied(v) => {
                                let (first, size_before) = v.get();
                                if size_before == size {
                                    a.flags.push(Flag::Alias);
                                    a.same_as = Some(first.clone());
                                } else {
                                    a.flags.push(Flag::Changing);
                                    r.copy_bytes = None;
                                    r.linked_bytes = None;
                                }
                            }
                        }
                    } else {
                        a.flags.push(Flag::IdentityUnknown);
                        r.linked_bytes = None;
                    }
                }
            }
            Node::Link(Some(target)) => {
                let (status, destination) = link_status(root, path, target, &walk, &folded);
                a.flags.push(status);
                if matches!(status, Flag::InternalLink | Flag::MissingLink) {
                    a.target = destination.as_deref().map(relative);
                }
                if status == Flag::MissingLink {
                    let matches = destination
                        .as_ref()
                        .and_then(|p| p.file_name())
                        .and_then(|s| s.to_str())
                        .and_then(|s| candidates.get(s));
                    if let Some([one]) = matches.map(Vec::as_slice) {
                        a.candidate = Some(one.clone());
                    }
                }
            }
            Node::Link(None) => a.flags.push(Flag::UnknownLink),
            Node::Other => a.flags.push(Flag::Unsupported),
            Node::Directory => unreachable!(),
        }
        r.assets.push(a);
    }
    r
}

#[cfg(test)]
mod tests;
