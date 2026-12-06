//! Engines Anvil starts itself: tracked so they can be stopped (and are stopped on exit), with
//! their console output kept in memory, written to `<Anvil home>/logs/<key>.log`, and streamed
//! to the UI as `engine://log` events. Engines that were already running are never touched.
//! Exited engines stay listed (stopped or crashed, with their last log lines) until restarted.
//!
//! What to start is decided before anything here runs (`crate::engine_guard`); this module only
//! spawns, loads, stops and keeps the records. On Unix each engine runs in its own process
//! group, so Stop reaches whatever it started (TERM, a grace period, then KILL); on Windows the
//! process tree is ended with `taskkill /T` and every engine sits in a job object that Windows
//! closes, with the engines in it, when Anvil exits or crashes.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anvil_core::engines::runstate::{self, ManagedRecord};
use anvil_core::engines::start_guard::mask_secrets;
use anvil_core::engines::EngineKind;
use anvil_core::profiles::Profile;
use anvil_core::{Error, Result};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

/// How long an engine gets to exit after TERM before it is killed.
const STOP_GRACE: Duration = Duration::from_secs(5);

const MAX_LINES: usize = 2000;

type Logs = Arc<Mutex<BTreeMap<String, VecDeque<String>>>>;
type LogFiles = Arc<Mutex<BTreeMap<String, std::fs::File>>>;

struct Tracked {
    child: Option<Child>,
    started: StartedEngine,
    record: ManagedRecord,
}

#[derive(Default)]
pub struct RunningEngines {
    tracked: Mutex<BTreeMap<String, Tracked>>,
    /// Exited engines, newest first per key (see `runstate::prune_finished`).
    finished: Mutex<Vec<ManagedRecord>>,
    logs: Logs,
    files: LogFiles,
    log_dir: Option<PathBuf>,
    /// Keys with a start in progress: a second press while the first is still starting is
    /// refused instead of starting a second server or loading a second copy of the model.
    starting: Mutex<BTreeSet<String>>,
    /// Held while a start looks at the ports, decides and spawns, so two starts never both find
    /// the same port free (`crate::engine_guard`).
    pub start_lock: tokio::sync::Mutex<()>,
    /// Windows: the job object every engine is put in (closed by Windows when Anvil exits).
    #[cfg(windows)]
    job: Option<win_job::Job>,
}

/// Keys claimed as starting until dropped (also when the start fails or panics).
pub struct Claim {
    owner: Arc<RunningEngines>,
    keys: Vec<String>,
}

impl Drop for Claim {
    fn drop(&mut self) {
        if let Ok(mut set) = self.owner.starting.lock() {
            for k in &self.keys {
                set.remove(k);
            }
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct StartedEngine {
    /// Key used for stop and logs: the profile name, or the engine id for a quick launch.
    pub profile: String,
    pub engine: EngineKind,
    pub base_url: String,
    pub pid: Option<u32>,
    /// What was run, shown in the console header.
    pub command: Vec<String>,
    /// Profile fields the engine could not take from Anvil, with where to set them.
    #[serde(default)]
    pub not_applied: Vec<String>,
    /// Nothing was started or loaded: the engine already served what was asked (`base_url`).
    #[serde(default)]
    pub reused: bool,
    /// What happened, in plain words, when it is not just "started": reused, loaded into a
    /// running server, moved to a free port, settings that did not apply.
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Serialize, Clone)]
struct LogLine {
    profile: String,
    line: String,
}

fn no_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let _ = cmd;
}

fn safe_name(key: &str) -> String {
    key.chars().map(|c| if c.is_ascii_alphanumeric() || "._-".contains(c) { c } else { '_' }).collect()
}

impl RunningEngines {
    /// Keep console logs in `dir` as well as in memory.
    pub fn with_log_dir(dir: PathBuf) -> Self {
        RunningEngines {
            log_dir: Some(dir),
            #[cfg(windows)]
            job: win_job::Job::new(),
            ..Default::default()
        }
    }

    /// Move processes that exited since the last look to `finished`.
    fn reap(&self) {
        let mut map = self.tracked.lock().unwrap();
        let mut done = Vec::new();
        for (key, t) in map.iter_mut() {
            if let Some(child) = t.child.as_mut() {
                if let Ok(Some(status)) = child.try_wait() {
                    t.record.alive = false;
                    t.record.exit_code = status.code();
                    done.push(key.clone());
                }
            }
        }
        let mut finished = self.finished.lock().unwrap();
        for key in done {
            if let Some(t) = map.remove(&key) {
                finished.push(t.record);
            }
        }
        runstate::prune_finished(&mut finished, 1);
    }

    /// Engines started by Anvil that are still alive. LM Studio's server has no process of
    /// Anvil's to watch, so it counts until stopped (presence says whether it still answers).
    pub fn list(&self) -> Vec<StartedEngine> {
        self.reap();
        self.tracked.lock().unwrap().values().map(|t| t.started.clone()).collect()
    }

    /// Claim keys for a start (the run key, and for LM Studio the model being loaded); an error
    /// when a start holding any of them is still running.
    pub fn claim(self: &Arc<Self>, keys: &[String]) -> Result<Claim> {
        let mut set = self.starting.lock().unwrap();
        if let Some(k) = keys.iter().find(|k| set.contains(*k)) {
            let what = k.strip_prefix("load:").unwrap_or(k);
            return Err(Error::Other(format!("{what} is already starting; wait for it to answer")));
        }
        set.extend(keys.iter().cloned());
        Ok(Claim { owner: self.clone(), keys: keys.to_vec() })
    }

    /// Whether a start of `key` is in progress.
    pub fn is_starting(&self, key: &str) -> bool {
        self.starting.lock().unwrap().contains(key)
    }

    /// The live record of `key`, if Anvil holds one.
    pub fn live_record(&self, key: &str) -> Option<ManagedRecord> {
        self.records().into_iter().find(|r| r.key == key && r.is_live())
    }

    /// Everything Anvil started in this session, alive or not.
    pub fn records(&self) -> Vec<ManagedRecord> {
        self.reap();
        let mut v: Vec<ManagedRecord> = self.tracked.lock().unwrap().values().map(|t| t.record.clone()).collect();
        v.extend(self.finished.lock().unwrap().iter().cloned());
        v
    }

    /// The profile an engine was started with (alive or finished), for a restart.
    pub fn profile_of(&self, key: &str) -> Option<Profile> {
        self.records().into_iter().find(|r| r.key == key).and_then(|r| r.profile)
    }

    /// Console lines in memory; after a restart of Anvil, the end of the log file instead.
    pub fn logs(&self, key: &str) -> Vec<String> {
        let mem: Vec<String> = self.logs.lock().unwrap().get(key).map(|q| q.iter().cloned().collect()).unwrap_or_default();
        if !mem.is_empty() {
            return mem;
        }
        match &self.log_dir {
            Some(d) => anvil_core::store::tail_lines(&d.join(format!("{}.log", safe_name(key))), MAX_LINES),
            None => vec![],
        }
    }

    fn push_log(logs: &Logs, files: &LogFiles, app: &AppHandle, key: &str, line: String) {
        {
            let mut map = logs.lock().unwrap();
            let q = map.entry(key.to_string()).or_default();
            q.push_back(line.clone());
            while q.len() > MAX_LINES {
                q.pop_front();
            }
        }
        if let Some(f) = files.lock().unwrap().get_mut(key) {
            let _ = writeln!(f, "{line}");
        }
        let _ = app.emit("engine://log", LogLine { profile: key.to_string(), line });
    }

    /// Start a fresh log for `key`: the previous file becomes `<key>.prev.log`.
    fn open_log(&self, key: &str) {
        self.logs.lock().unwrap().insert(key.to_string(), VecDeque::new());
        let Some(dir) = &self.log_dir else { return };
        let _ = std::fs::create_dir_all(dir);
        let path = dir.join(format!("{}.log", safe_name(key)));
        let _ = std::fs::rename(&path, dir.join(format!("{}.prev.log", safe_name(key))));
        if let Ok(f) = std::fs::File::create(&path) {
            self.files.lock().unwrap().insert(key.to_string(), f);
        }
    }

    fn record(key: &str, engine: EngineKind, base_url: &str, pid: Option<u32>, command: Vec<String>, profile: &Profile) -> ManagedRecord {
        let command = mask_secrets(&command);
        ManagedRecord {
            key: key.to_string(),
            engine,
            base_url: base_url.to_string(),
            pid,
            command,
            started_at: chrono::Utc::now().to_rfc3339(),
            alive: pid.is_some(),
            exit_code: None,
            stopped_by_user: false,
            profile: Some(profile.clone()),
            loaded: vec![],
            server_started: false,
        }
    }

    /// Spawn a long-running engine process and stream its output.
    fn spawn(&self, app: &AppHandle, profile: &Profile, key: &str, exe: &str, args: Vec<String>, base_url: String) -> Result<StartedEngine> {
        self.reap();
        if self.tracked.lock().unwrap().get(key).is_some_and(|t| t.child.is_some()) {
            return Err(Error::Invalid(format!("{key} is already running; stop it first")));
        }
        let mut cmd = Command::new(exe);
        cmd.args(&args).envs(&profile.env).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        no_window(&mut cmd);
        // Its own process group, so Stop can signal everything the engine starts.
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        let mut child = cmd.spawn().map_err(|e| Error::Other(format!("could not start {exe}: {e}")))?;
        #[cfg(windows)]
        if let Some(job) = &self.job {
            job.add(&child);
        }
        self.open_log(key);
        let header = format!("$ {} {}", exe, mask_secrets(&args).join(" "));
        Self::push_log(&self.logs, &self.files, app, key, header);
        for stream in [child.stdout.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>), child.stderr.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>)]
            .into_iter()
            .flatten()
        {
            let logs = self.logs.clone();
            let files = self.files.clone();
            let app = app.clone();
            let key = key.to_string();
            std::thread::spawn(move || {
                for line in BufReader::new(stream).lines().map_while(|l| l.ok()) {
                    Self::push_log(&logs, &files, &app, &key, line);
                }
                Self::push_log(&logs, &files, &app, &key, "[process ended]".into());
            });
        }
        let command: Vec<String> = std::iter::once(exe.to_string()).chain(mask_secrets(&args)).collect();
        let started = StartedEngine { profile: key.to_string(), engine: profile.engine, base_url: base_url.clone(), pid: Some(child.id()), command: command.clone(), not_applied: vec![], reused: false, note: None };
        let record = Self::record(key, profile.engine, &base_url, Some(child.id()), command, profile);
        self.tracked.lock().unwrap().insert(key.to_string(), Tracked { child: Some(child), started: started.clone(), record });
        Ok(started)
    }

    /// Run a short command (e.g. `lms load`) to completion, logging its output.
    fn run_once(&self, app: &AppHandle, key: &str, exe: &str, args: &[String], env: &std::collections::BTreeMap<String, String>) -> Result<()> {
        Self::push_log(&self.logs, &self.files, app, key, format!("$ {} {}", exe, mask_secrets(args).join(" ")));
        let mut cmd = Command::new(exe);
        cmd.args(args).envs(env);
        no_window(&mut cmd);
        let out = cmd.output().map_err(|e| Error::Other(format!("could not run {exe}: {e}")))?;
        for line in String::from_utf8_lossy(&out.stdout).lines().chain(String::from_utf8_lossy(&out.stderr).lines()) {
            Self::push_log(&self.logs, &self.files, app, key, line.to_string());
        }
        if out.status.success() {
            Ok(())
        } else {
            Err(Error::Other(format!("{exe} {} failed ({})", args.first().map(String::as_str).unwrap_or(""), out.status)))
        }
    }

    /// Start an engine process for a profile on the port already set in `profile.port` (the
    /// start guard picked it). The caller holds the claim for the run key.
    /// - llama.cpp, Strata, KoboldCpp, llamafile, MLX-LM and llama-swap: the arguments from
    ///   `model_ops::spawn_argv` (`model_path` is the GGUF file or Strata run config).
    /// - Ollama: `ollama serve`, its address in `OLLAMA_HOST`.
    ///
    /// LM Studio's server is not a process of Anvil's: see [`RunningEngines::lms_start`].
    pub fn start(&self, app: &AppHandle, profile: &Profile, exe: &str, model_path: Option<&str>) -> Result<StartedEngine> {
        let key = profile.name.clone();
        let port = profile.port.ok_or_else(|| Error::Other(format!("no port was chosen for {key}")))?;
        let base_url = format!("http://127.0.0.1:{port}");
        let mut started = match profile.engine {
            EngineKind::Ollama => {
                // `ollama serve` takes its address from OLLAMA_HOST, not a flag.
                let mut with_host = profile.clone();
                with_host.env = anvil_core::engines::launch::ollama_env(profile);
                let url = format!("http://127.0.0.1:{}", anvil_core::engines::launch::ollama_port(&with_host));
                self.spawn(app, &with_host, &key, exe, vec!["serve".into()], url)?
            }
            EngineKind::LmStudio => return Err(Error::Other("LM Studio's server is started with lms, not spawned".into())),
            kind => {
                let argv = anvil_core::engines::model_ops::spawn_argv(profile, model_path)?;
                if kind == EngineKind::MlxLm {
                    // mlx_lm 0.32.2 answers /v1/models with an empty body when the Hugging Face
                    // cache folder does not exist yet (see engines::mlx).
                    anvil_core::engines::mlx::ensure_hf_cache(&profile.env);
                }
                let started = self.spawn(app, profile, &key, exe, argv, base_url)?;
                if anvil_core::engines::launch::uses_launch_args(kind) {
                    if let Ok(la) = anvil_core::engines::launch::launch_args(kind, profile, model_path.unwrap_or(&profile.model)) {
                        for n in &la.not_applied {
                            Self::push_log(&self.logs, &self.files, app, &key, format!("[anvil] not applied: {n}"));
                        }
                    }
                }
                started
            }
        };
        // Ollama takes some fields elsewhere: say so instead of dropping them.
        started.not_applied = anvil_core::engines::launch::server_not_applied(profile);
        for n in &started.not_applied {
            Self::push_log(&self.logs, &self.files, app, &started.profile, format!("[anvil] not applied: {n}"));
        }
        Ok(started)
    }

    /// LM Studio: `lms server start --port` when `start_server` (its server was not running),
    /// then `lms load` (`load_args`, or the profile's own) when there is a model. Anvil records
    /// the models it loaded and whether it started the server, so Stop undoes exactly that; a
    /// quick load into a server another quick load already used adds to that record. A failed
    /// load stops a server Anvil started for it again. `identifier` is what the model is loaded
    /// as (the profile name, or the model key for a quick load).
    pub fn lms_start(&self, app: &AppHandle, profile: &Profile, exe: &str, port: u16, start_server: bool, load_args: Option<Vec<String>>, identifier: Option<String>) -> Result<StartedEngine> {
        let key = profile.name.clone();
        let earlier = self.live_record(&key).filter(|r| r.pid.is_none());
        if earlier.is_none() {
            self.open_log(&key);
        }
        if start_server {
            self.run_once(app, &key, exe, &["server".into(), "start".into(), "--port".into(), port.to_string()], &profile.env)?;
        }
        let mut command = vec![exe.to_string()];
        if start_server {
            command.extend(["server".into(), "start".into(), "--port".into(), port.to_string()]);
        }
        let mut loaded = earlier.as_ref().map(|r| r.loaded.clone()).unwrap_or_default();
        if !profile.model.trim().is_empty() {
            let args = load_args.unwrap_or_else(|| profile.lms_load_args());
            if let Err(e) = self.run_once(app, &key, exe, &args, &profile.env) {
                if start_server {
                    let _ = self.run_once(app, &key, exe, &["server".into(), "stop".into()], &profile.env);
                    Self::push_log(&self.logs, &self.files, app, &key, "[anvil] the load failed, so the server Anvil started for it was stopped again".into());
                }
                return Err(e);
            }
            if start_server {
                command = vec![exe.to_string()];
            }
            command.extend(mask_secrets(&args));
            let id = identifier.unwrap_or_else(|| profile.model.trim().to_string());
            if !loaded.contains(&id) {
                loaded.push(id);
            }
        }
        let base_url = format!("http://127.0.0.1:{port}");
        let started = StartedEngine { profile: key.clone(), engine: profile.engine, base_url: base_url.clone(), pid: None, command: command.clone(), not_applied: anvil_core::engines::launch::server_not_applied(profile), reused: false, note: None };
        for n in &started.not_applied {
            Self::push_log(&self.logs, &self.files, app, &key, format!("[anvil] not applied: {n}"));
        }
        let mut record = Self::record(&key, profile.engine, &base_url, None, command, profile);
        record.loaded = loaded;
        record.server_started = start_server || earlier.as_ref().is_some_and(|r| r.server_started);
        if let Some(e) = &earlier {
            record.started_at = e.started_at.clone();
        }
        self.reap();
        self.tracked.lock().unwrap().insert(key, Tracked { child: None, started: started.clone(), record });
        Ok(started)
    }

    /// Stop a run Anvil started and move it to the finished list. Returns its record (with
    /// `alive` false), or `None` when Anvil holds no run under `key`. A process gets TERM, then
    /// KILL after `STOP_GRACE` (Windows: its tree is ended at once). LM Studio's server is not
    /// Anvil's process: the caller unloads the model and stops the server as the record says.
    pub fn stop(&self, key: &str) -> Result<Option<ManagedRecord>> {
        let entry = self.tracked.lock().unwrap().remove(key);
        let Some(mut t) = entry else { return Ok(None) };
        if let Some(child) = t.child.as_mut() {
            let pid = child.id();
            t.record.exit_code = stop_child(child, STOP_GRACE);
            if t.record.engine == EngineKind::KoboldCpp {
                remove_unpacked_copy(pid);
            }
        }
        t.record.alive = false;
        t.record.stopped_by_user = true;
        self.files.lock().unwrap().remove(key);
        let rec = t.record.clone();
        let mut finished = self.finished.lock().unwrap();
        finished.push(t.record);
        runstate::prune_finished(&mut finished, 1);
        Ok(Some(rec))
    }

    /// Forget an LM Studio model unloaded elsewhere (the models drawer), so Stop does not try to
    /// unload it again.
    pub fn forget_loaded(&self, identifier: &str) {
        for t in self.tracked.lock().unwrap().values_mut() {
            t.record.loaded.retain(|id| id != identifier);
        }
    }

    /// A line in a run's console from Anvil itself (what Stop did, for example).
    pub fn note(&self, app: &AppHandle, key: &str, line: String) {
        Self::push_log(&self.logs, &self.files, app, key, format!("[anvil] {line}"));
    }

    /// Run a short command for a run (`lms unload`), its output going to that run's console.
    pub fn run_for(&self, app: &AppHandle, key: &str, exe: &str, args: &[String]) -> Result<()> {
        self.run_once(app, key, exe, args, &Default::default())
    }

    /// Stop every engine Anvil started (on exit): TERM to all, a short grace, then KILL.
    pub fn stop_all(&self) {
        let mut map = self.tracked.lock().unwrap();
        let mut children: Vec<(u32, EngineKind, Child)> = std::mem::take(&mut *map).into_values().filter_map(|t| t.child.map(|c| (c.id(), t.record.engine, c))).collect();
        for (_, _, child) in children.iter_mut() {
            terminate(child);
        }
        let until = Instant::now() + Duration::from_secs(3);
        while Instant::now() < until && children.iter_mut().any(|(_, _, c)| matches!(c.try_wait(), Ok(None))) {
            std::thread::sleep(Duration::from_millis(100));
        }
        for (pid, engine, mut child) in children {
            if matches!(child.try_wait(), Ok(None)) {
                kill_now(&mut child);
            }
            let _ = child.wait();
            if engine == EngineKind::KoboldCpp {
                remove_unpacked_copy(pid);
            }
        }
    }

    /// What a start that reused a running server returns: nothing new was started or loaded.
    pub fn reused(&self, engine: EngineKind, base_url: &str, owner: Option<&str>, note: String) -> StartedEngine {
        let rec = owner.and_then(|k| self.live_record(k));
        StartedEngine {
            profile: owner.unwrap_or_default().to_string(),
            engine,
            base_url: base_url.to_string(),
            pid: rec.as_ref().and_then(|r| r.pid),
            command: rec.map(|r| r.command).unwrap_or_default(),
            not_applied: vec![],
            reused: true,
            note: Some(note),
        }
    }
}

/// KoboldCpp is a one-file PyInstaller program: killed, it leaves its 1.1 GB unpacked copy in
/// the temp folder (`anvil_core::engines::launch::pyinstaller_leftovers`). Remove it.
fn remove_unpacked_copy(pid: u32) {
    let temp = std::env::temp_dir();
    let names: Vec<String> = std::fs::read_dir(&temp)
        .map(|rd| rd.flatten().filter_map(|e| e.file_name().into_string().ok()).collect())
        .unwrap_or_default();
    for name in anvil_core::engines::launch::pyinstaller_leftovers(&names, pid) {
        let _ = std::fs::remove_dir_all(temp.join(name));
    }
}

/// Stop a process and what it started, gently first: TERM to its process group, up to `grace`
/// to exit, then KILL. On Windows the tree is ended at once (`taskkill /T /F`; `.cmd` launchers
/// such as Strata's start the real server as a child of cmd.exe). Returns the exit code.
fn stop_child(child: &mut Child, grace: Duration) -> Option<i32> {
    if terminate(child) {
        let until = Instant::now() + grace;
        while Instant::now() < until {
            if let Ok(Some(status)) = child.try_wait() {
                return status.code();
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    kill_now(child);
    child.wait().ok().and_then(|s| s.code())
}

/// Ask a process (and its group) to exit. False when nothing could be signalled, so the
/// caller kills it at once.
fn terminate(child: &mut Child) -> bool {
    #[cfg(unix)]
    {
        unix_signal::group(child.id(), unix_signal::SIGTERM)
    }
    #[cfg(not(unix))]
    {
        let _ = child;
        false
    }
}

/// End a process and its children now.
fn kill_now(child: &mut Child) {
    #[cfg(windows)]
    {
        let mut tk = Command::new("taskkill");
        tk.args(["/T", "/F", "/PID", &child.id().to_string()]).stdout(Stdio::null()).stderr(Stdio::null());
        no_window(&mut tk);
        let _ = tk.status();
    }
    #[cfg(unix)]
    {
        // The leader has not been reaped yet (no `wait` succeeded), so its pid is still the group's.
        if matches!(child.try_wait(), Ok(None)) {
            unix_signal::group(child.id(), unix_signal::SIGKILL);
        }
    }
    let _ = child.kill();
}

/// Signals to a whole process group (the engine started with `process_group(0)` leads its own).
#[cfg(unix)]
mod unix_signal {
    pub const SIGTERM: i32 = 15;
    pub const SIGKILL: i32 = 9;

    unsafe extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }

    /// Send `sig` to the process group led by `pgid`. Never to group 0 or 1 (that would be
    /// Anvil's own group, or every process).
    pub fn group(pgid: u32, sig: i32) -> bool {
        match i32::try_from(pgid) {
            // SAFETY: kill(2) with a negative pid signals that process group; it touches no memory.
            Ok(pid) if pid > 1 => unsafe { kill(-pid, sig) == 0 },
            _ => false,
        }
    }
}

/// A Windows job object with "kill on job close": every engine is added to it, and when Anvil
/// exits or crashes Windows closes the handle and ends them, so none is left holding its port.
#[cfg(windows)]
mod win_job {
    use std::os::windows::io::AsRawHandle;

    type Handle = *mut core::ffi::c_void;

    #[repr(C)]
    #[derive(Default)]
    struct BasicLimits {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    #[derive(Default)]
    struct ExtendedLimits {
        basic: BasicLimits,
        io: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(attributes: *mut core::ffi::c_void, name: *const u16) -> Handle;
        fn SetInformationJobObject(job: Handle, class: i32, info: *mut core::ffi::c_void, len: u32) -> i32;
        fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
    }

    /// The job handle. It is never closed by Anvil: Windows closes it when the process ends.
    pub struct Job(Handle);

    // SAFETY: a job handle can be used from any thread.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        /// Best effort: `None` when Windows refuses (then Stop and exit still end the engines).
        pub fn new() -> Option<Job> {
            // SAFETY: plain Win32 calls with a zeroed, correctly sized limits struct.
            unsafe {
                let h = CreateJobObjectW(core::ptr::null_mut(), core::ptr::null());
                if h.is_null() {
                    return None;
                }
                let mut info = ExtendedLimits::default();
                info.basic.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(h, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, &mut info as *mut ExtendedLimits as *mut core::ffi::c_void, std::mem::size_of::<ExtendedLimits>() as u32);
                if ok == 0 {
                    return None;
                }
                Some(Job(h))
            }
        }

        /// Put a just-started engine in the job (ignored when Windows refuses, for example when
        /// Anvil itself runs in a job that does not allow it).
        pub fn add(&self, child: &std::process::Child) {
            // SAFETY: the child's process handle is valid while `child` is alive.
            unsafe {
                AssignProcessToJobObject(self.0, child.as_raw_handle() as Handle);
            }
        }
    }
}
