//! The installed llama-server's own `--help`, read once per build and kept for the session (keyed
//! by the executable's path and modification time, so an update reads it again). Previews and
//! starts spell flags the way that build takes them and warn about raw arguments it would refuse
//! (`anvil_core::engines::flags`). Nothing here runs in tests: they parse the fixture in
//! `crates/anvil-core/tests/fixtures/engines/llama-server-help.txt`.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use anvil_core::engines::flags::HelpFlags;

/// How long `llama-server --help` may take (a CUDA build initializes its backends first).
const HELP_TIMEOUT: Duration = Duration::from_secs(15);

type Key = (PathBuf, Option<SystemTime>);

#[derive(Default)]
struct Cache {
    /// The last build read, and what its help listed (empty when it could not be read).
    entry: Option<(Key, HelpFlags)>,
    /// A build being read in the background.
    reading: Option<Key>,
}

fn cache() -> &'static Mutex<Cache> {
    static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(Cache::default()))
}

fn key(exe: &Path) -> Key {
    (exe.to_path_buf(), std::fs::metadata(exe).and_then(|m| m.modified()).ok())
}

fn some(h: &HelpFlags) -> Option<HelpFlags> {
    (!h.is_empty()).then(|| h.clone())
}

/// The help of the build at `exe`: from the cache, or read now (blocking, up to 15 seconds).
/// `None` when the build cannot be run or lists nothing.
pub fn read(exe: &Path) -> Option<HelpFlags> {
    if !exe.is_file() {
        return None;
    }
    let k = key(exe);
    if let Some((_, h)) = cache().lock().unwrap().entry.as_ref().filter(|(ek, _)| *ek == k) {
        return some(h);
    }
    let help = run_help(exe);
    cache().lock().unwrap().entry = Some((k, help.clone()));
    some(&help)
}

/// The cached help, or `None` while it is read in the background for the next call. For
/// commands that must not wait (the profile editor's live preview).
pub fn cached_or_warm(exe: &Path) -> Option<HelpFlags> {
    if !exe.is_file() {
        return None;
    }
    let k = key(exe);
    {
        let mut c = cache().lock().unwrap();
        if let Some((_, h)) = c.entry.as_ref().filter(|(ek, _)| *ek == k) {
            return some(h);
        }
        if c.reading.as_ref() == Some(&k) {
            return None;
        }
        c.reading = Some(k.clone());
    }
    let exe = exe.to_path_buf();
    std::thread::spawn(move || {
        let help = run_help(&exe);
        let mut c = cache().lock().unwrap();
        c.entry = Some((k, help));
        c.reading = None;
    });
    None
}

/// Run `exe --help` and parse what it prints (stdout and stderr: banners and backend logs are
/// skipped by the parser). An empty result when it cannot run or takes too long.
fn run_help(exe: &Path) -> HelpFlags {
    let mut cmd = Command::new(exe);
    cmd.arg("--help").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let Ok(mut child) = cmd.spawn() else { return HelpFlags::default() };
    let readers: Vec<std::thread::JoinHandle<String>> = [child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>), child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>)]
        .into_iter()
        .flatten()
        .map(|mut s| {
            std::thread::spawn(move || {
                let mut out = String::new();
                let _ = s.read_to_string(&mut out);
                out
            })
        })
        .collect();
    let until = Instant::now() + HELP_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return HelpFlags::default();
            }
        }
    }
    let text: String = readers.into_iter().filter_map(|r| r.join().ok()).collect::<Vec<_>>().join("\n");
    HelpFlags::parse(&text)
}
