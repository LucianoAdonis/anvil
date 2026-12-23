//! Files the user exports from the app (card pictures, benchmark results), saved to a folder they
//! know. The macOS web view cancels browser-style downloads unless the app handles them, so the
//! app writes these files itself.

use std::fs::OpenOptions;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use crate::{Error, Result};

/// Extensions the app exports. Anything else is refused.
const EXTENSIONS: [&str; 3] = ["png", "json", "md"];

/// Keep a name inside its folder and valid on every system: letters, digits, `.`, `-` and `_`.
fn safe_name(name: &str) -> Result<(String, String)> {
    let (stem, ext) = name.rsplit_once('.').ok_or_else(|| Error::Invalid(format!("{name} has no file type")))?;
    let ext = ext.to_ascii_lowercase();
    if !EXTENSIONS.contains(&ext.as_str()) {
        return Err(Error::Invalid(format!("Anvil does not export .{ext} files")));
    }
    let stem: String = stem.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '-' }).take(120).collect();
    let stem = stem.trim_matches(['.', '-']);
    if stem.is_empty() {
        return Err(Error::Invalid(format!("{name} is not a usable file name")));
    }
    Ok((stem.to_string(), ext))
}

/// Write `bytes` to `dir` under `name`, never over an existing file: a taken name gets " (2)",
/// " (3)" and so on. Returns the path written.
pub fn save(dir: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf> {
    let (stem, ext) = safe_name(name)?;
    std::fs::create_dir_all(dir)?;
    for n in 1..1000 {
        let path = dir.join(if n == 1 { format!("{stem}.{ext}") } else { format!("{stem} ({n}).{ext}") });
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut f) => {
                if let Err(e) = f.write_all(bytes) {
                    drop(f);
                    let _ = std::fs::remove_file(&path);
                    return Err(e.into());
                }
                return Ok(path);
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.into()),
        }
    }
    Err(Error::Other(format!("{} already holds too many copies of {stem}.{ext}", dir.display())))
}

/// Save to the user's Downloads folder, or to `fallback` when there is none or it refuses (macOS
/// asks before an app may write there, and people can say no).
pub fn save_for_user(fallback: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf> {
    match dirs::download_dir() {
        Some(dir) => save(&dir, name, bytes).or_else(|_| save(fallback, name, bytes)),
        None => save(fallback, name, bytes),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_and_never_overwrites() {
        let t = tempfile::tempdir().unwrap();
        let d = t.path();
        let a = save(d, "anvil-card.png", b"one").unwrap();
        let b = save(d, "anvil-card.png", b"two").unwrap();
        assert_eq!(a, d.join("anvil-card.png"));
        assert_eq!(b, d.join("anvil-card (2).png"));
        assert_eq!(std::fs::read(a).unwrap(), b"one");
        assert_eq!(std::fs::read(b).unwrap(), b"two");
    }

    #[test]
    fn names_stay_inside_the_folder() {
        let t = tempfile::tempdir().unwrap();
        let d = t.path();
        let p = save(d, "../../etc/pass wd.json", b"{}").unwrap();
        assert_eq!(p, d.join("etc-pass-wd.json"));
        assert_eq!(save(d, "C:\\x\\r.md", b"").unwrap(), d.join("C--x-r.md"));
    }

    #[test]
    fn refuses_other_file_types() {
        let t = tempfile::tempdir().unwrap();
        let d = t.path();
        for name in ["run.exe", "card", "...png", ".png", "a.png.sh"] {
            assert!(save(d, name, b"x").is_err(), "{name}");
        }
        assert_eq!(std::fs::read_dir(d).unwrap().count(), 0);
    }
}
