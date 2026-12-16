//! Expose one model file in another folder without copying it when possible.
//! Order: hard link (same volume, no admin rights) -> symlink -> copy (only when allowed).

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::{Error, Result};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LinkMode {
    /// The destination already is the same file.
    Existing,
    HardLink,
    SymLink,
    Copy,
}


#[cfg(windows)]
fn symlink(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::os::windows::fs::symlink_file(src, dst)
}

#[cfg(not(windows))]
fn symlink(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(src, dst)
}

/// Make `src` available at `dst`. Never overwrites a different existing file.
pub fn expose(src: &Path, dst: &Path, allow_copy: bool) -> Result<LinkMode> {
    if !src.is_file() {
        return Err(Error::Invalid(format!("{} is not a file", src.display())));
    }
    // A hard link to a symlink is a symlink again, and a relative one breaks in its new folder:
    // link the file it points to.
    let real = std::fs::canonicalize(src)?;
    let src = real.as_path();
    if dst.exists() {
        // The file id, not size and time: a copy made with preserved timestamps is another file.
        return if super::adopt::is_same_file(src, dst) {
            Ok(LinkMode::Existing)
        } else {
            Err(Error::Invalid(format!("{} already exists and is a different file", dst.display())))
        };
    }
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if std::fs::hard_link(src, dst).is_ok() {
        return Ok(LinkMode::HardLink);
    }
    if symlink(src, dst).is_ok() {
        return Ok(LinkMode::SymLink);
    }
    if allow_copy {
        std::fs::copy(src, dst)?;
        return Ok(LinkMode::Copy);
    }
    Err(Error::Other(format!(
        "could not link {} (different drive, and symlinks need Developer Mode on Windows); copying was not allowed",
        dst.display()
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hard_links_on_the_same_volume_and_is_idempotent() {
        let d = tempfile::tempdir().unwrap();
        let src = d.path().join("a.gguf");
        std::fs::write(&src, b"model").unwrap();
        let dst = d.path().join("engine").join("pub").join("a.gguf");
        assert_eq!(expose(&src, &dst, false).unwrap(), LinkMode::HardLink);
        assert_eq!(std::fs::read(&dst).unwrap(), b"model");
        assert_eq!(expose(&src, &dst, false).unwrap(), LinkMode::Existing);
    }

    #[cfg(unix)]
    #[test]
    fn links_the_file_a_relative_symlink_points_to() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join("store")).unwrap();
        std::fs::write(d.path().join("store").join("a.gguf"), b"model").unwrap();
        let lib = d.path().join("lib");
        std::fs::create_dir_all(&lib).unwrap();
        std::os::unix::fs::symlink("../store/a.gguf", lib.join("a.gguf")).unwrap();
        let dst = d.path().join("engine").join("deep").join("a.gguf");
        assert_eq!(expose(&lib.join("a.gguf"), &dst, false).unwrap(), LinkMode::HardLink);
        assert_eq!(std::fs::read(&dst).unwrap(), b"model");
        assert!(!std::fs::symlink_metadata(&dst).unwrap().file_type().is_symlink());
    }

    #[test]
    fn a_copy_with_the_same_size_and_time_is_not_the_same_file() {
        let d = tempfile::tempdir().unwrap();
        let src = d.path().join("a.gguf");
        let dst = d.path().join("b.gguf");
        std::fs::write(&src, b"model").unwrap();
        std::fs::write(&dst, b"model").unwrap();
        let t = std::fs::metadata(&src).unwrap().modified().unwrap();
        std::fs::File::options().write(true).open(&dst).unwrap().set_modified(t).unwrap();
        assert!(expose(&src, &dst, false).is_err());
    }

    #[test]
    fn refuses_to_overwrite_a_different_file() {
        let d = tempfile::tempdir().unwrap();
        let src = d.path().join("a.gguf");
        let dst = d.path().join("b.gguf");
        std::fs::write(&src, b"model").unwrap();
        std::fs::write(&dst, b"other content").unwrap();
        assert!(expose(&src, &dst, true).is_err());
    }
}
