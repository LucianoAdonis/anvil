//! Runs tuner trials on a real llama-server: start it with the candidate's flags on a free
//! local port, wait until `/health` answers, run the probe suite, read the process's memory,
//! stop it. One server at a time; a server left running is killed when the trial ends.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::driver::{BoxFuture, TrialRun, TrialRunner};
use super::{Measures, TrialStatus, probe_suite};
use crate::bench::runner::{self, RunConfig, RunOptions};
use crate::engines::EngineKind;
use crate::engines::flags::LlamaNames;
use crate::optimize::Goal;
use crate::profiles::Profile;

/// Longest a model may take to load before the trial counts as failed.
pub const READY_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// Log lines kept per trial, for the failure message.
const LOG_LINES: usize = 60;

/// Words llama.cpp and its GPU backends print when memory runs out.
const OOM_MARKS: &[&str] = &[
    "out of memory",
    "failed to allocate",
    "unable to allocate",
    "cudamalloc failed",
    "erroroutofdevicememory",
    "not enough memory",
    "insufficient memory",
    "failed to fit",
];

/// Whether a dead server's last log lines say it ran out of memory.
pub fn ran_out_of_memory(log: &[String]) -> bool {
    log.iter().any(|l| {
        let l = l.to_ascii_lowercase();
        OOM_MARKS.iter().any(|m| l.contains(m))
    })
}

/// The last few log lines that say what went wrong, for the trial table.
pub fn failure_summary(log: &[String]) -> String {
    let picked: Vec<&String> = log.iter().rev().filter(|l| {
        let l = l.to_ascii_lowercase();
        l.contains("error") || l.contains("fail") || OOM_MARKS.iter().any(|m| l.contains(m))
    }).take(3).collect();
    let lines: Vec<&String> = if picked.is_empty() { log.iter().rev().take(2).collect() } else { picked };
    lines.into_iter().rev().map(|l| l.trim()).collect::<Vec<_>>().join(" | ")
}

/// A local TCP port nothing listens on right now.
pub fn free_port() -> Option<u16> {
    std::net::TcpListener::bind("127.0.0.1:0").ok().and_then(|l| l.local_addr().ok()).map(|a| a.port())
}

/// Run `exe --help` (up to 20 seconds) and parse the flags it lists; `None` when it cannot run.
pub fn read_help(exe: &std::path::Path) -> Option<crate::engines::flags::HelpFlags> {
    let mut cmd = Command::new(exe);
    cmd.arg("--help").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd.spawn().ok()?;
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
    let until = Instant::now() + Duration::from_secs(20);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let text: String = readers.into_iter().filter_map(|r| r.join().ok()).collect::<Vec<_>>().join("\n");
    let h = crate::engines::flags::HelpFlags::parse(&text);
    (!h.is_empty()).then_some(h)
}

/// The build as `llama-server --version` names it (`b13525`), for a server that is not one of
/// Anvil's listed builds.
pub fn read_version(exe: &std::path::Path) -> Option<String> {
    let mut cmd = Command::new(exe);
    cmd.arg("--version").stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().ok()?;
    parse_version(&format!("{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)))
}

/// The build number in llama.cpp's `--version` output, as `b13525`: `version: 1.2.0-dev (build
/// 13525, commit a902b6a89)` in current builds, `version: 13525 (a902b6a89)` in older ones.
pub fn parse_version(text: &str) -> Option<String> {
    let digits = |s: &str| -> String { s.chars().take_while(|c| c.is_ascii_digit()).collect() };
    text.lines().find_map(|l| {
        let rest = l.trim().strip_prefix("version:")?.trim();
        if let Some(i) = rest.find("build ") {
            let n = digits(&rest[i + 6..]);
            return (!n.is_empty()).then(|| format!("b{n}"));
        }
        let n = digits(rest);
        let plain = rest[n.len()..].chars().next().is_none_or(|c| c != '.');
        (!n.is_empty() && plain).then(|| format!("b{n}"))
    })
}

pub struct ProcessHost {
    pub exe: PathBuf,
    pub names: LlamaNames,
    pub goal: Goal,
    pub engine_version: Option<String>,
    pub hardware: Option<crate::hardware::HardwareSummary>,
    /// Sample GPU memory during the probe (nvidia-smi).
    pub gpu_sampling: bool,
}

struct Server {
    child: Child,
    log: Arc<Mutex<VecDeque<String>>>,
}

impl Server {
    fn log(&self) -> Vec<String> {
        self.log.lock().unwrap().iter().cloned().collect()
    }
    fn stop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop();
    }
}

fn spawn(exe: &PathBuf, argv: &[String], env: &std::collections::BTreeMap<String, String>) -> std::io::Result<Server> {
    let mut cmd = Command::new(exe);
    cmd.args(argv).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for (k, v) in env {
        cmd.env(k, v);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd.spawn()?;
    let log = Arc::new(Mutex::new(VecDeque::with_capacity(LOG_LINES)));
    let streams: Vec<Box<dyn Read + Send>> = [child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>), child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>)]
        .into_iter()
        .flatten()
        .collect();
    for s in streams {
        let log = log.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(s).lines().map_while(Result::ok) {
                let mut l = log.lock().unwrap();
                if l.len() == LOG_LINES {
                    l.pop_front();
                }
                l.push_back(line);
            }
        });
    }
    Ok(Server { child, log })
}

fn dead(server: &mut Server, what: &str) -> TrialRun {
    // Let the reader threads catch the last lines.
    std::thread::sleep(Duration::from_millis(300));
    let log = server.log();
    let status = if ran_out_of_memory(&log) { TrialStatus::DoesNotFit } else { TrialStatus::Failed };
    TrialRun { status, measures: None, message: Some(format!("{what}: {}", failure_summary(&log))) }
}

fn process_memory_mb(pid: u32) -> Option<u64> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
    let mut sys = System::new().ok()?;
    let pid = Pid::from_u32(pid);
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[pid]), true, ProcessRefreshKind::nothing().with_memory());
    sys.process(pid).map(|p| p.memory() / 1_048_576).filter(|m| *m > 0)
}

impl ProcessHost {
    async fn trial(&self, profile: &Profile, cancel: Arc<AtomicBool>) -> TrialRun {
        let Some(port) = free_port() else {
            return TrialRun { status: TrialStatus::Failed, measures: None, message: Some("no free local port".into()) };
        };
        let mut p = profile.clone();
        p.port = Some(port);
        let argv = match crate::engines::model_ops::spawn_argv_with(&p, None, self.names) {
            Ok(a) => a,
            Err(e) => return TrialRun { status: TrialStatus::Failed, measures: None, message: Some(e.to_string()) },
        };
        let started = Instant::now();
        let mut server = match spawn(&self.exe, &argv, &p.env) {
            Ok(s) => s,
            Err(e) => return TrialRun { status: TrialStatus::Failed, measures: None, message: Some(format!("could not start {}: {e}", self.exe.display())) },
        };
        let base_url = format!("http://127.0.0.1:{port}");
        let client = match reqwest::Client::builder().timeout(Duration::from_secs(5)).build() {
            Ok(c) => c,
            Err(e) => return TrialRun { status: TrialStatus::Failed, measures: None, message: Some(e.to_string()) },
        };
        loop {
            if cancel.load(Ordering::Relaxed) {
                return TrialRun { status: TrialStatus::Cancelled, measures: None, message: None };
            }
            if let Ok(Some(_)) = server.child.try_wait() {
                return dead(&mut server, "the server stopped while loading");
            }
            if let Ok(r) = client.get(format!("{base_url}/health")).send().await {
                if r.status().is_success() {
                    break;
                }
            }
            if started.elapsed() > READY_TIMEOUT {
                return TrialRun { status: TrialStatus::Failed, measures: None, message: Some(format!("not ready after {} minutes", READY_TIMEOUT.as_secs() / 60)) };
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        let load_s = started.elapsed().as_secs_f64();
        let cfg = RunConfig {
            base_url,
            model: p.model.clone(),
            api_key: None,
            suite: probe_suite(self.goal, super::Settings::from_profile(&p).spec != super::Spec::Off),
            overrides: p.request_overrides(),
            thinking: format!("{:?}", p.thinking).to_lowercase(),
            engine: EngineKind::LlamaCpp,
            engine_version: self.engine_version.clone(),
            profile: Some(p.clone()),
            hardware: self.hardware.clone(),
            warmup: true,
        };
        let opts = RunOptions { gpu_sampling: self.gpu_sampling, run_type: Some("tune-probe".into()), ..Default::default() };
        let result = runner::run_with(cfg, opts, cancel.clone(), Arc::new(|_| {})).await;
        let ram_mb = process_memory_mb(server.child.id());
        let exited = matches!(server.child.try_wait(), Ok(Some(_)));
        if cancel.load(Ordering::Relaxed) {
            return TrialRun { status: TrialStatus::Cancelled, measures: None, message: None };
        }
        let run = match result {
            Err(e) if exited => dead(&mut server, &format!("the server stopped during the probe ({e})")),
            Err(e) => TrialRun { status: TrialStatus::Failed, measures: None, message: Some(e.to_string()) },
            Ok(r) => {
                let errors: Vec<String> = r.scenarios.iter().flat_map(|s| s.errors.iter().cloned()).collect();
                let mut m = Measures::from_result(&r);
                m.load_s = load_s;
                m.ram_mb = ram_mb;
                if exited || (m.decode_tps <= 0.0 && !errors.is_empty()) {
                    let mut d = dead(&mut server, "the probe failed");
                    if !exited {
                        d.status = TrialStatus::Failed;
                        d.message = Some(format!("the probe failed: {}", errors.into_iter().take(2).collect::<Vec<_>>().join("; ")));
                    }
                    d
                } else {
                    TrialRun { status: TrialStatus::Ok, measures: Some(m), message: (!errors.is_empty()).then(|| format!("{} request(s) failed", errors.len())) }
                }
            }
        };
        server.stop();
        run
    }
}

impl TrialRunner for ProcessHost {
    fn run<'a>(&'a self, profile: &'a Profile, cancel: Arc<AtomicBool>) -> BoxFuture<'a, TrialRun> {
        Box::pin(self.trial(profile, cancel))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_failures_are_told_apart() {
        let log: Vec<String> = ["load_tensors: loading model", "ggml_backend_cuda_buffer_type_alloc_buffer: allocating 4096.00 MiB on device 0: cudaMalloc failed: out of memory", "llama_model_load: error loading model"].iter().map(|s| s.to_string()).collect();
        assert!(ran_out_of_memory(&log));
        assert!(failure_summary(&log).contains("cudaMalloc failed"));
        let other: Vec<String> = vec!["error: invalid argument: --spec-type".into()];
        assert!(!ran_out_of_memory(&other));
        assert_eq!(failure_summary(&other), "error: invalid argument: --spec-type");
    }

    #[test]
    fn the_build_number_comes_from_the_version_line() {
        let out = "load_backend: loaded CUDA backend\nversion: 13525 (a902b6a89)\nbuilt with MSVC 19.44 for x64";
        assert_eq!(parse_version(out).as_deref(), Some("b13525"));
        assert_eq!(parse_version("version: 1.2.0-dev (build 13525, commit a902b6a89)\nbuilt with GNU 11.4.0").as_deref(), Some("b13525"));
        assert_eq!(parse_version("version: 1.2.0-dev"), None);
        assert_eq!(parse_version("nothing here"), None);
    }

    #[test]
    fn a_free_port_is_found() {
        assert!(free_port().is_some_and(|p| p > 0));
    }
}
