//! Engines Anvil starts itself: tracked so they can be stopped (and are stopped on exit), with
//! their console output kept in memory, written to `<Anvil home>/logs/<key>.log`, and streamed
//! to the UI as `engine://log` events. Engines that were already running are never touched.
//! Exited engines stay listed (stopped or crashed, with their last log lines) until restarted.
//!
//! What to start is decided before anything here runs (`crate::engine_guard`); this module only
//! spawns, loads, stops and keeps the records. On Unix each engine runs in its own process
//! group, so Stop reaches whatever it started (TERM, a grace period, then KILL); on Windows the
//! process tree is ended with `taskkill /T` and every engine sits in a job object that Windows
//! closes, with the engines in it, when Anvil exits or crashes. The live runs are kept in
//! `<Anvil home>/run/engines.json`, and the next session takes back what a crash left running
//! on macOS and Linux (`adopt_leftovers`). With "Keep engines running" on (Settings), an engine
//! is started detached: its output goes to `<Anvil home>/logs/<key>.out`, which Anvil follows,
//! it is in no job object, and closing Anvil leaves it for the next session to take back. LM Studio's server and the models Anvil loaded into it are
//! not processes of Anvil's: Stop unloads them, but quitting Anvil leaves them to LM Studio.
//! (`PR_SET_PDEATHSIG` is not used on Linux: it fires when the spawning *thread* ends, and
//! engines are spawned from pooled blocking threads that end while the engine should run.)

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::io::{BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anvil_core::engines::effective::{self, LmStudioAnswer, LmStudioLoadVia};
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
/// Largest an engine's log file grows before it starts over (a router logs every request).
const MAX_LOG_FILE_BYTES: u64 = 20 << 20;

type Logs = Arc<Mutex<BTreeMap<String, VecDeque<String>>>>;
type LogFiles = Arc<Mutex<BTreeMap<String, std::fs::File>>>;

struct Tracked {
    /// `None` for runs with no process of Anvil's (LM Studio, router models) and for processes
    /// taken back from the last session (`adopt_leftovers`): those have `record.pid` and are
    /// reached by it.
    child: Option<Child>,
    started: StartedEngine,
    record: ManagedRecord,
    /// When the process started, as the process table says (`engines::leftovers`).
    process_started: Option<u64>,
    /// Set for a process that writes to a file and may outlive Anvil: how far that file is read.
    output: Option<Arc<AtomicU64>>,
}

impl Tracked {
    /// A process taken back from the last session: alive, with a pid but no `Child`.
    fn adopted(&self) -> bool {
        self.child.is_none() && self.record.alive && self.record.pid.is_some()
    }

    /// A live process of Anvil's, spawned now or taken back.
    fn has_process(&self) -> bool {
        self.child.is_some() || self.adopted()
    }
}

#[derive(Default)]
pub struct RunningEngines {
    tracked: Mutex<BTreeMap<String, Tracked>>,
    /// Exited engines, newest first per key (see `runstate::prune_finished`).
    finished: Mutex<Vec<ManagedRecord>>,
    logs: Logs,
    files: LogFiles,
    log_dir: Option<PathBuf>,
    /// `<Anvil home>/run/engines.json`: the live runs, so the next session can take back what a
    /// crash left running (`anvil_core::engines::leftovers`).
    runs_file: Option<PathBuf>,
    /// Settings, "Keep engines running": starts are detached, and `close` leaves them.
    keep: AtomicBool,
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
    /// Ephemeral identity of an ordinary child spawned in this app session.
    /// Absent for reused, adopted, shared router and model-only runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launch_id: Option<String>,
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
    /// LM Studio already had the model loaded with other settings than the profile's: each one
    /// that differs, in plain words. "Reload with this profile" (`lmstudio_reload`) applies them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub differs: Vec<String>,
}

/// How [`RunningEngines::lms_start`] loads the model (`effective::lmstudio_load_via`).
pub struct LmsLoad {
    pub via: LmStudioLoadVia,
    /// What `lms load` names the model (the profile name); `None` keeps LM Studio's key. A REST
    /// load always gets LM Studio's own name for the instance.
    pub identifier: Option<String>,
    /// LM Studio's API token for this server, when Anvil has one.
    pub api_key: Option<String>,
}

/// `POST /api/v1/models/load`, from a blocking thread. A server that does not answer at all
/// gets `lms load` too: the CLI reaches LM Studio without its HTTP server.
fn rest_load(base_url: &str, api_key: Option<&str>, body: &serde_json::Value, profile: &Profile) -> LmStudioAnswer {
    let url = format!("{base_url}/api/v1/models/load");
    let client = anvil_core::engines::detect::loopback_client(Duration::from_secs(900));
    let mut req = client.post(&url).json(body);
    if let Some(k) = api_key {
        req = req.bearer_auth(k);
    }
    let sent = tauri::async_runtime::block_on(async move {
        let r = req.send().await?;
        let status = r.status().as_u16();
        let text = r.text().await.unwrap_or_default();
        Ok::<_, reqwest::Error>((status, text))
    });
    match sent {
        Ok((status, text)) => effective::lmstudio_load_answer(status, &text, profile),
        Err(e) if e.is_connect() => LmStudioAnswer::UseCli("LM Studio's server did not answer the REST load".into()),
        Err(e) if e.is_timeout() => LmStudioAnswer::Failed("LM Studio did not finish loading within 15 minutes".into()),
        Err(e) => LmStudioAnswer::Failed(format!("the REST load failed: {e}")),
    }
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

fn matches_launch(start: &StartedEngine, record: &ManagedRecord, expected: &str, child_id: u32) -> bool {
    !expected.is_empty() && start.launch_id.as_deref() == Some(expected)
        && !start.reused && record.alive && !record.stopped_by_user && child_id > 0
        && start.pid == Some(child_id) && record.pid == Some(child_id)
        && start.engine == record.engine && start.engine != EngineKind::LmStudio
        && start.profile == record.key && record.key != anvil_core::engines::router::ROUTER_KEY
        && start.base_url == record.base_url
}

impl RunningEngines {
    /// Keep console logs in `dir` as well as in memory.
    pub fn with_log_dir(dir: PathBuf) -> Self {
        let runs_file = dir.parent().map(|home| home.join(anvil_core::engines::leftovers::RUNS_FILE));
        RunningEngines {
            log_dir: Some(dir),
            runs_file,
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
                    log::warn!("engine {key} (pid {:?}) exited on its own with {status}", t.record.pid);
                    done.push(key.clone());
                }
            } else if t.adopted() && !pid_alive(t.record.pid.unwrap_or(0)) {
                // Not Anvil's child: its exit code cannot be read.
                t.record.alive = false;
                done.push(key.clone());
            }
        }
        // The models loaded into a router that exited end with it: their rows say so instead
        // of waiting for a model no router will report.
        let ended_routers: Vec<(String, i32)> = done.iter().filter_map(|k| map.get(k)).filter(|t| t.record.key == anvil_core::engines::router::ROUTER_KEY).map(|t| (t.record.base_url.clone(), t.record.exit_code.unwrap_or(-1))).collect();
        for (url, code) in ended_routers {
            for (key, t) in map.iter_mut() {
                if t.record.is_routed() && runstate::same_endpoint(&t.record.base_url, &url) {
                    t.record.exit_code = Some(code);
                    done.push(key.clone());
                }
            }
        }
        let mut finished = self.finished.lock().unwrap();
        let changed = !done.is_empty();
        for key in done {
            if let Some(t) = map.remove(&key) {
                finished.push(t.record);
            }
        }
        runstate::prune_finished(&mut finished, 1);
        drop(finished);
        if changed {
            self.persist(&map);
        }
    }

    /// Save the live runs (`runs_file`), replacing the file in one step.
    fn persist(&self, map: &BTreeMap<String, Tracked>) {
        let Some(path) = &self.runs_file else { return };
        let runs: Vec<anvil_core::engines::leftovers::SavedRun> = map
            .values()
            .filter(|t| t.record.is_live())
            .map(|t| anvil_core::engines::leftovers::SavedRun {
                record: t.record.clone(),
                process_started: t.process_started,
                detached: t.output.is_some(),
                output_read: t.output.as_ref().map(|o| o.load(Ordering::Relaxed)),
            })
            .collect();
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, anvil_core::engines::leftovers::to_json(&runs)).is_ok() {
            let _ = std::fs::rename(&tmp, path);
        }
    }

    /// At startup: take back the engines the last session left running (it was told to keep them,
    /// or it crashed or was killed before it could stop them), so they are listed, Stop reaches them, and the router
    /// is used again instead of a second one being started beside it. Returns their keys.
    pub fn adopt_leftovers(&self, app: &AppHandle) -> Vec<String> {
        let Some(path) = &self.runs_file else { return vec![] };
        let saved = anvil_core::engines::leftovers::parse(&std::fs::read_to_string(path).unwrap_or_default());
        let kept = anvil_core::engines::leftovers::still_running(saved, anvil_core::engines::leftovers::process_started);
        let mut map = self.tracked.lock().unwrap();
        let mut keys = Vec::new();
        for s in kept {
            let key = s.record.key.clone();
            let line = format!("[anvil] left running by the last Anvil session (pid {}); taken back, so Stop ends it", s.record.pid.map(|p| p.to_string()).unwrap_or_else(|| "none: a model in the router".into()));
            if let Some(f) = self.log_dir.as_ref().and_then(|d| std::fs::OpenOptions::new().create(true).append(true).open(d.join(format!("{}.log", safe_name(&key)))).ok()) {
                let mut f = f;
                let _ = writeln!(f, "{line}");
                self.files.lock().unwrap().insert(key.clone(), f);
            }
            let output = match (s.detached, s.record.pid) {
                (true, Some(pid)) => {
                    // The console so far, then what the engine wrote since.
                    let earlier = self.logs(&key);
                    self.logs.lock().unwrap().insert(key.clone(), earlier.into());
                    self.follow(app, &key, pid, s.output_read)
                }
                _ => None,
            };
            let started = StartedEngine { launch_id: None, profile: key.clone(), engine: s.record.engine, base_url: s.record.base_url.clone(), pid: s.record.pid, command: s.record.command.clone(), not_applied: vec![], reused: false, note: None, differs: vec![] };
            log::info!("taking back {key} from the last session");
            map.insert(key.clone(), Tracked { child: None, started, record: s.record, process_started: s.process_started, output });
            keys.push(key);
        }
        self.persist(&map);
        keys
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
            // A long-lived server (the router) logs every request: keep the file bounded.
            if f.metadata().map(|m| m.len() > MAX_LOG_FILE_BYTES).unwrap_or(false) {
                use std::io::Seek;
                if f.set_len(0).is_ok() && f.seek(std::io::SeekFrom::Start(0)).is_ok() {
                    let _ = writeln!(f, "[log passed {} MB; earlier lines were dropped]", MAX_LOG_FILE_BYTES >> 20);
                }
            }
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
            // The router's key stays out of the record (it is saved to run/engines.json).
            profile: Some({
                let mut p = profile.clone();
                if key == anvil_core::engines::router::ROUTER_KEY {
                    p.env.remove("LLAMA_ARG_API_KEY");
                }
                p
            }),
            loaded: vec![],
            server_started: false,
        }
    }

    fn output_path(&self, key: &str) -> Option<PathBuf> {
        Some(self.log_dir.as_ref()?.join(format!("{}.out", safe_name(key))))
    }

    /// A fresh output file for a detached engine, for its stdout and stderr. The old one is
    /// renamed, because its reader may still be at it. `None` when it cannot be made: the engine
    /// then writes to Anvil and stops with it.
    fn open_output(&self, key: &str) -> Option<(std::fs::File, std::fs::File)> {
        let path = self.output_path(key)?;
        let _ = std::fs::create_dir_all(path.parent()?);
        let _ = std::fs::rename(&path, path.with_extension("prev.out"));
        let made = std::fs::OpenOptions::new().create(true).append(true).open(&path).and_then(|f| Ok((f.try_clone()?, f)));
        made.map_err(|e| log::warn!("{key} will stop with Anvil: its output file could not be made: {e}")).ok()
    }

    /// Follow the output file of the detached engine `key` in its console until process `pid`
    /// ends. Returns how far it is read, kept up to date.
    fn follow(&self, app: &AppHandle, key: &str, pid: u32, from: Option<u64>) -> Option<Arc<AtomicU64>> {
        let mut out = anvil_core::engines::output::Follow::open(&self.output_path(key)?, from, MAX_LOG_FILE_BYTES).ok()?;
        let read = Arc::new(AtomicU64::new(out.position()));
        let (logs, files, app, key, at) = (self.logs.clone(), self.files.clone(), app.clone(), key.to_string(), read.clone());
        std::thread::spawn(move || {
            let mut quiet = 0u32;
            loop {
                let lines = out.lines();
                quiet = if lines.is_empty() { quiet + 1 } else { 0 };
                for l in lines {
                    Self::push_log(&logs, &files, &app, &key, l);
                }
                at.store(out.position(), Ordering::Relaxed);
                // Looking for the process costs more than looking at the file.
                if quiet % 10 == 9 && !pid_alive(pid) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            for l in out.rest() {
                Self::push_log(&logs, &files, &app, &key, l);
            }
            Self::push_log(&logs, &files, &app, &key, "[process ended]".into());
        });
        Some(read)
    }

    /// Settings: whether engines started from now on keep running when Anvil closes.
    pub fn set_keep(&self, keep: bool) {
        self.keep.store(keep, Ordering::Relaxed);
    }

    /// Spawn a long-running engine process and stream its output.
    fn spawn(&self, app: &AppHandle, profile: &Profile, key: &str, exe: &str, args: Vec<String>, base_url: String) -> Result<StartedEngine> {
        self.reap();
        if self.tracked.lock().unwrap().get(key).is_some_and(Tracked::has_process) {
            return Err(Error::Invalid(format!("{key} is already running; stop it first")));
        }
        let mut cmd = Command::new(exe);
        cmd.args(&args).envs(&profile.env).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let file = if self.keep.load(Ordering::Relaxed) { self.open_output(key) } else { None };
        let detached = file.is_some();
        if let Some((out, err)) = file {
            cmd.stdout(out).stderr(err);
        }
        no_window(&mut cmd);
        // Its own process group, so Stop can signal everything the engine starts.
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        let mut child = cmd.spawn().map_err(|e| {
            log::error!("could not start {key}: {exe}: {e}");
            Error::Other(format!("could not start {exe}: {e}"))
        })?;
        log::info!("started {key} (pid {}) on {base_url}: {exe} {}", child.id(), mask_secrets(&args).join(" "));
        anvil_core::engines::detect::forget_identities();
        #[cfg(windows)]
        if let Some(job) = self.job.as_ref().filter(|_| !detached) {
            job.add(&child);
        }
        self.open_log(key);
        let header = format!("$ {} {}", exe, mask_secrets(&args).join(" "));
        Self::push_log(&self.logs, &self.files, app, key, header);
        // The profile's environment, names only (values can be keys).
        if !profile.env.is_empty() {
            let names: Vec<String> = profile.env.keys().map(|k| format!("{k}=***")).collect();
            Self::push_log(&self.logs, &self.files, app, key, format!("env: {}", names.join(" ")));
        }
        for stream in [child.stdout.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>), child.stderr.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>)]
            .into_iter()
            .flatten()
        {
            let logs = self.logs.clone();
            let files = self.files.clone();
            let app = app.clone();
            let key = key.to_string();
            std::thread::spawn(move || {
                // Lossy: one line of raw token bytes must not end the reader (and block the engine
                // on a full pipe).
                anvil_core::engines::for_each_line_lossy(BufReader::new(stream), |line| Self::push_log(&logs, &files, &app, &key, line));
                Self::push_log(&logs, &files, &app, &key, "[process ended]".into());
            });
        }
        let output = if detached { self.follow(app, key, child.id(), Some(0)) } else { None };
        let command: Vec<String> = std::iter::once(exe.to_string()).chain(mask_secrets(&args)).collect();
        let launch_id = (key != anvil_core::engines::router::ROUTER_KEY && profile.engine != EngineKind::LmStudio)
            .then(|| uuid::Uuid::new_v4().to_string());
        let started = StartedEngine { launch_id, profile: key.to_string(), engine: profile.engine, base_url: base_url.clone(), pid: Some(child.id()), command: command.clone(), not_applied: vec![], reused: false, note: None, differs: vec![] };
        let record = Self::record(key, profile.engine, &base_url, Some(child.id()), command, profile);
        let process_started = anvil_core::engines::leftovers::process_started(child.id());
        let mut map = self.tracked.lock().unwrap();
        map.insert(key.to_string(), Tracked { child: Some(child), started: started.clone(), record, process_started, output });
        self.persist(&map);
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
                // A vision model starts with the projector beside it when the profile leaves it
                // Auto; the record keeps the profile as written, so a second start is the same run.
                let spawned = profile.with_auto_mmproj(model_path);
                // llama.cpp: flags spelled the way this build's --help lists them (read once per build).
                let help = (kind == EngineKind::LlamaCpp).then(|| crate::llama_help::read(std::path::Path::new(exe))).flatten();
                let names = anvil_core::engines::flags::LlamaNames::from_help(help.as_ref());
                let argv = anvil_core::engines::model_ops::spawn_argv_with(&spawned, model_path, names)?;
                if kind == EngineKind::MlxLm {
                    // mlx_lm 0.32.2 answers /v1/models with an empty body when the Hugging Face
                    // cache folder does not exist yet (see engines::mlx).
                    anvil_core::engines::mlx::ensure_hf_cache(&profile.env);
                }
                let started = self.spawn(app, profile, &key, exe, argv, base_url)?;
                if spawned.mmproj != profile.mmproj {
                    let file = spawned.mmproj.as_deref().map(anvil_core::engines::effective::file_name).unwrap_or_default();
                    Self::push_log(&self.logs, &self.files, app, &key, format!("[anvil] vision on: {file} was found beside the model"));
                }
                if kind == EngineKind::LlamaCpp {
                    // What the preview warned about (raw flags this build refuses, for example).
                    for w in spawned.command_preview_with(exe, model_path, help.as_ref()).warnings {
                        Self::push_log(&self.logs, &self.files, app, &key, format!("[anvil] warning: {w}"));
                    }
                }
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
    /// then the model load when there is a model: `POST /api/v1/models/load` (LM Studio 0.4 and
    /// later; `lms load` when the server has no such endpoint or refuses Anvil's token), or `lms
    /// load` when the profile asks for something only it sets (`load`). Anvil records the
    /// instances it loaded and whether it started the server, so Stop undoes exactly that; a
    /// quick load into a server another quick load already used adds to that record. A failed
    /// load stops a server Anvil started for it again.
    pub fn lms_start(&self, app: &AppHandle, profile: &Profile, exe: &str, port: u16, start_server: bool, load: LmsLoad) -> Result<StartedEngine> {
        let key = profile.name.clone();
        let earlier = self.live_record(&key).filter(|r| r.pid.is_none());
        if earlier.is_none() {
            self.open_log(&key);
        }
        if start_server {
            self.run_once(app, &key, exe, &["server".into(), "start".into(), "--port".into(), port.to_string()], &profile.env)?;
        }
        let base_url = format!("http://127.0.0.1:{port}");
        let mut command = vec![exe.to_string()];
        if start_server {
            command.extend(["server".into(), "start".into(), "--port".into(), port.to_string()]);
        }
        let mut loaded = earlier.as_ref().map(|r| r.loaded.clone()).unwrap_or_default();
        let mut not_applied = anvil_core::engines::launch::server_not_applied(profile);
        let mut note = None;
        if !profile.model.trim().is_empty() {
            let failed = |e: Error| -> Error {
                if start_server {
                    let _ = self.run_once(app, &key, exe, &["server".into(), "stop".into()], &profile.env);
                    Self::push_log(&self.logs, &self.files, app, &key, "[anvil] the load failed, so the server Anvil started for it was stopped again".into());
                }
                e
            };
            let cli = |args: &[String]| -> Result<String> {
                self.run_once(app, &key, exe, args, &profile.env)?;
                Ok(load.identifier.clone().unwrap_or_else(|| profile.model.trim().to_string()))
            };
            let (id, shown) = match &load.via {
                LmStudioLoadVia::Rest { body, fallback } => {
                    Self::push_log(&self.logs, &self.files, app, &key, format!("$ POST {base_url}/api/v1/models/load {body}"));
                    match rest_load(&base_url, load.api_key.as_deref(), body, profile) {
                        LmStudioAnswer::Loaded(l) => {
                            let applied: Vec<String> = l.rows.iter().filter_map(|r| r.actual.as_ref().map(|a| format!("{} {a}", r.setting.to_lowercase()))).collect();
                            let took = l.load_time_seconds.map(|t| format!(" in {t:.1} s")).unwrap_or_default();
                            Self::push_log(&self.logs, &self.files, app, &key, format!("[anvil] LM Studio loaded {}{took}: {}", l.instance_id, if applied.is_empty() { "no settings echoed".into() } else { applied.join(", ") }));
                            let other: Vec<String> = l.rows.iter().filter(|r| r.status == effective::AppliedStatus::Differs).filter_map(|r| r.note.clone()).collect();
                            for o in &other {
                                Self::push_log(&self.logs, &self.files, app, &key, format!("[anvil] {o}"));
                            }
                            if !other.is_empty() {
                                note = Some(format!("LM Studio applied other settings than asked: {}.", other.join("; ")));
                            }
                            not_applied = effective::lmstudio_not_applied(profile, true);
                            (l.instance_id, vec!["POST".to_string(), format!("{base_url}/api/v1/models/load"), body.to_string()])
                        }
                        LmStudioAnswer::UseCli(reason) => {
                            Self::push_log(&self.logs, &self.files, app, &key, format!("[anvil] {reason}, so Anvil runs lms load"));
                            let id = cli(fallback).map_err(failed)?;
                            not_applied = effective::lmstudio_not_applied(profile, false);
                            (id, std::iter::once(exe.to_string()).chain(mask_secrets(fallback)).collect())
                        }
                        LmStudioAnswer::Failed(e) => return Err(failed(Error::Other(e))),
                    }
                }
                LmStudioLoadVia::Cli { args, reason } => {
                    Self::push_log(&self.logs, &self.files, app, &key, format!("[anvil] {reason}"));
                    let id = cli(args).map_err(failed)?;
                    (id, std::iter::once(exe.to_string()).chain(mask_secrets(args)).collect())
                }
            };
            // The load is what the console header and the run list show.
            command = shown;
            if !loaded.contains(&id) {
                loaded.push(id);
            }
        }
        let started = StartedEngine { launch_id: None, profile: key.clone(), engine: profile.engine, base_url: base_url.clone(), pid: None, command: command.clone(), not_applied, reused: false, note, differs: vec![] };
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
        let mut map = self.tracked.lock().unwrap();
        map.insert(key, Tracked { child: None, started: started.clone(), record, process_started: None, output: None });
        self.persist(&map);
        Ok(started)
    }

    /// Spawn the llama.cpp router (`router_run`): `llama-server` with `args` and no model, under
    /// the run key `router::ROUTER_KEY`. The caller holds `start_lock` and checked the port.
    /// `api_key`: the key it requires, passed as `LLAMA_ARG_API_KEY` (never on the command line).
    pub fn start_router(&self, app: &AppHandle, exe: &str, args: Vec<String>, port: u16, api_key: Option<String>) -> Result<StartedEngine> {
        let key = anvil_core::engines::router::ROUTER_KEY;
        let mut profile = Profile { name: key.into(), engine: EngineKind::LlamaCpp, port: Some(port), ..Profile::default() };
        if let Some(k) = api_key {
            profile.env.insert("LLAMA_ARG_API_KEY".into(), k);
        }
        self.spawn(app, &profile, key, exe, args, format!("http://127.0.0.1:{port}"))
    }

    /// Record a profile loaded into the llama.cpp router at `base_url` as model `id`: a run with
    /// no process of its own (Stop unloads it). Its console lines go to its own log; the model's
    /// load output is in the router's console.
    pub fn routed(&self, app: &AppHandle, key: &str, profile: &Profile, base_url: &str, id: &str, note: Option<String>) -> StartedEngine {
        self.reap();
        self.open_log(key);
        let command = vec!["POST".to_string(), format!("{base_url}/models/load"), format!("{{\"model\":\"{id}\"}}")];
        Self::push_log(&self.logs, &self.files, app, key, format!("$ {}", command.join(" ")));
        if let Some(n) = &note {
            Self::push_log(&self.logs, &self.files, app, key, format!("[anvil] {n}"));
        }
        Self::push_log(&self.logs, &self.files, app, key, "[anvil] the model's own output is in the llama.cpp router's console".into());
        let started = StartedEngine { launch_id: None, profile: key.to_string(), engine: EngineKind::LlamaCpp, base_url: base_url.to_string(), pid: None, command: command.clone(), not_applied: vec![], reused: false, note, differs: vec![] };
        let mut record = Self::record(key, EngineKind::LlamaCpp, base_url, None, command, profile);
        record.loaded = vec![id.to_string()];
        let mut tracked = self.tracked.lock().unwrap();
        // Never drop the handle of a live process (router_run::try_start refuses that case first).
        if tracked.get(key).is_some_and(Tracked::has_process) {
            log::warn!("router load of {key} left the record of its own live server in place");
            return started;
        }
        tracked.insert(key.to_string(), Tracked { child: None, started: started.clone(), record, process_started: None, output: None });
        self.persist(&tracked);
        started
    }

    /// Stop a run Anvil started and move it to the finished list. Returns its record (with
    /// `alive` false), or `None` when Anvil holds no run under `key`. A process gets TERM, then
    /// KILL after `STOP_GRACE` (Windows: its tree is ended at once). LM Studio's server is not
    /// Anvil's process: the caller unloads the model and stops the server as the record says.
    pub fn stop(&self, key: &str) -> Result<Option<ManagedRecord>> {
        self.stop_matching(key, None)
    }

    /// A Dashboard confirmation is bound to exactly one live Child. Compare and
    /// remove under one lock so a restarted profile cannot inherit the confirmation.
    pub(crate) fn stop_matching(&self, key: &str, launch_id: Option<&str>) -> Result<Option<ManagedRecord>> {
        let entry = {
            let mut map = self.tracked.lock().unwrap();
            if let Some(expected) = launch_id {
                let changed = || Error::Invalid("The confirmed server changed or is no longer running. Nothing was stopped.".into());
                let target = map.get(key).ok_or_else(changed)?;
                if map.values().any(|other| other.record.key != key && runstate::same_endpoint(&target.record.base_url, &other.record.base_url)) {
                    return Err(changed());
                }
                let target = map.get_mut(key).ok_or_else(changed)?;
                let child = target.child.as_mut().ok_or_else(changed)?;
                if !matches_launch(&target.started, &target.record, expected, child.id()) || !matches!(child.try_wait(), Ok(None)) {
                    return Err(changed());
                }
            }
            let t = map.remove(key);
            if t.is_some() {
                self.persist(&map);
            }
            t
        };
        let Some(mut t) = entry else { return Ok(None) };
        if let Some(child) = t.child.as_mut() {
            let pid = child.id();
            t.record.exit_code = stop_child(child, STOP_GRACE);
            log::info!("stopped {key} (pid {pid}), exit code {:?}", t.record.exit_code);
            anvil_core::engines::detect::forget_identities();
            if t.record.engine == EngineKind::KoboldCpp {
                remove_unpacked_copy(pid);
            }
        } else if t.adopted() {
            stop_pid(t.record.pid.unwrap_or(0), STOP_GRACE);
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

    /// Anvil closes: stop the engines it started, except those that are to keep running
    /// (`set_keep`). `benchmarking`: a benchmark is cut off, so its server has no more use, and
    /// everything stops.
    pub fn close(&self, benchmarking: bool) {
        self.reap();
        let keep = self.keep.load(Ordering::Relaxed) && !benchmarking;
        let stays = |t: &Tracked, routers: &[String]| anvil_core::engines::leftovers::stays_on_close(&t.record, t.output.is_some(), t.adopted(), routers);
        let taken = {
            let mut map = self.tracked.lock().unwrap();
            let routers: Vec<String> = map.values().filter(|t| t.record.key == anvil_core::engines::router::ROUTER_KEY && stays(t, &[])).map(|t| t.record.base_url.clone()).collect();
            let (kept, taken): (BTreeMap<_, _>, BTreeMap<_, _>) = std::mem::take(&mut *map).into_iter().partition(|(_, t)| keep && stays(t, &routers));
            if !kept.is_empty() {
                log::info!("left running: {}", kept.keys().cloned().collect::<Vec<_>>().join(", "));
            }
            // Still held: closing again (an update, then the exit) must not lose them.
            *map = kept;
            self.persist(&map);
            taken
        };
        self.stop_these(taken);
    }

    /// TERM to all, a short grace, then KILL.
    fn stop_these(&self, taken: BTreeMap<String, Tracked>) {
        // Processes taken back from the last session: by pid.
        let adopted: Vec<u32> = taken.values().filter(|t| t.adopted()).filter_map(|t| t.record.pid).collect();
        let mut children: Vec<(u32, EngineKind, Child)> = taken.into_values().filter_map(|t| t.child.map(|c| (c.id(), t.record.engine, c))).collect();
        for pid in adopted {
            stop_pid(pid, Duration::from_secs(3));
        }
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
            launch_id: None,
            profile: owner.unwrap_or_default().to_string(),
            engine,
            base_url: base_url.to_string(),
            pid: rec.as_ref().and_then(|r| r.pid),
            command: rec.map(|r| r.command).unwrap_or_default(),
            not_applied: vec![],
            reused: true,
            note: Some(note),
            differs: vec![],
        }
    }
}

/// Whether a process with this pid still exists (for processes that are not Anvil's children).
fn pid_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        unix_signal::alive(pid)
    }
    #[cfg(not(unix))]
    {
        anvil_core::engines::leftovers::process_started(pid).is_some()
    }
}

/// Stop a process that is not Anvil's child (taken back from the last session) and what it
/// started: TERM to its group, up to `grace`, then KILL (Windows: `taskkill /T /F`).
fn stop_pid(pid: u32, grace: Duration) {
    #[cfg(unix)]
    {
        if unix_signal::group(pid, unix_signal::SIGTERM) {
            let until = Instant::now() + grace;
            while Instant::now() < until && pid_alive(pid) {
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        if pid_alive(pid) {
            unix_signal::group(pid, unix_signal::SIGKILL);
        }
    }
    #[cfg(windows)]
    {
        let _ = grace;
        let mut tk = Command::new("taskkill");
        tk.args(["/T", "/F", "/PID", &pid.to_string()]).stdout(Stdio::null()).stderr(Stdio::null());
        no_window(&mut tk);
        let _ = tk.status();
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

    /// Whether process `pid` exists (signal 0 checks without sending anything).
    pub fn alive(pid: u32) -> bool {
        match i32::try_from(pid) {
            // SAFETY: kill(2) with signal 0 only checks that the process exists.
            Ok(p) if p > 1 => unsafe { kill(p, 0) == 0 },
            _ => false,
        }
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

#[cfg(test)]
mod confirmation_tests {
    use super::*;

    fn sample() -> (StartedEngine, ManagedRecord) {
        let started = StartedEngine {
            profile: "ordinary".into(),
            engine: EngineKind::LlamaCpp,
            base_url: "http://127.0.0.1:8080".into(),
            launch_id: Some("session-a".into()),
            pid: Some(7),
            command: vec![],
            not_applied: vec![],
            reused: false,
            note: None,
            differs: vec![],
        };
        let record = ManagedRecord {
            key: started.profile.clone(),
            engine: started.engine,
            base_url: started.base_url.clone(),
            pid: started.pid,
            alive: true,
            started_at: "2026-12-12".into(),
            exit_code: None,
            stopped_by_user: false,
            command: vec![],
            profile: None,
            loaded: vec![],
            server_started: false,
        };
        (started, record)
    }

    #[test]
    fn dashboard_confirmation_cannot_transfer_to_a_new_launch_or_shared_router() {
        let (mut started, mut record) = sample();
        assert!(matches_launch(&started, &record, "session-a", 7));
        assert!(!matches_launch(&started, &record, "session-b", 7));
        assert!(!matches_launch(&started, &record, "session-a", 8));
        started.launch_id = None;
        assert!(!matches_launch(&started, &record, "session-a", 7));
        started.launch_id = Some("session-a".into());
        started.profile = anvil_core::engines::router::ROUTER_KEY.into();
        record.key = started.profile.clone();
        assert!(!matches_launch(&started, &record, "session-a", 7));
    }

    #[test]
    fn confirmation_requires_a_live_child_and_preserves_unmatched_records() {
        // Registry fixture only. Never create a child or signal a process.
        let (mut started, mut record) = sample();
        started.pid = None;
        record.pid = None;
        let running = RunningEngines::default();
        let key = record.key.clone();
        running.tracked.lock().unwrap().insert(key.clone(), Tracked { started, record, child: None, process_started: None, output: None });
        assert!(running.stop_matching(&key, Some("session-a")).is_err());
        assert!(running.stop_matching("missing", Some("session-a")).is_err());
        assert!(running.tracked.lock().unwrap().contains_key(&key));
        assert!(running.finished.lock().unwrap().is_empty());
    }

    #[test]
    fn closing_keeps_a_detached_router_and_its_models_and_nothing_else() {
        // Registry fixture only: the kept pid is this test's own, and what stops has no process.
        use anvil_core::engines::router::ROUTER_KEY;
        let running = RunningEngines::default();
        let add = |key: &str, pid: Option<u32>, url: &str| {
            let (mut started, mut record) = sample();
            started.profile = key.into();
            record.key = key.into();
            record.pid = pid;
            record.alive = pid.is_some();
            record.base_url = url.into();
            record.loaded = if pid.is_none() { vec![key.into()] } else { vec![] };
            let output = pid.map(|_| Arc::new(AtomicU64::new(0)));
            running.tracked.lock().unwrap().insert(key.into(), Tracked { started, record, child: None, process_started: None, output });
        };
        let keys = || running.tracked.lock().unwrap().keys().cloned().collect::<Vec<_>>();
        add(ROUTER_KEY, Some(std::process::id()), "http://127.0.0.1:9931");
        add("model", None, "http://127.0.0.1:9931/");
        add("elsewhere", None, "http://127.0.0.1:9940");
        running.set_keep(true);
        running.close(false);
        assert_eq!(keys(), [ROUTER_KEY, "model"]);
        running.close(false);
        assert_eq!(keys(), [ROUTER_KEY, "model"], "closing twice (an update, then the exit) loses nothing");

        running.tracked.lock().unwrap().remove(ROUTER_KEY);
        add("other", None, "http://127.0.0.1:9941");
        running.set_keep(false);
        running.close(false);
        assert!(keys().is_empty());
    }
}
