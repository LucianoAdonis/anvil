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

fn same_file(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(x), Ok(y)) if x == y => return true,
        _ => {}
    }
    // Hard links canonicalize to different paths; compare size and modification time as a cheap
    // signal, never content (these files are tens of GB).
    match (std::fs::metadata(a), std::fs::metadata(b)) {
        (Ok(x), Ok(y)) => x.len() == y.len() && x.modified().ok() == y.modified().ok(),
        _ => false,
    }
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
    if dst.exists() {
        return if same_file(src, dst) {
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
