//! Drive speed tests that are safe for user data.
//!
//! - Read: sequential read of an existing file (a model file on that drive), opened read-only with
//!   the OS cache bypassed (`FILE_FLAG_NO_BUFFERING` on Windows, `O_DIRECT` on Linux) and aligned
//!   buffers, so the number is the drive and not RAM. Never writes.
//! - Write (only on an explicit request): writes a temporary file of at most 2 GiB in an `Anvil`
//!   folder on that drive, reads it back the same way, and deletes it, whatever happens.
//!
//! Both stop after a time limit. Results are stored in `<home>/storage-speed.json`.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Instant;

use serde::{Deserialize, Serialize};

use crate::{Error, Result};

/// Largest temporary file the write test creates.
pub const MAX_WRITE_BYTES: u64 = 2 << 30;
/// Default write test size.
pub const DEFAULT_WRITE_BYTES: u64 = 1 << 30;
/// Read at most this much of a model file.
pub const MAX_READ_BYTES: u64 = 8 << 30;
/// Smallest file worth timing; smaller files finish before the drive reaches full speed.
pub const MIN_READ_FILE: u64 = 512 << 20;
/// Each test stops after this many seconds.
pub const TIME_LIMIT_S: f64 = 15.0;
const BUF: usize = 32 << 20;
const ALIGN: usize = 4096;

/// How fast an engine turns read bytes into a loaded model, in MB/s, beyond the disk read itself
/// (parsing, allocation, upload to VRAM). Fitted on the reference PC (RTX 5090, llama.cpp CUDA in
/// LM Studio): a 22.85 GB GGUF loaded in 11.8 s from a Gen5 drive and 14.0 s from a Gen4 drive.
/// An estimate for other machines; the disk part is measured.
pub const ENGINE_INGEST_MBPS: f64 = 2300.0;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SpeedKind {
    Read,
    Write,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SpeedResult {
    pub drive_id: String,
    pub mount: String,
    pub kind: SpeedKind,
    pub bytes: u64,
    pub seconds: f64,
    /// Decimal megabytes per second (1 MB = 1,000,000 bytes), like drive spec sheets.
    pub mb_per_s: f64,
    /// File name read (never the full path), or "temporary file".
    pub source: String,
    /// The OS cache was bypassed; false on platforms where Anvil cannot (the number may be RAM).
    pub cache_bypassed: bool,
    /// RFC 3339 time of the test.
    pub at: String,
}

/// Seconds to load a model: the disk read plus the engine's own work (`ENGINE_INGEST_MBPS`).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct LoadEstimate {
    pub disk_s: f64,
    pub total_s: f64,
}

pub fn load_estimate(model_bytes: u64, read_mbps: f64) -> LoadEstimate {
    let mb = model_bytes as f64 / 1e6;
    let disk_s = if read_mbps > 0.0 { mb / read_mbps } else { f64::INFINITY };
    LoadEstimate { disk_s, total_s: disk_s + mb / ENGINE_INGEST_MBPS }
}

/// The largest file at least `MIN_READ_FILE` long on `mount`, from (path, size) pairs.
pub fn pick_read_file<'a>(files: &'a [(String, u64)], mount: &str, mounts: &[String]) -> Option<&'a (String, u64)> {
    files
        .iter()
        .filter(|(p, size)| *size >= MIN_READ_FILE && super::mount_of(p, mounts).is_some_and(|m| super::same_mount(&m, mount)))
        .max_by_key(|(_, size)| *size)
}

/// Keep the newest result per drive and kind, newest first.
pub fn merge(mut history: Vec<SpeedResult>, new: SpeedResult) -> Vec<SpeedResult> {
    history.retain(|r| !(r.drive_id == new.drive_id && r.kind == new.kind));
    history.insert(0, new);
    history
}

pub fn load_history(path: &Path) -> Vec<SpeedResult> {
    std::fs::read_to_string(path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

pub fn save_history(path: &Path, h: &[SpeedResult]) -> Result<()> {
    std::fs::write(path, serde_json::to_string_pretty(h)?)?;
    Ok(())
}

/// A heap buffer whose working slice starts on a 4096-byte boundary (needed for unbuffered I/O).
struct Aligned {
    raw: Vec<u8>,
    off: usize,
}

impl Aligned {
    fn new(len: usize) -> Aligned {
        let raw = vec![0u8; len + ALIGN];
        let off = (ALIGN - (raw.as_ptr() as usize % ALIGN)) % ALIGN;
        Aligned { raw, off }
    }
    fn slice(&mut self, len: usize) -> &mut [u8] {
        &mut self.raw[self.off..self.off + len]
    }
}

fn open_uncached_read(path: &Path) -> Result<(std::fs::File, bool)> {
    let mut o = std::fs::OpenOptions::new();
    o.read(true);
    let bypass = uncached_flags(&mut o, false);
    match o.open(path) {
        Ok(f) => {
            let bypass = bypass || no_cache_after_open(&f);
            Ok((f, bypass))
        }
        // Some filesystems (tmpfs) refuse uncached I/O: read normally and say so.
        Err(_) if bypass => Ok((std::fs::File::open(path)?, false)),
        Err(e) => Err(e.into()),
    }
}

/// macOS has no open flag for uncached I/O: `fcntl(F_NOCACHE, 1)` on the open file instead, so a
/// model that was just loaded is not "read" from the page cache. False elsewhere.
#[allow(unused_variables)]
fn no_cache_after_open(f: &std::fs::File) -> bool {
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::io::AsRawFd;
        const F_NOCACHE: i32 = 48;
        unsafe extern "C" {
            fn fcntl(fd: i32, cmd: i32, ...) -> i32;
        }
        // SAFETY: fcntl on a file descriptor this File owns; F_NOCACHE takes an int.
        return unsafe { fcntl(f.as_raw_fd(), F_NOCACHE, 1i32) } != -1;
    }
    #[allow(unreachable_code)]
    false
}

#[allow(unused_variables)]
fn uncached_flags(o: &mut std::fs::OpenOptions, write: bool) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const NO_BUFFERING: u32 = 0x2000_0000;
        const SEQUENTIAL_SCAN: u32 = 0x0800_0000;
        const WRITE_THROUGH: u32 = 0x8000_0000;
        o.custom_flags(NO_BUFFERING | if write { WRITE_THROUGH } else { SEQUENTIAL_SCAN });
        true
    }
    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "x86")))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.custom_flags(0o40000); // O_DIRECT
        true
    }
    #[cfg(all(target_os = "linux", any(target_arch = "aarch64", target_arch = "arm")))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.custom_flags(0o200000); // O_DIRECT
        true
    }
    #[cfg(not(any(windows, all(target_os = "linux", any(target_arch = "x86_64", target_arch = "x86", target_arch = "aarch64", target_arch = "arm")))))]
    {
        false
    }
}

/// Read `path` sequentially, up to `max_bytes` or `TIME_LIMIT_S`. Returns (bytes, seconds,
/// cache bypassed). Opens the file read-only.
pub fn read_file(path: &Path, max_bytes: u64) -> Result<(u64, f64, bool)> {
    let (mut f, bypass) = open_uncached_read(path)?;
    let mut buf = Aligned::new(BUF);
    let start = Instant::now();
    let mut total = 0u64;
    while total < max_bytes && start.elapsed().as_secs_f64() < TIME_LIMIT_S {
        let n = f.read(buf.slice(BUF))?;
        if n == 0 {
            break;
        }
        total += n as u64;
    }
    let secs = start.elapsed().as_secs_f64().max(1e-6);
    if total < (64 << 20) {
        return Err(Error::Invalid(format!("read only {total} bytes; the file is too small to time")));
    }
    Ok((total, secs, bypass))
}

/// Deletes the test file, and the folder when this test created it, on every exit path.
struct Cleanup {
    file: PathBuf,
    dir_created: Option<PathBuf>,
}

impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.file);
        if let Some(d) = &self.dir_created {
            let _ = std::fs::remove_dir(d);
        }
    }
}

/// Write `bytes` (rounded to whole buffers, capped at `MAX_WRITE_BYTES`) to a new temporary file
/// in `dir`, flush it to the drive, read it back uncached, then delete it. Refuses when `dir`'s
/// drive would keep less than twice the test size plus 5 GiB free. Returns (write, read) as
/// (bytes, seconds, cache bypassed).
pub fn write_test(dir: &Path, bytes: u64, free_bytes: u64) -> Result<((u64, f64, bool), (u64, f64, bool))> {
    let bytes = bytes.clamp(BUF as u64, MAX_WRITE_BYTES) / BUF as u64 * BUF as u64;
    if free_bytes < bytes * 2 + (5 << 30) {
        return Err(Error::Invalid("not enough free space for a safe write test".into()));
    }
    let dir_created = if dir.exists() {
        None
    } else {
        std::fs::create_dir_all(dir)?;
        Some(dir.to_path_buf())
    };
    let file = dir.join(format!("anvil-speedtest-{}.tmp", std::process::id()));
    if file.exists() {
        return Err(Error::Invalid(format!("{} already exists", file.display())));
    }
    let _cleanup = Cleanup { file: file.clone(), dir_created };
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    let mut bypass = uncached_flags(&mut o, true);
    let mut f = match o.open(&file) {
        Ok(f) => {
            bypass = bypass || no_cache_after_open(&f);
            f
        }
        Err(_) if bypass => {
            bypass = false;
            std::fs::OpenOptions::new().write(true).create_new(true).open(&file)?
        }
        Err(e) => return Err(e.into()),
    };
    let mut buf = Aligned::new(BUF);
    // Incompressible bytes, so a compressing controller cannot shortcut the test.
    let mut x: u64 = 0x9E37_79B9_7F4A_7C15;
    for chunk in buf.slice(BUF).chunks_mut(8) {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        chunk.copy_from_slice(&x.to_le_bytes()[..chunk.len()]);
    }
    let start = Instant::now();
    let mut written = 0u64;
    while written < bytes && start.elapsed().as_secs_f64() < TIME_LIMIT_S {
        f.write_all(buf.slice(BUF))?;
        written += BUF as u64;
    }
    f.sync_all()?;
    let wsecs = start.elapsed().as_secs_f64().max(1e-6);
    drop(f);
    let read = read_file(&file, written)?;
    Ok(((written, wsecs, bypass), read))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn estimates_match_the_reference_pc() {
        // 22.85 GB: 11.8 s measured from the Kingston (about 12 GB/s raw), 14.0 s from the T500.
        let k = load_estimate(22_850_000_000, 12_000.0);
        let t = load_estimate(22_850_000_000, 6_500.0);
        assert!((k.total_s - 11.8).abs() < 0.6, "{k:?}");
        assert!((t.total_s - 14.0).abs() < 0.8, "{t:?}");
        assert!(load_estimate(1, 0.0).total_s.is_infinite());
    }

    #[test]
    fn picks_the_largest_file_on_the_drive() {
        let files = vec![
            ("C:\\a\\small.gguf".to_string(), 100 << 20),
            ("C:\\a\\big.gguf".to_string(), 20 << 30),
            ("E:\\b\\bigger.gguf".to_string(), 30 << 30),
            ("c:\\a\\mid.gguf".to_string(), 5 << 30),
        ];
        let mounts = vec!["C:\\".to_string(), "E:\\".to_string()];
        assert_eq!(pick_read_file(&files, "C:\\", &mounts).unwrap().0, "C:\\a\\big.gguf");
        assert_eq!(pick_read_file(&files, "E:\\", &mounts).unwrap().0, "E:\\b\\bigger.gguf");
        assert!(pick_read_file(&files, "D:\\", &mounts).is_none());
    }

    #[test]
    fn merge_keeps_newest_per_drive_and_kind() {
        let r = |d: &str, k, mb| SpeedResult { drive_id: d.into(), mount: "C:\\".into(), kind: k, bytes: 1, seconds: 1.0, mb_per_s: mb, source: "x".into(), cache_bypassed: true, at: "t".into() };
        let h = merge(vec![r("disk1", SpeedKind::Read, 1.0), r("disk2", SpeedKind::Read, 2.0)], r("disk1", SpeedKind::Read, 3.0));
        assert_eq!(h.len(), 2);
        assert_eq!(h[0].mb_per_s, 3.0);
        let h = merge(h, r("disk1", SpeedKind::Write, 4.0));
        assert_eq!(h.len(), 3);
    }

    #[test]
    fn write_test_cleans_up_and_refuses_low_space() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("Anvil");
        assert!(write_test(&dir, 16 << 20, 1 << 30).is_err());
        assert!(!dir.exists());
        let ((w, ws, _), (r, rs, _)) = write_test(&dir, 64 << 20, u64::MAX / 4).unwrap();
        assert_eq!(w, 64 << 20);
        assert_eq!(r, 64 << 20);
        assert!(ws > 0.0 && rs > 0.0);
        // The file and the folder it created are gone.
        assert!(!dir.exists());
    }

    #[test]
    fn aligned_buffers() {
        let mut a = Aligned::new(BUF);
        assert_eq!(a.slice(BUF).as_ptr() as usize % ALIGN, 0);
    }
}
