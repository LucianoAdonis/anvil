//! Open each directory itself with reparse resolution disabled and keep all
//! ancestors pinned without delete sharing throughout that branch of the walk.
use super::{recognized, windows_problem, Node, Walk, MAX_PATH};
use std::{
    fs::{self, File, Metadata, OpenOptions},
    io,
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Component, Path},
};

pub(super) type Identity = same_file::Handle;
const READ_ATTRIBUTES: u32 = 0x80;
const SHARE_READ: u32 = 1;
const REPARSE_POINT: u32 = 0x400;
const OPEN_REPARSE_POINT: u32 = 0x0020_0000;
const BACKUP_SEMANTICS: u32 = 0x0200_0000;

fn reparse(meta: &Metadata) -> bool {
    meta.file_attributes() & REPARSE_POINT != 0
}

fn directory(path: &Path) -> io::Result<File> {
    let dir = OpenOptions::new()
        .access_mode(READ_ATTRIBUTES)
        .share_mode(SHARE_READ)
        .custom_flags(OPEN_REPARSE_POINT | BACKUP_SEMANTICS)
        .open(path)?;
    let meta = dir.metadata()?;
    if !meta.is_dir() || reparse(&meta) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(dir)
}

fn ancestors(path: &Path) -> io::Result<Vec<File>> {
    if !super::allowed_root(path) || path.components().any(|part| {
        matches!(part, Component::Normal(name) if name.to_str().is_none_or(windows_problem))
    }) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    path.ancestors()
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .map(directory)
        .collect()
}

pub(super) fn settings(home: &Path) -> io::Result<File> {
    let _guards = ancestors(home)?;
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(OPEN_REPARSE_POINT)
        .open(home.join("settings.json"))?;
    let meta = file.metadata()?;
    if reparse(&meta) || !meta.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(file)
}

pub(super) fn walk(root: &Path, walk: &mut Walk) -> io::Result<()> {
    let _guards = ancestors(root)?;
    read(root, Path::new(""), walk, 0)
}

fn identity(path: &Path, size: u64) -> Option<Identity> {
    let file = OpenOptions::new()
        .access_mode(READ_ATTRIBUTES)
        .custom_flags(OPEN_REPARSE_POINT)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || reparse(&meta) || meta.len() != size {
        return None;
    }
    same_file::Handle::from_file(file).ok()
}

fn read(root: &Path, parent: &Path, walk: &mut Walk, depth: usize) -> io::Result<()> {
    for entry in fs::read_dir(root.join(parent))? {
        if !walk.next() {
            break;
        }
        let Ok(entry) = entry else {
            walk.skipped += 1;
            continue;
        };
        let name = entry.file_name();
        let relative = parent.join(&name);
        if relative.as_os_str().len() > MAX_PATH || name.to_str().is_none_or(windows_problem) {
            walk.skipped += 1;
            continue;
        }
        // DirEntry metadata is returned directly by Windows directory enumeration.
        let Ok(meta) = entry.metadata() else {
            walk.skipped += 1;
            continue;
        };
        let direct = entry.path();
        let node = if reparse(&meta) {
            let destination = if meta.file_type().is_symlink() && recognized(&relative) {
                fs::read_link(&direct)
                    .ok()
                    .filter(|p| p.as_os_str().len() <= MAX_PATH && p.to_str().is_some())
            } else {
                None
            };
            Node::Link(destination)
        } else if meta.is_dir() {
            Node::Directory
        } else if meta.is_file() {
            let id = if recognized(&relative) {
                identity(&direct, meta.len())
            } else {
                None
            };
            Node::File(meta.len(), id)
        } else {
            Node::Other
        };
        let child = matches!(node, Node::Directory);
        walk.register(relative.clone(), node);
        if child && walk.descend(depth) {
            if directory(&direct)
                .and_then(|_guard| read(root, &relative, walk, depth + 1))
                .is_err()
            {
                walk.skipped += 1;
            }
        }
    }
    Ok(())
}
