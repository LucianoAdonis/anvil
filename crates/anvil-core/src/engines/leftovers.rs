//! Engines a crashed or force-quit Anvil left running. Anvil stops what it started when it
//! exits, but on macOS and Linux nothing stops them when Anvil is killed, panics or is ended at
//! logout: every engine leads a process group of its own, so no signal to Anvil reaches it, and
//! the router keeps 9931 with its models in memory. The next session then saw it as somebody
//! else's server and started a second router on 9932. (Windows ends them with Anvil's job
//! object.)
//!
//! So Anvil keeps the runs it holds in `<Anvil home>/run/engines.json`: each process with its
//! pid and the time the process started, as the process table reports it. At the next start a
//! saved process that still runs with the same pid and start time is Anvil's own leftover: it is
//! taken back as a run (Stop reaches it by its pid). A pid that is gone, or that now belongs to
//! another process (another start time), is dropped. Nothing here touches a process: the app
//! does that.

use serde::{Deserialize, Serialize};

use super::runstate::ManagedRecord;

/// The file, under Anvil's home folder.
pub const RUNS_FILE: &str = "run/engines.json";

/// Seconds two readings of a process's start time may differ by and still be one process.
const START_SLACK_SECS: u64 = 2;

/// One run as saved: the record, and for a process the start time the process table gave it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SavedRun {
    pub record: ManagedRecord,
    /// Seconds since the Unix epoch the process started at (`None` for runs with no process).
    #[serde(default)]
    pub process_started: Option<u64>,
    /// It writes its output to a file (`engines::output`) and may outlive Anvil.
    #[serde(default)]
    pub detached: bool,
    /// How far Anvil had read that file when it closed (`None` after a crash).
    #[serde(default)]
    pub output_read: Option<u64>,
}

#[derive(Serialize, Deserialize, Default)]
struct RunsFile {
    runs: Vec<SavedRun>,
}

/// The file's text for `runs` (live runs only are worth saving).
pub fn to_json(runs: &[SavedRun]) -> String {
    serde_json::to_string_pretty(&RunsFile { runs: runs.to_vec() }).unwrap_or_else(|_| "{\"runs\":[]}".into())
}

/// The runs in the file's text; nothing when it is missing or broken.
pub fn parse(text: &str) -> Vec<SavedRun> {
    serde_json::from_str::<RunsFile>(text).map(|f| f.runs).unwrap_or_default()
}

/// The saved runs to take back, given `started(pid)`: the start time of the process that has
/// that pid now, `None` when no process has it. A process run is kept when its pid runs with the
/// same start time; a run with no process (a model in the llama.cpp router) is kept when the
/// router it was loaded into is kept.
pub fn still_running(saved: Vec<SavedRun>, started: impl Fn(u32) -> Option<u64>) -> Vec<SavedRun> {
    let procs: Vec<SavedRun> = saved
        .iter()
        .filter(|s| s.record.pid.is_some())
        .filter(|s| match (s.record.pid.and_then(&started), s.process_started) {
            (Some(now), Some(then)) => now.abs_diff(then) <= START_SLACK_SECS,
            _ => false,
        })
        .cloned()
        .collect();
    let routers: Vec<String> = procs.iter().filter(|s| s.record.key == super::router::ROUTER_KEY).map(|s| s.record.base_url.clone()).collect();
    let routed = saved.into_iter().filter(|s| s.record.is_routed() && s.record.is_live() && routers.iter().any(|u| super::runstate::same_endpoint(u, &s.record.base_url)));
    procs.into_iter().chain(routed).collect()
}

/// Whether a run stays when Anvil closes and engines are to keep running (Settings): a process
/// that writes to a file or was taken back from an earlier session, or a model in a router that
/// stays (`routers`: the addresses of those). Any other process still writes to Anvil.
pub fn stays_on_close(run: &ManagedRecord, detached: bool, adopted: bool, routers: &[String]) -> bool {
    if run.pid.is_some() {
        return run.alive && (detached || adopted);
    }
    run.is_routed() && routers.iter().any(|u| super::runstate::same_endpoint(u, &run.base_url))
}

/// The start time of process `pid` (seconds since the epoch), from the process table.
pub fn process_started(pid: u32) -> Option<u64> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
    let mut sys = System::new();
    let p = Pid::from_u32(pid);
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[p]), true, ProcessRefreshKind::nothing());
    sys.process(p).map(|proc| proc.start_time()).filter(|t| *t > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::EngineKind;

    fn run(key: &str, pid: Option<u32>, started: Option<u64>, url: &str) -> SavedRun {
        SavedRun {
            record: ManagedRecord {
                key: key.into(),
                engine: EngineKind::LlamaCpp,
                base_url: url.into(),
                pid,
                command: vec!["llama-server".into()],
                started_at: "2026-12-15T10:00:00Z".into(),
                alive: pid.is_some(),
                exit_code: None,
                stopped_by_user: false,
                profile: None,
                loaded: if pid.is_none() { vec!["qwen".into()] } else { vec![] },
                server_started: false,
            },
            process_started: started,
            detached: false,
            output_read: None,
        }
    }

    #[test]
    fn round_trip_and_broken_files() {
        let runs = vec![run("a", Some(10), Some(100), "http://127.0.0.1:9932")];
        assert_eq!(parse(&to_json(&runs)), runs);
        assert!(parse("").is_empty() && parse("{nope").is_empty());
    }

    #[test]
    fn a_file_from_an_older_anvil_still_reads() {
        let mut v: serde_json::Value = serde_json::from_str(&to_json(&[run("a", Some(10), Some(100), "http://127.0.0.1:9932")])).unwrap();
        for k in ["detached", "output_read"] {
            v["runs"][0].as_object_mut().unwrap().remove(k);
        }
        assert!(!parse(&v.to_string())[0].detached);
    }

    #[test]
    fn only_engines_that_can_live_without_anvil_stay() {
        let url = "http://127.0.0.1:9931";
        let router = run(crate::engines::router::ROUTER_KEY, Some(10), None, url).record;
        let model = run("qwen", None, None, "http://127.0.0.1:9931/").record;
        assert!(stays_on_close(&router, true, false, &[]) && stays_on_close(&router, false, true, &[]));
        assert!(!stays_on_close(&router, false, false, &[]), "its output goes to Anvil");
        assert!(stays_on_close(&model, false, false, &[url.into()]));
        assert!(!stays_on_close(&model, false, false, &[]), "its router stops");
        let ended = ManagedRecord { alive: false, ..router };
        assert!(!stays_on_close(&ended, true, false, &[]));
    }

    #[test]
    fn only_the_same_process_is_taken_back() {
        let saved = vec![
            run(crate::engines::router::ROUTER_KEY, Some(10), Some(1000), "http://127.0.0.1:9931"),
            run("qwen", None, None, "http://127.0.0.1:9931/"),
            run("own", Some(11), Some(1000), "http://127.0.0.1:9932"),
            run("reused-pid", Some(12), Some(1000), "http://127.0.0.1:9933"),
            run("no-time", Some(13), None, "http://127.0.0.1:9934"),
        ];
        let now = |pid: u32| match pid {
            10 => Some(1001),
            12 => Some(5000),
            13 => Some(1000),
            _ => None,
        };
        let kept: Vec<String> = still_running(saved.clone(), now).into_iter().map(|s| s.record.key).collect();
        assert_eq!(kept, vec![crate::engines::router::ROUTER_KEY.to_string(), "qwen".into()], "pid 11 is gone, 12 is another process, 13 cannot be checked");
        // Without its router a routed model is not taken back.
        let kept = still_running(saved, |_| None);
        assert!(kept.is_empty());
    }
}
