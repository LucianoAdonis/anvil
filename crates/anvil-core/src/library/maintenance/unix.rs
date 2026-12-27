//! Keep each lookup relative to an already opened directory. NOFOLLOW applies
//! to every component, including configured roots and Settings ancestors.
use super::{recognized, Node, Walk, MAX_PATH};
use rustix::fs::{open, openat, readlinkat, statat, AtFlags, Dir, FileType, Mode, OFlags};
use std::{
    ffi::OsStr,
    fs::File,
    io,
    os::{fd::OwnedFd, unix::ffi::OsStrExt},
    path::{Component, Path, PathBuf},
};

pub(super) type Identity = (u64, u64);

fn flags() -> OFlags {
    OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::DIRECTORY | OFlags::CLOEXEC
}

fn directory(path: &Path) -> io::Result<OwnedFd> {
    if !path.is_absolute() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut dir = open("/", flags(), Mode::empty())?;
    for part in path.components() {
        match part {
            Component::Normal(name) => dir = openat(&dir, name, flags(), Mode::empty())?,
            Component::RootDir | Component::CurDir => (),
            _ => return Err(io::ErrorKind::InvalidInput.into()),
        }
    }
    Ok(dir)
}

pub(super) fn settings(home: &Path) -> io::Result<File> {
    let dir = directory(home)?;
    let name = "settings.json";
    let stat = statat(&dir, name, AtFlags::SYMLINK_NOFOLLOW)?;
    if FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(File::from(openat(
        &dir,
        name,
        OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
        Mode::empty(),
    )?))
}

pub(super) fn walk(root: &Path, walk: &mut Walk) -> io::Result<()> {
    read(directory(root)?, Path::new(""), walk, 0)
}

fn read(dir: OwnedFd, parent: &Path, walk: &mut Walk, depth: usize) -> io::Result<()> {
    for entry in Dir::read_from(&dir)? {
        let Ok(entry) = entry else {
            walk.skipped += 1;
            break;
        };
        let name = OsStr::from_bytes(entry.file_name().to_bytes());
        if name == "." || name == ".." {
            continue;
        }
        if !walk.next() {
            break;
        }
        let path = parent.join(name);
        if path.as_os_str().len() > MAX_PATH || path.to_str().is_none() {
            walk.skipped += 1;
            continue;
        }
        let Ok(stat) = statat(&dir, name, AtFlags::SYMLINK_NOFOLLOW) else {
            walk.skipped += 1;
            continue;
        };
        let node = match FileType::from_raw_mode(stat.st_mode) {
            FileType::Directory => Node::Directory,
            FileType::RegularFile if stat.st_size >= 0 => Node::File(
                stat.st_size as u64,
                (stat.st_ino != 0).then_some((stat.st_dev as u64, stat.st_ino as u64)),
            ),
            FileType::Symlink => {
                let target = if recognized(&path) {
                    readlinkat(&dir, name, Vec::new()).ok().and_then(|raw| {
                        if raw.to_bytes().len() > MAX_PATH {
                            return None;
                        }
                        raw.to_str().ok().map(PathBuf::from)
                    })
                } else {
                    None
                };
                Node::Link(target)
            }
            _ => Node::Other,
        };
        let child = matches!(node, Node::Directory);
        walk.register(path.clone(), node);
        if child && walk.descend(depth) {
            let result = openat(&dir, name, flags(), Mode::empty())
                .map_err(io::Error::from)
                .and_then(|fd| read(fd, &path, walk, depth + 1));
            if result.is_err() {
                walk.skipped += 1;
            }
        }
    }
    Ok(())
}
