//! What the app and the CLI call: the storage overview, the speed tests, and the hint the Models
//! page shows. Thin glue over the pure modules.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::advice::{self, Advice, AdviceInput, Level, ModelRef, StorageAdvice};
use super::speed::{self, SpeedKind, SpeedResult};
use super::{mount_of, Drive, Media};
use crate::library::scan::LibraryFile;
use crate::{Error, Result};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct StorageView {
    pub drives: Vec<Drive>,
    /// Latest measurement per drive and kind, newest first.
    pub speeds: Vec<SpeedResult>,
    pub advice: StorageAdvice,
    pub library_dir: String,
    pub library_mount: Option<String>,
}

/// `name-00001-of-00003.gguf` -> `name.gguf`; other names unchanged.
pub fn model_key(file_name: &str) -> String {
    let lower = file_name.to_ascii_lowercase();
    if let Some(stem) = lower.strip_suffix(".gguf") {
        let parts: Vec<&str> = stem.rsplitn(3, '-').collect();
        if parts.len() == 3 && parts[1] == "of" && parts[0].chars().all(|c| c.is_ascii_digit()) && parts[2].rsplit('-').next().is_some_and(|i| i.chars().all(|c| c.is_ascii_digit())) {
            let base = &parts[2][..parts[2].rfind('-').unwrap_or(parts[2].len())];
            return format!("{}.gguf", &file_name[..base.len()]);
        }
    }
    file_name.to_string()
}

/// The largest `n` models (split parts summed, vision projectors left out), largest first.
pub fn largest_models(files: &[LibraryFile], n: usize) -> Vec<ModelRef> {
    let mut groups: Vec<(String, String, u64)> = Vec::new(); // (dir/key, display name, bytes)
    for f in files.iter().filter(|f| !f.mmproj) {
        let dir = Path::new(&f.path).parent().map(|p| p.display().to_string()).unwrap_or_default();
        let name = model_key(&f.file_name);
        let key = format!("{dir}|{}", name.to_ascii_lowercase());
        match groups.iter_mut().find(|g| g.0 == key) {
            Some(g) => g.2 += f.size,
            None => groups.push((key, name, f.size)),
        }
    }
    groups.sort_by(|a, b| b.2.cmp(&a.2).then(a.1.cmp(&b.1)));
    let mut out: Vec<ModelRef> = Vec::new();
    for (_, name, bytes) in groups {
        if out.iter().any(|m| m.name.eq_ignore_ascii_case(&name)) {
            continue;
        }
        out.push(ModelRef { name, bytes });
        if out.len() == n {
            break;
        }
    }
    out
}

fn all_mounts(drives: &[Drive]) -> Vec<String> {
    drives.iter().flat_map(|d| d.volumes.iter().map(|v| v.mount.clone())).collect()
}

/// Build the view. `files` are the library and engine-folder model files.
pub fn overview(drives: Vec<Drive>, speeds: Vec<SpeedResult>, library_dir: &Path, files: &[LibraryFile], vram_bytes: u64, ram_bytes: u64) -> StorageView {
    let lib = library_dir.display().to_string();
    let library_mount = mount_of(&lib, &all_mounts(&drives));
    // Count each physical file once (engine folders often hold hard links of library files).
    let mut seen = std::collections::HashSet::new();
    let library_bytes = files.iter().filter(|f| seen.insert((f.file_name.to_ascii_lowercase(), f.size))).map(|f| f.size).sum();
    let advice = advice::advise(&AdviceInput {
        drives: &drives,
        speeds: &speeds,
        library_mount: library_mount.clone(),
        library_dir: lib.clone(),
        library_bytes,
        models: largest_models(files, 3),
        vram_bytes,
        ram_bytes,
    });
    StorageView { drives, speeds, advice, library_dir: lib, library_mount }
}

/// One line for the Models page when downloads land on a slow drive (a hard drive or USB), or
/// when a clearly faster SSD is available. None when the library drive is fine.
pub fn library_hint(view: &StorageView) -> Option<Advice> {
    let lib = view.library_mount.as_deref()?;
    let d = view.drives.iter().find(|d| d.holds_mount(lib))?;
    let slow = d.media == Media::Hdd || d.bus == super::Bus::Usb;
    let plan = view.advice.move_plan.as_ref();
    if !slow && plan.is_none_or(|p| p.saves_s < 2.0) {
        return None;
    }
    let what = if d.media == Media::Hdd { "a hard drive" } else if d.bus == super::Bus::Usb { "an external USB drive" } else { "a slower drive" };
    let better = plan.map(|p| format!(" {} would load each model about {:.0} s faster; see Hardware, Storage.", p.to_mount.trim_end_matches('\\'), p.saves_s)).unwrap_or_default();
    Some(Advice {
        level: if slow { Level::Warn } else { Level::Info },
        drive_id: Some(d.id.clone()),
        title: format!("Downloads go to {} on {what}", lib.trim_end_matches('\\')),
        detail: format!("Models load from the library, so the drive sets load time.{better}"),
    })
}

/// Where the write test puts its temporary file: the Anvil folder when it is on that drive,
/// otherwise `<mount>/Anvil` (created for the test and removed after when it did not exist).
pub fn write_dir(drive: &Drive, home: &Path) -> Option<PathBuf> {
    let home_s = home.display().to_string();
    if drive.volumes.iter().any(|v| mount_of(&home_s, std::slice::from_ref(&v.mount)).is_some()) {
        return Some(home.to_path_buf());
    }
    drive.main_volume().map(|v| Path::new(&v.mount).join("Anvil"))
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn mbps(bytes: u64, secs: f64) -> f64 {
    (bytes as f64 / 1e6 / secs * 10.0).round() / 10.0
}

/// Run a test on `drive`. Read: the largest model file on the drive, read-only. Write: needs
/// `confirmed` on a hard drive; writes at most 2 GiB, reads it back, deletes it. Returns every
/// result produced (a write test also yields a read result) to merge into the history.
pub fn speed_test(drive: &Drive, kind: SpeedKind, files: &[LibraryFile], home: &Path, confirmed: bool) -> Result<Vec<SpeedResult>> {
    let mount = drive.main_volume().map(|v| v.mount.clone()).ok_or_else(|| Error::Invalid("this drive has no mounted volume".into()))?;
    let base = |kind: SpeedKind, bytes: u64, secs: f64, source: String, bypass: bool| SpeedResult {
        drive_id: drive.id.clone(),
        mount: mount.clone(),
        kind,
        bytes,
        seconds: (secs * 1000.0).round() / 1000.0,
        mb_per_s: mbps(bytes, secs),
        source,
        cache_bypassed: bypass,
        at: now(),
    };
    match kind {
        SpeedKind::Read => {
            let mounts: Vec<String> = drive.volumes.iter().map(|v| v.mount.clone()).collect();
            let pairs: Vec<(String, u64)> = files.iter().map(|f| (f.path.clone(), f.size)).collect();
            let (path, _) = drive
                .volumes
                .iter()
                .find_map(|v| speed::pick_read_file(&pairs, &v.mount, &mounts))
                .ok_or_else(|| Error::Invalid("no model file of at least 512 MB on this drive; the write test reads its own file back instead".into()))?;
            let (bytes, secs, bypass) = speed::read_file(Path::new(path), speed::MAX_READ_BYTES)?;
            let name = Path::new(path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            Ok(vec![base(SpeedKind::Read, bytes, secs, name, bypass)])
        }
        SpeedKind::Write => {
            if drive.media == Media::Hdd && !confirmed {
                return Err(Error::Invalid("a write test on a hard drive needs confirmation".into()));
            }
            let dir = write_dir(drive, home).ok_or_else(|| Error::Invalid("no folder to write the test file to".into()))?;
            let free = drive.main_volume().map(|v| v.free_bytes).unwrap_or(0);
            let ((wb, ws, wbyp), (rb, rs, rbyp)) = speed::write_test(&dir, speed::DEFAULT_WRITE_BYTES, free)?;
            Ok(vec![base(SpeedKind::Write, wb, ws, "temporary file".into(), wbyp), base(SpeedKind::Read, rb, rs, "temporary file".into(), rbyp)])
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::windows;

    fn file(path: &str, size: u64) -> LibraryFile {
        let name = path.rsplit(['/', '\\']).next().unwrap().to_string();
        LibraryFile { path: path.into(), root: String::new(), repo: None, mmproj: name.starts_with("mmproj"), extra_shard: false, file_name: name, size, model_size: size, shards: 1, ..Default::default() }
    }

    #[test]
    fn split_models_are_summed() {
        assert_eq!(model_key("Big-Q8_0-00001-of-00002.gguf"), "Big-Q8_0.gguf");
        assert_eq!(model_key("plain.gguf"), "plain.gguf");
        let files = vec![
            file("C:/m/Big-Q8_0-00001-of-00002.gguf", 40),
            file("C:/m/Big-Q8_0-00002-of-00002.gguf", 30),
            file("C:/m/small.gguf", 50),
            file("C:/m/mmproj-F16.gguf", 90),
            file("C:/lm/small.gguf", 50),
        ];
        let m = largest_models(&files, 3);
        assert_eq!(m.len(), 2);
        assert_eq!((m[0].name.as_str(), m[0].bytes), ("Big-Q8_0.gguf", 70));
        assert_eq!(m[1].name, "small.gguf");
    }

    #[test]
    fn hint_only_for_slow_library_drives() {
        let drives = windows::parse(include_str!("../../tests/fixtures/storage-windows-exia.json"));
        let files = vec![file("C:/Users/me/Anvil/models/q.gguf", 22_850_000_000)];
        let on_c = overview(drives.clone(), vec![], Path::new("C:\\Users\\me\\Anvil\\models"), &files, 32 << 30, 128 << 30);
        assert_eq!(on_c.library_mount.as_deref(), Some("C:\\"));
        assert!(library_hint(&on_c).is_none());
        let on_d = overview(drives, vec![], Path::new("D:\\Anvil\\models"), &files, 32 << 30, 128 << 30);
        let h = library_hint(&on_d).unwrap();
        assert_eq!(h.level, Level::Warn);
        assert!(h.title.contains("hard drive"));
    }

    #[test]
    fn write_dir_prefers_the_anvil_home() {
        let drives = windows::parse(include_str!("../../tests/fixtures/storage-windows-exia.json"));
        let c = drives.iter().find(|d| d.id == "disk1").unwrap();
        let e = drives.iter().find(|d| d.id == "disk2").unwrap();
        let home = Path::new("C:\\Users\\me\\Anvil");
        assert_eq!(write_dir(c, home).unwrap(), home);
        assert_eq!(write_dir(e, home).unwrap(), Path::new("E:\\").join("Anvil"));
    }

    #[test]
    fn hdd_write_needs_confirmation_and_read_needs_a_file() {
        let drives = windows::parse(include_str!("../../tests/fixtures/storage-windows-exia.json"));
        let d = drives.iter().find(|d| d.id == "disk0").unwrap();
        let home = Path::new("C:\\nowhere");
        assert!(speed_test(d, SpeedKind::Write, &[], home, false).unwrap_err().to_string().contains("confirmation"));
        assert!(speed_test(d, SpeedKind::Read, &[], home, false).unwrap_err().to_string().contains("no model file"));
    }
}
