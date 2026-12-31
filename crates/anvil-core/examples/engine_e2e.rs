//! End-to-end harness for engine support: the same anvil-core calls the app makes, from a
//! terminal, one step at a time. Used to produce docs/E2E-ENGINES.md. It downloads and starts
//! real engines, so it is an example, never a test.
//!
//! ```text
//! cargo run -p anvil-core --example engine_e2e -- plan <engine>
//! cargo run -p anvil-core --example engine_e2e -- install <engine>      (release file or plan command)
//! cargo run -p anvil-core --example engine_e2e -- find <engine>
//! cargo run -p anvil-core --example engine_e2e -- version <engine>
//! cargo run -p anvil-core --example engine_e2e -- launch <engine> <model> <port> [gpu_layers] [context] [log]
//! cargo run -p anvil-core --example engine_e2e -- stop <engine> <pid>
//! cargo run -p anvil-core --example engine_e2e -- chat <base_url> <model>
//! cargo run -p anvil-core --example engine_e2e -- release <owner/repo> [web]
//! cargo run -p anvil-core --example engine_e2e -- probe <base_url>
//! cargo run -p anvil-core --example engine_e2e -- dump <base_url>
//! cargo run -p anvil-core --example engine_e2e -- get <url>
//! ```
//!
//! The 0.5.1 paths (start guard, Auto sizing, what the engine applied, LM Studio REST loads).
//! These keep their runs in `./e2e-runs.json` (`E2E_RUNS` moves it), the way the app keeps its
//! run list, so a second start sees the first:
//!
//! ```text
//! engine_e2e -- help [llama-server]          the build's --help: spellings, flags Anvil emits that it refuses
//! engine_e2e -- guard <engine> [options]     what a start would do (the app's engine_preflight)
//! engine_e2e -- start <engine> [options] [wait=S] [log=F]
//!                                            the app's start: guard, then spawn (or LM Studio load)
//! engine_e2e -- runs                         the recorded runs and whether their process is alive
//! engine_e2e -- stop-run <key>               the app's Stop for a recorded run
//! engine_e2e -- applied <key>                what the engine applied, against the run's profile
//! engine_e2e -- applied <engine> url=U [model=M]   the same for a server the harness did not start
//! ```
//!
//! Options: `model=M` (GGUF path, LM Studio key, Strata id, MLX folder), `port=N` (named port;
//! without it the guard picks), `replace`, `ctx=N`, `np=N`, `gpu=auto|max|off|N`, `fa=on|off`,
//! `kv=q8_0`, `batch=N`, `thinking=off|on|default`, `name=NAME` (a saved profile instead of a
//! quick launch), `profile=FILE.toml` (a profile file as Anvil saves it). Without `name` or
//! `profile` the start is a quick launch: Auto slots and GPU layers, thinking left to the
//! engine, and for a llama.cpp model file 32K context when the model allows more and it fits
//! (else Auto), as the app sizes it; `ctx=N` overrides that.
//!
//! `<engine>` is the id the app uses (`llamacpp`, `lmstudio`, `strata`, `mlxlm`, `ollama`, ...).
//! Set `ANVIL_HOME` to a scratch folder to keep the harness away from a real Anvil install.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use anvil_core::engines::effective::{self, LmStudioAnswer, LmStudioLoadVia, Reported};
use anvil_core::engines::flags::{flags_in, HelpFlags, LlamaNames};
use anvil_core::engines::identify::PROBE_PATHS;
use anvil_core::engines::install::{self, Os};
use anvil_core::engines::runstate::{same_endpoint, ManagedRecord};
use anvil_core::engines::start_guard::{self, Observed, PortHolder, StartDecision, StartRequest};
use anvil_core::engines::{detect, launch, model_ops, release_install, versions, EngineKind, EngineStatus};
use anvil_core::hardware;
use anvil_core::library::{fit, gguf, scan};
use anvil_core::profiles::{CpuMoe, GpuLayers, Profile, Thinking};
use anvil_core::store::Store;
use anvil_core::{Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

fn kind(s: &str) -> EngineKind {
    serde_json::from_value(Value::String(s.to_string())).unwrap_or_else(|_| panic!("unknown engine id {s}"))
}

fn gpu_layers(s: &str) -> GpuLayers {
    match s {
        "auto" => GpuLayers::Auto,
        "max" | "all" => GpuLayers::Max,
        "0" | "off" => GpuLayers::Off,
        n => GpuLayers::Count(n.parse().expect("gpu: auto, max, off or a number")),
    }
}

/// The quick-launch profile the app builds (`profiles::quick_profile`, used by
/// `commands::engine_launch`), with the fields the harness can set. GPU layers stay Auto unless
/// given.
fn quick_profile(engine: EngineKind, model: &str, port: Option<u16>, gpu: Option<&str>, ctx: Option<u64>) -> Profile {
    let mut p = anvil_core::profiles::quick_profile(engine, Some(model.to_string()), port, ctx, None);
    p.gpu_layers = gpu.map(gpu_layers).unwrap_or(GpuLayers::Auto);
    p
}

/// `key=value` options after the step (a bare word is `word=true`).
fn options(args: &[String]) -> BTreeMap<String, String> {
    args.iter()
        .map(|a| match a.split_once('=') {
            Some((k, v)) => (k.to_string(), v.to_string()),
            None => (a.clone(), "true".to_string()),
        })
        .collect()
}

/// The profile a `guard` or `start` runs: a profile file, else a quick launch, with the options
/// on top. `name=` makes it a saved profile (thinking Off unless given, as Anvil saves them).
fn profile_from(engine: EngineKind, o: &BTreeMap<String, String>) -> Result<Profile> {
    let mut p = match o.get("profile") {
        Some(file) => toml::from_str::<Profile>(&std::fs::read_to_string(file)?).map_err(|e| Error::Invalid(format!("{file}: {e}")))?,
        None => anvil_core::profiles::quick_profile(engine, o.get("model").cloned(), None, None, None),
    };
    if let Some(n) = o.get("name") {
        p.name = n.clone();
        if !o.contains_key("profile") {
            p.thinking = Thinking::Off;
        }
    }
    if let Some(m) = o.get("model") {
        p.model = m.clone();
    }
    let num = |k: &str| o.get(k).map(|v| v.parse::<u64>().unwrap_or_else(|_| panic!("{k}: a number")));
    if let Some(v) = o.get("port") {
        p.port = Some(v.parse().expect("port: a number"));
    }
    if let Some(v) = num("ctx") {
        p.context = (v > 0).then_some(v);
    }
    if let Some(v) = num("np") {
        p.parallel = (v > 0).then_some(v as u32);
    }
    if let Some(v) = o.get("gpu") {
        p.gpu_layers = gpu_layers(v);
    }
    if let Some(v) = o.get("fa") {
        p.flash_attention = match v.as_str() {
            "on" => Some(true),
            "off" => Some(false),
            _ => None,
        };
    }
    if let Some(v) = o.get("kv") {
        p.kv_cache = Some(v.clone());
    }
    if let Some(v) = num("batch") {
        p.batch = Some(v as u32);
    }
    if let Some(v) = o.get("thinking") {
        p.thinking = match v.as_str() {
            "on" => Thinking::On,
            "default" => Thinking::Default,
            _ => Thinking::Off,
        };
    }
    // A quick launch with no ctx= is sized as the app sizes it (`commands::quick_profile`): 32K
    // when the model allows more and it fits, else Auto. Saved profiles keep Auto.
    if !o.contains_key("profile") && !o.contains_key("name") && !o.contains_key("ctx") {
        let share = Store::open(Store::default_root())?.settings().ok().and_then(|s| s.unified_gpu_share);
        anvil_core::profiles::cap_quick_launch_context(&mut p, || fit::memory_budget(&hardware::detect(), share));
    }
    Ok(p)
}

// ─── Runs (the app's run list, kept in a file) ───

#[derive(Serialize, Deserialize, Clone)]
struct Run {
    record: ManagedRecord,
    /// The console file (process engines).
    log: Option<String>,
}

fn runs_path() -> PathBuf {
    std::env::var("E2E_RUNS").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("e2e-runs.json"))
}

fn pid_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        i32::try_from(pid).is_ok_and(|p| unix_signal::send(p, 0))
    }
    #[cfg(windows)]
    {
        Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).split_whitespace().any(|w| w == pid.to_string()))
            .unwrap_or(false)
    }
}

/// kill(2), as the app's `engines_run::unix_signal` uses it.
#[cfg(unix)]
mod unix_signal {
    unsafe extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }

    /// Send `sig` to `pid` (a negative pid is a process group). Never to 0, 1 or -1.
    pub fn send(pid: i32, sig: i32) -> bool {
        if pid.abs() <= 1 {
            return false;
        }
        // SAFETY: kill(2) touches no memory.
        unsafe { kill(pid, sig) == 0 }
    }
}

/// The recorded runs, with `alive` refreshed (the app's `reap`).
fn load_runs() -> Vec<Run> {
    let mut runs: Vec<Run> = std::fs::read_to_string(runs_path()).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    for r in &mut runs {
        if let (Some(pid), true) = (r.record.pid, r.record.alive) {
            r.record.alive = pid_alive(pid);
        }
    }
    runs
}

fn save_runs(runs: &[Run]) -> Result<()> {
    std::fs::write(runs_path(), serde_json::to_string_pretty(runs)?)?;
    Ok(())
}

fn records(runs: &[Run]) -> Vec<ManagedRecord> {
    runs.iter().map(|r| r.record.clone()).collect()
}

// ─── The start guard, as src-tauri/src/engine_guard.rs runs it ───

const LISTEN_CHECK: Duration = Duration::from_millis(250);

fn ollama_env_base() -> String {
    start_guard::ollama_base(std::env::var("OLLAMA_HOST").ok().as_deref())
}

fn named_port(p: &Profile) -> Option<u16> {
    if p.engine == EngineKind::Ollama && p.env.contains_key("OLLAMA_HOST") {
        return Some(launch::ollama_port(p));
    }
    p.port
}

fn guard_model(p: &Profile) -> Option<String> {
    match p.engine {
        EngineKind::Ollama | EngineKind::LlamaSwap => None,
        _ => Some(p.model.trim().to_string()).filter(|m| !m.is_empty()),
    }
}

fn examined_port(engine: EngineKind, named: Option<u16>) -> u16 {
    named.unwrap_or_else(|| match engine {
        EngineKind::Ollama => start_guard::port_of(&ollama_env_base()).unwrap_or(11434),
        _ => start_guard::default_start_port(engine),
    })
}

fn port_takes_a_server(port: u16) -> bool {
    start_guard::port_is_free(port) && !start_guard::something_listens(port, LISTEN_CHECK)
}

async fn holder(port: u16, detected: &[EngineStatus]) -> PortHolder {
    if let Some(s) = detected.iter().find(|d| d.running && detect::is_loopback(&d.base_url) && start_guard::port_of(&d.base_url) == Some(port)) {
        return PortHolder::Engine(s.clone());
    }
    if !start_guard::something_listens(port, LISTEN_CHECK) {
        return PortHolder::Free;
    }
    let client = detect::loopback_client(Duration::from_secs(3));
    match detect::probe_url(&client, &start_guard::local_url(port), None).await {
        Ok(Some(s)) => PortHolder::Engine(s),
        _ => PortHolder::Program,
    }
}

fn keyed(profile: &Profile, records: &[ManagedRecord]) -> Profile {
    let mut p = profile.clone();
    if !start_guard::attaches(p.engine) {
        p.name = start_guard::run_key(&profile.name, named_port(profile), records);
    }
    p
}

/// The sweep (default ports, the examined port and the runs' addresses), the holder of the
/// port and the decision.
async fn guard(profile: &Profile, replace: bool, runs: &[Run]) -> (Profile, StartDecision, u16, Vec<EngineStatus>) {
    let recs = records(runs);
    let p = keyed(profile, &recs);
    let req = StartRequest { engine: p.engine, key: p.name.clone(), port: named_port(&p), model: guard_model(&p), replace, settings: Some(p.clone()) };
    let port = examined_port(p.engine, req.port);
    let mut urls: Vec<String> = detect::DEFAULT_PORTS.iter().chain(std::iter::once(&port)).map(|p| start_guard::local_url(*p)).collect();
    urls.extend(recs.iter().filter(|r| r.is_live()).map(|r| r.base_url.clone()));
    urls.sort();
    urls.dedup();
    let detected = detect::detect_urls(&urls, |_| None).await;
    let h = holder(port, &detected).await;
    println!("examined port {port}: {}", match &h {
        PortHolder::Free => "free".to_string(),
        PortHolder::Program => "a program that is not an LLM server".to_string(),
        PortHolder::Engine(s) => format!("{} {} serving {:?}", s.kind.display_name(), s.version.clone().unwrap_or_default(), start_guard::loaded_chat(s)),
    });
    let decision = start_guard::decide(&req, &Observed { port, holder: h, detected: &detected, records: &recs }, &port_takes_a_server);
    println!("decision: {}", serde_json::to_string(&decision).unwrap_or_default());
    if let Some(m) = decision.message() {
        println!("message: {m}");
    }
    (p, decision, port, detected)
}

// ─── llama-server --help (src-tauri/src/llama_help.rs) ───

fn read_help(exe: &Path) -> Option<HelpFlags> {
    let mut cmd = Command::new(exe);
    cmd.arg("--help").stdin(Stdio::null());
    let out = run_with_timeout(cmd, Duration::from_secs(15))?;
    let h = HelpFlags::parse(&out);
    (!h.is_empty()).then_some(h)
}

/// Run a command with stdout and stderr captured; `None` when it cannot start or runs too long.
fn run_with_timeout(mut cmd: Command, max: Duration) -> Option<String> {
    use std::io::Read;
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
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
    let until = Instant::now() + max;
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
    Some(readers.into_iter().filter_map(|r| r.join().ok()).collect::<Vec<_>>().join("\n"))
}

/// A llama.cpp profile with every field Anvil turns into a flag, for checking spellings.
fn full_llama_profile(mlock: bool, no_mmap: bool) -> Profile {
    let mut p = anvil_core::profiles::quick_profile(EngineKind::LlamaCpp, Some("model.gguf".into()), Some(9931), Some(8192), Some(2));
    p.name = "e2e-every-field".into();
    p.thinking = Thinking::Off;
    p.gpu_layers = GpuLayers::Max;
    p.kv_cache = Some("q8_0".into());
    p.kv_cache_v = Some("q4_0".into());
    p.flash_attention = Some(true);
    p.cpu_moe = Some(CpuMoe::Layers(2));
    p.batch = Some(2048);
    p.ubatch = Some(512);
    p.threads = Some(4);
    p.threads_batch = Some(8);
    p.mlock = mlock;
    p.no_mmap = no_mmap;
    p.fit_target = Some(1024);
    p.tensor_split = Some("1".into());
    p.main_gpu = Some(0);
    p.mmproj = Some("mmproj.gguf".into());
    p.draft_model = Some("draft.gguf".into());
    p.draft_max = Some(16);
    p.draft_min = Some(2);
    p.temperature = Some(0.7);
    p.top_k = Some(20);
    p.top_p = Some(0.95);
    p.min_p = Some(0.05);
    p.repeat_penalty = Some(1.1);
    p
}

fn help_report(exe: &str) {
    println!("build: {exe}");
    let mut v = Command::new(exe);
    v.arg("--version").stdin(Stdio::null());
    if let Some(text) = run_with_timeout(v, Duration::from_secs(15)) {
        println!("version: {:?}", versions::parse_version_output(EngineKind::LlamaCpp, &text));
    }
    let Some(h) = read_help(Path::new(exe)) else {
        println!("--help could not be read: Anvil falls back to the current spellings");
        return;
    };
    let names = LlamaNames::from_help(Some(&h));
    println!("flags listed: {} (refused with advice: {})", h.flags.len(), h.removed.len());
    println!("spellings: {}", serde_json::to_string(&names).unwrap_or_default());
    for f in [
        "--fit", "--fit-target", "-c", "-np", "-ngl", "-fa", "-ctk", "-ctv", "--cpu-moe", "--n-cpu-moe", "--load-mode", "--mlock", "--no-mmap", "--spec-draft-model",
        "--spec-draft-n-max", "--model-draft", "--draft-max", "--mmproj", "--jinja", "--reasoning-budget", "--min-p", "--models-preset", "--models-dir",
    ] {
        println!("  {f:<20} {}", if h.accepts(f) { "accepted" } else if h.removed.contains_key(f) { "refused" } else { "not listed" });
    }
    for (f, advice) in &h.removed {
        println!("  refused: {f} ({advice})");
    }
    let quick = anvil_core::profiles::quick_profile(EngineKind::LlamaCpp, Some("model.gguf".into()), Some(9931), None, None);
    for (label, p) in [("quick launch", quick), ("every field, mlock", full_llama_profile(true, false)), ("every field, no mmap", full_llama_profile(false, true))] {
        let args = p.llama_server_args_with("model.gguf", names);
        let refused: Vec<String> = flags_in(&args).into_iter().filter(|f| !h.accepts(f)).collect();
        println!("{label}: {}", model_ops::command_line(exe, &args));
        println!("  flags this build does not take: {}", if refused.is_empty() { "none".to_string() } else { refused.join(" ") });
        for w in p.command_preview_with(exe, Some("model.gguf"), Some(&h)).warnings {
            println!("  preview warning: {w}");
        }
    }
}

// ─── Starting and stopping, as src-tauri/src/engines_run.rs does ───

fn engine_exe(dir: &Path, k: EngineKind) -> Result<String> {
    install::find_installation(k, dir).path.ok_or_else(|| Error::Invalid(format!("{} is not installed", k.display_name())))
}

/// The model file or run config a start uses (`commands::resolve_start`).
fn model_path(p: &Profile, exe: &str) -> Result<Option<String>> {
    Ok(match p.engine {
        EngineKind::LlamaCpp if !Path::new(&p.model).is_file() => return Err(Error::Invalid(format!("{} is not a file: pass the GGUF path", p.model))),
        EngineKind::Strata => {
            let out = Command::new(exe).args(["models", "list", "--json"]).output()?;
            let models = anvil_core::engines::strata::parse_models_list(&String::from_utf8_lossy(&out.stdout))?;
            let m = models.into_iter().find(|m| m.id == p.model || m.config == p.model).ok_or_else(|| Error::Invalid(format!("Strata has no model '{}'", p.model)))?;
            if !m.runnable {
                return Err(Error::Invalid(m.note.unwrap_or_else(|| "Strata cannot run this model".into())));
            }
            Some(m.config)
        }
        _ => None,
    })
}

/// Spawn a process engine for `p` on `p.port` (`RunningEngines::start`): llama.cpp flags spelled
/// the way the build's --help lists them, the vision projector found beside the model, its own
/// process group, console to `log`.
fn spawn_engine(dir: &Path, p: &Profile, log: &str) -> Result<Run> {
    let exe = engine_exe(dir, p.engine)?;
    let port = p.port.ok_or_else(|| Error::Invalid("no port was chosen".into()))?;
    let mut base_url = start_guard::local_url(port);
    let (argv, env) = match p.engine {
        EngineKind::Ollama => {
            let mut with_host = p.clone();
            with_host.env = launch::ollama_env(p);
            base_url = start_guard::local_url(launch::ollama_port(&with_host));
            (vec!["serve".to_string()], with_host.env)
        }
        EngineKind::LmStudio => return Err(Error::Invalid("LM Studio is loaded with lms or its REST API, not spawned".into())),
        k => {
            let mp = model_path(p, &exe)?;
            let spawned = p.with_auto_mmproj(mp.as_deref());
            let help = (k == EngineKind::LlamaCpp).then(|| read_help(Path::new(&exe))).flatten();
            let names = LlamaNames::from_help(help.as_ref());
            println!("spellings from --help: {}", if help.is_some() { serde_json::to_string(&names).unwrap_or_default() } else { "help not read, current spellings".into() });
            let argv = model_ops::spawn_argv_with(&spawned, mp.as_deref(), names)?;
            if k == EngineKind::MlxLm {
                anvil_core::engines::mlx::ensure_hf_cache(&p.env);
            }
            if spawned.mmproj != p.mmproj {
                println!("[anvil] vision on: {} was found beside the model", spawned.mmproj.as_deref().map(effective::file_name).unwrap_or_default());
            }
            if k == EngineKind::LlamaCpp {
                for w in spawned.command_preview_with(&exe, mp.as_deref(), help.as_ref()).warnings {
                    println!("[anvil] warning: {w}");
                }
            }
            if launch::uses_launch_args(k) {
                if let Ok(la) = launch::launch_args(k, p, mp.as_deref().unwrap_or(&p.model)) {
                    for n in la.not_applied {
                        println!("[anvil] not applied: {n}");
                    }
                }
            }
            (argv, p.env.clone())
        }
    };
    for n in launch::server_not_applied(p) {
        println!("[anvil] not applied: {n}");
    }
    let header = format!("$ {}", model_ops::command_line(&exe, &argv));
    println!("{header}");
    std::fs::write(log, format!("{header}\n"))?;
    let f = std::fs::OpenOptions::new().append(true).open(log)?;
    let mut cmd = Command::new(&exe);
    cmd.args(&argv).envs(&env).stdin(Stdio::null()).stdout(f.try_clone()?).stderr(f);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let child = cmd.spawn()?;
    println!("pid {}", child.id());
    let command: Vec<String> = std::iter::once(exe).chain(start_guard::mask_secrets(&argv)).collect();
    let record = ManagedRecord {
        key: p.name.clone(),
        engine: p.engine,
        base_url,
        pid: Some(child.id()),
        command,
        started_at: chrono::Utc::now().to_rfc3339(),
        alive: true,
        exit_code: None,
        stopped_by_user: false,
        profile: Some(p.clone()),
        loaded: vec![],
        server_started: false,
    };
    Ok(Run { record, log: Some(log.to_string()) })
}

/// A JSON body with every long string (a chat template) cut to 80 characters, for printing.
fn short_json(text: &str) -> String {
    fn cut(v: &mut Value) {
        match v {
            Value::String(s) if s.chars().count() > 80 => *s = format!("{}... ({} chars)", s.chars().take(80).collect::<String>(), s.chars().count()),
            Value::Array(a) => a.iter_mut().for_each(cut),
            Value::Object(o) => o.values_mut().for_each(cut),
            _ => {}
        }
    }
    match serde_json::from_str::<Value>(text) {
        Ok(mut v) => {
            cut(&mut v);
            v.to_string()
        }
        Err(_) => text.chars().take(600).collect(),
    }
}

/// Run `lms` to completion (`RunningEngines::run_once`), printing what it says.
fn run_lms(exe: &str, args: &[String]) -> Result<()> {
    println!("$ {}", model_ops::command_line(exe, args));
    let out = Command::new(exe).args(args).stdin(Stdio::null()).output()?;
    for line in String::from_utf8_lossy(&out.stdout).lines().chain(String::from_utf8_lossy(&out.stderr).lines()) {
        println!("  {line}");
    }
    if !out.status.success() {
        return Err(Error::Other(format!("lms exited with {}", out.status)));
    }
    Ok(())
}

/// LM Studio: start its server when `start_server`, then load the model through the REST API
/// or `lms load` (`RunningEngines::lms_start`).
async fn lms_start(dir: &Path, p: &Profile, port: u16, start_server: bool, earlier: Option<&Run>) -> Result<Run> {
    let exe = engine_exe(dir, EngineKind::LmStudio)?;
    if start_server {
        run_lms(&exe, &["server".into(), "start".into(), "--port".into(), port.to_string()])?;
    }
    let base_url = start_guard::local_url(port);
    let mut loaded = earlier.map(|r| r.record.loaded.clone()).unwrap_or_default();
    let mut command = vec![exe.clone()];
    if !p.model.trim().is_empty() {
        let identifier = (!anvil_core::profiles::is_quick_launch(&p.name)).then(|| p.name.clone());
        let failed = |e: Error| -> Error {
            if start_server {
                let _ = run_lms(&exe, &["server".into(), "stop".into()]);
                println!("[anvil] the load failed, so the server Anvil started for it was stopped again");
            }
            e
        };
        let id = match effective::lmstudio_load_via(p, p.lms_load_args()) {
            LmStudioLoadVia::Rest { body, fallback } => {
                println!("$ POST {base_url}/api/v1/models/load {body}");
                let client = detect::loopback_client(Duration::from_secs(900));
                let t0 = Instant::now();
                let answer = match client.post(format!("{base_url}/api/v1/models/load")).json(&body).send().await {
                    Ok(r) => {
                        let status = r.status().as_u16();
                        let text = r.text().await.unwrap_or_default();
                        println!("  HTTP {status} after {:.1} s: {}", t0.elapsed().as_secs_f64(), short_json(&text));
                        effective::lmstudio_load_answer(status, &text, p)
                    }
                    Err(e) if e.is_connect() => LmStudioAnswer::UseCli("LM Studio's server did not answer the REST load".into()),
                    Err(e) => LmStudioAnswer::Failed(format!("the REST load failed: {e}")),
                };
                match answer {
                    LmStudioAnswer::Loaded(l) => {
                        println!("[anvil] LM Studio loaded {} (load_time_seconds {:?})", l.instance_id, l.load_time_seconds);
                        for r in &l.rows {
                            println!("  {:<22} asked {:<8} applied {:<8} {:?} {}", r.setting, r.asked.clone().unwrap_or_default(), r.actual.clone().unwrap_or_default(), r.status, r.note.clone().unwrap_or_default());
                        }
                        for n in effective::lmstudio_not_applied(p, true) {
                            println!("[anvil] not applied: {n}");
                        }
                        command = vec!["POST".into(), format!("{base_url}/api/v1/models/load"), body.to_string()];
                        l.instance_id
                    }
                    LmStudioAnswer::UseCli(reason) => {
                        println!("[anvil] {reason}, so Anvil runs lms load");
                        run_lms(&exe, &fallback).map_err(failed)?;
                        for n in effective::lmstudio_not_applied(p, false) {
                            println!("[anvil] not applied: {n}");
                        }
                        identifier.clone().unwrap_or_else(|| p.model.trim().to_string())
                    }
                    LmStudioAnswer::Failed(e) => return Err(failed(Error::Other(e))),
                }
            }
            LmStudioLoadVia::Cli { args, reason } => {
                println!("[anvil] {reason}");
                run_lms(&exe, &args).map_err(failed)?;
                for n in effective::lmstudio_not_applied(p, false) {
                    println!("[anvil] not applied: {n}");
                }
                identifier.clone().unwrap_or_else(|| p.model.trim().to_string())
            }
        };
        if !loaded.contains(&id) {
            loaded.push(id);
        }
    }
    let record = ManagedRecord {
        key: p.name.clone(),
        engine: EngineKind::LmStudio,
        base_url,
        pid: None,
        command,
        started_at: earlier.map(|r| r.record.started_at.clone()).unwrap_or_else(|| chrono::Utc::now().to_rfc3339()),
        alive: false,
        exit_code: None,
        stopped_by_user: false,
        profile: Some(p.clone()),
        loaded,
        server_started: start_server || earlier.is_some_and(|r| r.record.server_started),
    };
    Ok(Run { record, log: None })
}

/// Stop a recorded run (`commands::stop_run`): TERM the process group, KILL after 5 s, wait for
/// the port; LM Studio: unload what Anvil loaded, stop the server only when Anvil started it.
async fn stop_run(dir: &Path, runs: &mut [Run], key: &str) -> Result<()> {
    let Some(run) = runs.iter_mut().find(|r| r.record.key == key && r.record.is_live()) else {
        println!("no live run named {key}");
        return Ok(());
    };
    let rec = &mut run.record;
    let port = start_guard::port_of(&rec.base_url);
    if rec.engine == EngineKind::LmStudio {
        let exe = engine_exe(dir, EngineKind::LmStudio)?;
        for id in &rec.loaded {
            match run_lms(&exe, &model_ops::lms_unload_args(id)) {
                Ok(()) => println!("unloaded {}", start_guard::short_model(id)),
                Err(e) => println!("{} could not be unloaded ({e})", start_guard::short_model(id)),
            }
        }
        if rec.server_started {
            run_lms(&exe, &["server".into(), "stop".into()])?;
            println!("stopped LM Studio's server (Anvil had started it)");
        } else {
            println!("LM Studio's server was running before Anvil used it, so it keeps running");
        }
    } else if let Some(pid) = rec.pid {
        let t0 = Instant::now();
        signal_group(pid, false);
        while pid_alive(pid) && t0.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(100));
        }
        if pid_alive(pid) {
            println!("still alive after 5 s: KILL");
            signal_group(pid, true);
        }
        println!("process ended after {:.1} s", t0.elapsed().as_secs_f64());
        if let Some(p) = port {
            let until = Instant::now() + Duration::from_secs(10);
            while !port_takes_a_server(p) && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(200));
            }
            println!(":{p} {}", if port_takes_a_server(p) { "is free again" } else { "has not been let go yet" });
        }
    }
    rec.alive = false;
    rec.stopped_by_user = true;
    if let Some(p) = port {
        let client = detect::loopback_client(Duration::from_secs(3));
        if let Ok(Some(s)) = detect::probe_url(&client, &start_guard::local_url(p), None).await {
            println!("{} still answers on :{p} with {:?}", s.kind.display_name(), start_guard::loaded_chat(&s));
        }
    }
    Ok(())
}

/// TERM (or KILL) the process group a spawned engine leads (it started with
/// `process_group(0)`); Windows ends the tree.
fn signal_group(pid: u32, kill: bool) {
    #[cfg(unix)]
    {
        if let Ok(p) = i32::try_from(pid) {
            unix_signal::send(-p, if kill { 9 } else { 15 });
        }
    }
    #[cfg(windows)]
    {
        let _ = kill;
        let _ = Command::new("taskkill").args(["/T", "/F", "/PID", &pid.to_string()]).output();
    }
}

/// The pid `stop` was given. Never 0 or 1: to kill(2) those are the harness's own process group
/// and init.
fn stop_target(s: &str) -> Result<u32> {
    match s.parse::<u32>() {
        Ok(p) if p > 1 && i32::try_from(p).is_ok() => Ok(p),
        _ => Err(Error::Invalid(format!("'{s}' is not the pid of an engine"))),
    }
}

/// `stop <pid>`: end a process and what it started, as the app's `engines_run::stop_pid` does
/// (TERM to the group, KILL after `grace` when the leader is still there), then check that
/// nothing is left. A pid that leads no group (not started by Anvil or `launch`) is signalled
/// alone. Returns what happened; an error when nothing was stopped or something still runs.
#[cfg(unix)]
fn stop_pid(pid: u32, grace: Duration) -> Result<String> {
    use unix_signal::send;
    let id = i32::try_from(pid).map_err(|_| Error::Invalid(format!("{pid} is not a pid")))?;
    // A group outlives its leader while any member runs, so look for the group first.
    let target = if send(-id, 0) {
        -id
    } else if send(id, 0) {
        id
    } else {
        return Err(Error::Other(format!("no process {pid} that this user can stop")));
    };
    let what = if target < 0 { "process group" } else { "process (it leads no group, so its children were not signalled)" };
    let gone_within = |max: Duration| {
        let until = Instant::now() + max;
        while send(target, 0) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(50));
        }
        !send(target, 0)
    };
    if !send(target, 15) {
        return Err(Error::Other(format!("could not signal {what} {pid}")));
    }
    if gone_within(grace) {
        return Ok(format!("stopped {what} {pid} with TERM"));
    }
    if !send(id, 0) {
        return Err(Error::Other(format!("{pid} exited, but processes it started ignore TERM and still run (group {pid}); the app would leave them too")));
    }
    send(target, 9);
    if gone_within(Duration::from_secs(5)) {
        return Ok(format!("{what} {pid} ignored TERM for {:.1} s and was ended with KILL", grace.as_secs_f64()));
    }
    Err(Error::Other(format!("{what} {pid} still runs after KILL")))
}

/// `stop <pid>` on Windows: the whole tree at once, as the app does.
#[cfg(windows)]
fn stop_pid(pid: u32, grace: Duration) -> Result<String> {
    if !pid_alive(pid) {
        return Err(Error::Other(format!("no process {pid}")));
    }
    let out = Command::new("taskkill").args(["/T", "/F", "/PID", &pid.to_string()]).output()?;
    let until = Instant::now() + grace;
    while pid_alive(pid) && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(100));
    }
    if pid_alive(pid) {
        return Err(Error::Other(format!("{pid} still runs: {}", String::from_utf8_lossy(&out.stderr).trim())));
    }
    Ok(format!("stopped process tree {pid}"))
}

/// Wait until the server answers with a model (up to `max`), printing how long it took.
async fn wait_ready(base_url: &str, max: Duration) {
    let client = detect::loopback_client(Duration::from_secs(3));
    let t0 = Instant::now();
    while t0.elapsed() < max {
        if let Ok(Some(s)) = detect::probe_url(&client, base_url, None).await {
            if s.running && !s.models.is_empty() {
                println!("answers after {:.1} s: {} {} serving {:?}", t0.elapsed().as_secs_f64(), s.kind.display_name(), s.version.clone().unwrap_or_default(), start_guard::loaded_chat(&s));
                return;
            }
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    println!("did not answer with a model within {} s", max.as_secs());
}

// ─── What the engine applied (src-tauri/src/engine_settings.rs) ───

async fn get_json(client: &reqwest::Client, url: &str) -> Option<Value> {
    let r = client.get(url).send().await.ok()?;
    if !r.status().is_success() {
        return None;
    }
    r.json::<Value>().await.ok()
}

fn served_file(record: Option<&ManagedRecord>, profile: Option<&Profile>) -> Option<String> {
    let from_command = record.and_then(|r| r.command.windows(2).find(|w| w[0] == "-m" || w[0] == "--model").map(|w| w[1].clone()));
    from_command.or_else(|| profile.map(|p| p.model.clone())).filter(|m| m.to_ascii_lowercase().ends_with(".gguf") && Path::new(m).is_file())
}

fn estimate_for(share: Option<f64>, file: &str, profile: Option<&Profile>, r: &Reported) -> Option<effective::Estimate> {
    let path = Path::new(file);
    let info = gguf::read_gguf_header(path).ok()?;
    let size = path
        .parent()
        .map(scan::scan_dir)
        .and_then(|files| files.into_iter().find(|f| Path::new(&f.path) == path).map(|f| f.model_size))
        .or_else(|| std::fs::metadata(path).ok().map(|m| m.len()))?;
    let context = r
        .context_total
        .or_else(|| match (r.context_per_slot, r.slots, r.kv_unified) {
            (Some(c), _, Some(true)) => Some(c),
            (Some(c), Some(s), _) => Some(c * s as u64),
            (Some(c), None, _) => Some(c),
            _ => None,
        })
        .or_else(|| profile.and_then(|p| p.total_context()))?;
    let kv = r.kv_k.clone().or_else(|| profile.and_then(|p| p.kv_cache.clone())).unwrap_or_else(|| "f16".into());
    let slots = r.slots.or_else(|| profile.and_then(|p| p.parallel)).unwrap_or(1);
    let budget = fit::memory_budget(&hardware::detect(), share);
    let input = fit::input_for_budget(&info, size, context, &kv, &budget, slots as u64)?;
    Some(effective::Estimate { total_bytes: fit::estimate(&input).total_bytes })
}

async fn applied(store: &Store, engine: EngineKind, base: &str, run: Option<&Run>, model: Option<String>) -> Result<()> {
    let base = base.trim().trim_end_matches('/').trim_end_matches("/v1").to_string();
    let record = run.map(|r| &r.record);
    let profile = record.and_then(|r| r.profile.clone());
    let client = detect::loopback_client(Duration::from_secs(3));
    let mut r = Reported::default();
    match engine {
        EngineKind::LlamaCpp | EngineKind::Llamafile | EngineKind::KoboldCpp => {
            if let Some(v) = get_json(&client, &format!("{base}/props")).await {
                effective::read_llama_props(&v, &mut r);
            }
            if let Some(v) = get_json(&client, &format!("{base}/slots")).await {
                effective::read_llama_slots(&v, &mut r);
            }
            if let Some(log) = run.and_then(|r| r.log.as_ref()) {
                let lines: Vec<String> = std::fs::read_to_string(log).unwrap_or_default().lines().map(str::to_string).collect();
                effective::read_llama_log(&lines, &mut r);
            }
        }
        EngineKind::Ollama => {
            if let Some(v) = get_json(&client, &format!("{base}/api/ps")).await {
                let m = profile.as_ref().map(|p| p.model.clone()).filter(|m| !m.trim().is_empty()).or(model.clone());
                effective::read_ollama_ps(&v, m.as_deref(), &mut r);
            }
        }
        EngineKind::LmStudio => {
            let id = record.and_then(|rec| rec.loaded.last().cloned());
            let m = profile.as_ref().map(|p| p.model.trim().to_string()).filter(|m| !m.is_empty()).or(model.clone());
            match get_json(&client, &format!("{base}/api/v1/models")).await {
                Some(v) => {
                    effective::read_lmstudio_v1(&v, id.as_deref(), m.as_deref(), &mut r);
                    if let Some(p) = &profile {
                        println!("differences a reload would change: {:?}", effective::lmstudio_differences(&v, p));
                    }
                }
                None => {
                    if let (Some(m), Some(v)) = (m.as_deref(), get_json(&client, &format!("{base}/api/v0/models")).await) {
                        effective::read_lmstudio_v0(&v, m, &mut r);
                    }
                }
            }
        }
        _ => {}
    }
    println!("reported: {}", serde_json::to_string(&r).unwrap_or_default());
    let share = store.settings().ok().and_then(|s| s.unified_gpu_share);
    let file = served_file(record, profile.as_ref()).filter(|_| r.memory.is_some() && matches!(engine, EngineKind::LlamaCpp | EngineKind::Llamafile | EngineKind::KoboldCpp));
    let estimate = file.and_then(|f| estimate_for(share, &f, profile.as_ref(), &r));
    let a = effective::applied(engine, profile.as_ref(), &r, estimate.as_ref());
    println!("sources: {:?}", a.sources);
    for row in &a.rows {
        println!("  {:<22} asked {:<12} applied {:<28} {:?} {}", row.setting, row.asked.clone().unwrap_or_default(), row.actual.clone().unwrap_or_default(), row.status, row.note.clone().unwrap_or_default());
    }
    for n in &a.not_applied {
        println!("  not applied: {n}");
    }
    if let Some(s) = &a.summary {
        println!("summary: {s}");
    }
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let arg = |i: usize| a.get(i).cloned().unwrap_or_default();
    let store = Store::open(Store::default_root())?;
    let dir = store.engines_dir();
    match a.first().map(String::as_str) {
        Some("plan") => println!("{}", serde_json::to_string_pretty(&install::install_plan_here(kind(&arg(1))))?),
        Some("find") => println!("{}", serde_json::to_string_pretty(&install::find_installation(kind(&arg(1)), &dir))?),
        Some("install") => {
            let k = kind(&arg(1));
            let plan = install::install_plan_here(k);
            if plan.release.is_some() {
                let hw = tokio::task::spawn_blocking(hardware::detect).await.unwrap();
                let tag = release_install::install_release(&dir, k, (Os::current(), hw.primary_gpu_vendor(), std::env::consts::ARCH), Default::default(), &Default::default(), |m| println!("  {m}")).await?;
                println!("installed {tag}");
            } else if let Some(cmd) = plan.command {
                // What `commands::engine_install` runs for a plan command.
                println!("  Running: {}", cmd.join(" "));
                let out = Command::new(&cmd[0]).args(&cmd[1..]).output()?;
                println!("{}", String::from_utf8_lossy(&out.stdout));
                eprintln!("{}", String::from_utf8_lossy(&out.stderr));
                println!("exit: {}", out.status);
            } else {
                println!("no install command: {}", plan.official_url);
            }
        }
        Some("version") => {
            let k = kind(&arg(1));
            let exe = engine_exe(&dir, k)?;
            if k == EngineKind::MlxLm {
                // mlx_lm.server has no --version: ask the install's own Python, as the app does.
                let python = anvil_core::engines::mlx::read_shebang(Path::new(&exe))
                    .and_then(|line| anvil_core::engines::mlx::shebang_python(&line))
                    .ok_or_else(|| Error::Invalid("cannot read the mlx_lm.server script's Python".into()))?;
                let out = Command::new(&python).args(anvil_core::engines::mlx::version_args()).stdin(Stdio::null()).output()?;
                let text = String::from_utf8_lossy(&out.stdout).to_string();
                println!("raw: {}", text.trim());
                println!("parsed: {:?}", anvil_core::engines::mlx::parse_version(&text));
                return Ok(());
            }
            let out = Command::new(&exe).args(versions::version_args(k)).stdin(Stdio::null()).output()?;
            let text = format!("{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
            println!("raw: {}", text.trim());
            println!("parsed: {:?}", versions::parse_version_output(k, &text));
        }
        Some("launch") => {
            // No guard: starts on the port given, with the command `start` would use.
            let k = kind(&arg(1));
            let port: u16 = arg(3).parse().expect("port");
            let p = quick_profile(k, &arg(2), Some(port), a.get(4).map(String::as_str), a.get(5).and_then(|c| c.parse().ok()));
            let log = a.get(6).cloned().unwrap_or_else(|| format!("{}.log", p.name));
            spawn_engine(&dir, &p, &log)?;
        }
        Some("stop") => {
            // What the app does: end the process tree, then (KoboldCpp) remove the unpacked copy
            // its one-file build leaves in the temp folder.
            let k = kind(&arg(1));
            let pid = stop_target(&arg(2))?;
            let stopped = stop_pid(pid, Duration::from_secs(5));
            if let Ok(what) = &stopped {
                println!("{what}");
            }
            if k == EngineKind::KoboldCpp && !pid_alive(pid) {
                std::thread::sleep(Duration::from_millis(500));
                let temp = std::env::temp_dir();
                let names: Vec<String> = std::fs::read_dir(&temp)?.flatten().filter_map(|e| e.file_name().into_string().ok()).collect();
                for n in launch::pyinstaller_leftovers(&names, pid) {
                    let r = std::fs::remove_dir_all(temp.join(&n));
                    println!("removed {n}: {r:?}");
                }
            }
            stopped?;
        }
        Some("help") => {
            let exe = match a.get(1) {
                Some(e) => e.clone(),
                None => engine_exe(&dir, EngineKind::LlamaCpp)?,
            };
            help_report(&exe);
        }
        Some("guard") => {
            let k = kind(&arg(1));
            let o = options(&a[2.min(a.len())..]);
            let p = profile_from(k, &o)?;
            let runs = load_runs();
            let (p, _, _, _) = guard(&p, o.contains_key("replace"), &runs).await;
            println!("run key: {}", p.name);
        }
        Some("start") => {
            let k = kind(&arg(1));
            let o = options(&a[2.min(a.len())..]);
            let profile = profile_from(k, &o)?;
            let mut runs = load_runs();
            let (mut p, decision, _, _) = guard(&profile, o.contains_key("replace"), &runs).await;
            let message = decision.message().unwrap_or_default().to_string();
            let port = match decision {
                StartDecision::Refuse { .. } => {
                    println!("nothing started");
                    return Ok(());
                }
                StartDecision::Reuse { base_url, .. } => {
                    println!("nothing started: use {base_url}");
                    if p.engine == EngineKind::LmStudio && !anvil_core::profiles::is_quick_launch(&p.name) && !p.model.trim().is_empty() {
                        // The app replaces the guard's general sentence with what differs.
                        let client = detect::loopback_client(Duration::from_secs(3));
                        if let Some(differs) = get_json(&client, &format!("{base_url}/api/v1/models")).await.and_then(|m| effective::lmstudio_differences(&m, &p)) {
                            let mut note = message.replace(start_guard::LOADED_WITH_OTHER_SETTINGS, "");
                            if !differs.is_empty() {
                                note.push_str(&format!(" It was loaded with other settings ({}). Reload with this profile to apply them.", differs.join("; ")));
                            }
                            println!("app note: {note}");
                        }
                    }
                    return Ok(());
                }
                StartDecision::Load { base_url, .. } => {
                    if p.engine != EngineKind::LmStudio {
                        println!("nothing started: use {base_url}");
                        return Ok(());
                    }
                    let port = start_guard::port_of(&base_url).unwrap_or(1234);
                    let earlier = runs.iter().find(|r| r.record.key == p.name && r.record.pid.is_none() && r.record.is_live()).cloned();
                    let run = lms_start(&dir, &p, port, false, earlier.as_ref()).await?;
                    runs.retain(|r| r.record.key != run.record.key);
                    runs.push(run);
                    save_runs(&runs)?;
                    return Ok(());
                }
                StartDecision::Replace { stop, port, .. } => {
                    stop_run(&dir, &mut runs, &stop).await?;
                    save_runs(&runs)?;
                    port
                }
                StartDecision::Start { port, .. } => port,
            };
            p.port = Some(port);
            let run = if p.engine == EngineKind::LmStudio {
                lms_start(&dir, &p, port, true, None).await?
            } else {
                let log = o.get("log").cloned().unwrap_or_else(|| format!("{}.log", p.name));
                spawn_engine(&dir, &p, &log)?
            };
            let base = run.record.base_url.clone();
            runs.retain(|r| !(r.record.key == run.record.key && !r.record.is_live()));
            runs.push(run);
            save_runs(&runs)?;
            if let Some(s) = o.get("wait") {
                wait_ready(&base, Duration::from_secs(s.parse().unwrap_or(120))).await;
            }
        }
        Some("runs") => {
            for r in load_runs() {
                let rec = &r.record;
                println!("{:<28} {:<10} {:<24} pid {:<7} live {:<5} loaded {:?} server_started {}", rec.key, format!("{:?}", rec.engine), rec.base_url, rec.pid.map(|p| p.to_string()).unwrap_or("-".into()), rec.is_live(), rec.loaded, rec.server_started);
            }
        }
        Some("stop-run") => {
            let mut runs = load_runs();
            stop_run(&dir, &mut runs, &arg(1)).await?;
            save_runs(&runs)?;
        }
        Some("applied") => {
            let runs = load_runs();
            let o = options(&a[2.min(a.len())..]);
            match runs.iter().rev().find(|r| r.record.key == arg(1)) {
                Some(run) => applied(&store, run.record.engine, &run.record.base_url.clone(), Some(run), None).await?,
                None => {
                    let url = o.get("url").cloned().ok_or_else(|| Error::Invalid(format!("no run named {}: pass <engine> url=...", arg(1))))?;
                    let found = runs.iter().rev().find(|r| r.record.is_live() && same_endpoint(&r.record.base_url, &url));
                    applied(&store, kind(&arg(1)), &url, found, o.get("model").cloned()).await?
                }
            }
        }
        Some("chat") => {
            // The app's chat path (`anvil_core::chat::stream_chat`), thinking off.
            let overrides = serde_json::json!({"reasoning_effort":"none","chat_template_kwargs":{"enable_thinking":false}});
            let msgs = vec![anvil_core::chat::ChatMessage { role: "user".into(), content: "Say hello in five words.".into() }];
            let cancel = std::sync::atomic::AtomicBool::new(false);
            let (mut text, mut reasoning) = (String::new(), String::new());
            let stats = anvil_core::chat::stream_chat(&arg(1), &arg(2), &msgs, &overrides, 48, &cancel, |c, r| {
                text.push_str(c);
                reasoning.push_str(r);
            })
            .await?;
            println!("answer: {text:?}");
            println!("reasoning chars: {}", reasoning.len());
            println!("stats: {}", serde_json::to_string(&stats)?);
        }
        Some("release") => {
            // `release <owner/repo> [web]`: the latest release as the installer reads it; `web`
            // forces the github.com page fallback used when the API is rate limited.
            let r = if arg(2) == "web" { install::latest_release_from_web(&arg(1)).await? } else { install::latest_github_release(&arg(1)).await? };
            println!("{} ({} files)", r.tag, r.assets.len());
            for a in &r.assets {
                println!("  {} {} {}", a.name, a.size, a.digest.as_deref().unwrap_or("-"));
            }
        }
        Some("probe") => {
            let client = detect::client(Duration::from_secs(3));
            let s = detect::probe_url(&client, &arg(1), None).await?;
            println!("{}", serde_json::to_string_pretty(&s)?);
        }
        Some("get") => {
            let client = detect::client(Duration::from_secs(5));
            let r = client.get(arg(1)).send().await.map_err(|e| Error::Other(e.to_string()))?;
            println!("HTTP {}", r.status().as_u16());
            let text = r.text().await.unwrap_or_default();
            match serde_json::from_str::<Value>(&text) {
                Ok(v) => println!("{}", serde_json::to_string_pretty(&v)?),
                Err(_) => println!("{text}"),
            }
        }
        Some("dump") => {
            let client = detect::client(Duration::from_secs(5));
            let base = arg(1).trim_end_matches('/').to_string();
            let mut out = serde_json::Map::new();
            for p in std::iter::once("/v1/models").chain(PROBE_PATHS.iter().copied()) {
                let v = match client.get(format!("{base}{p}")).send().await {
                    Ok(r) => {
                        let status = r.status().as_u16();
                        serde_json::json!({"status": status, "body": r.text().await.unwrap_or_default()})
                    }
                    Err(e) => serde_json::json!({"error": e.to_string()}),
                };
                out.insert(p.to_string(), v);
            }
            println!("{}", serde_json::to_string_pretty(&out)?);
        }
        _ => eprintln!("see the header of crates/anvil-core/examples/engine_e2e.rs"),
    }
    Ok(())
}

/// The harness's own process handling, on stand-in shell processes (never an engine).
/// `[[example]] test = true` in Cargo.toml makes `cargo test` run these.
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stop_never_takes_a_pid_that_means_something_else() {
        for bad in ["", "0", "1", "-5", "abc", "4294967295", "2147483648"] {
            assert!(stop_target(bad).is_err(), "{bad:?} was accepted");
        }
        assert_eq!(stop_target("4321").unwrap(), 4321);
    }

    #[cfg(unix)]
    mod unix {
        use super::*;
        use std::io::{BufRead, BufReader};
        use std::os::unix::process::CommandExt;

        /// A shell script and the pid it prints once it is ready. A thread waits for the shell,
        /// as init does for an engine whose harness has exited; a zombie would look alive.
        struct Fake {
            pid: u32,
            printed: u32,
        }

        fn fake(script: &str, own_group: bool) -> Fake {
            let mut cmd = Command::new("sh");
            cmd.args(["-c", script]).stdin(Stdio::null()).stdout(Stdio::piped());
            if own_group {
                cmd.process_group(0);
            }
            let mut child = cmd.spawn().unwrap();
            let mut line = String::new();
            BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
            let pid = child.id();
            std::thread::spawn(move || child.wait());
            Fake { pid, printed: line.trim().parse().unwrap() }
        }

        fn gone(pid: u32) -> bool {
            let until = Instant::now() + Duration::from_secs(5);
            while pid_alive(pid) && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(20));
            }
            !pid_alive(pid)
        }

        #[test]
        fn stop_ends_what_the_engine_started_too() {
            // The shape of llama-swap: the pid Anvil knows, and a server it started.
            let f = fake("sleep 30 & echo $!; wait", true);
            assert!(pid_alive(f.printed));
            let said = stop_pid(f.pid, Duration::from_secs(5)).unwrap();
            assert!(said.contains("with TERM"), "{said}");
            assert!(gone(f.pid) && gone(f.printed));
        }

        #[test]
        fn stop_kills_an_engine_that_ignores_term() {
            let f = fake("trap '' TERM; echo $$; while :; do sleep 0.1; done", true);
            let said = stop_pid(f.pid, Duration::from_millis(400)).unwrap();
            assert!(said.contains("KILL"), "{said}");
            assert!(gone(f.pid));
        }

        #[test]
        fn stop_reports_a_child_that_outlives_the_engine() {
            let f = fake("(trap '' TERM; while :; do sleep 0.1; done) & echo $!; wait", true);
            // Give the child time to set its trap.
            std::thread::sleep(Duration::from_millis(300));
            let e = stop_pid(f.pid, Duration::from_millis(600)).unwrap_err().to_string();
            unix_signal::send(-(f.pid as i32), 9);
            assert!(e.contains("still run"), "{e}");
        }

        #[test]
        fn stop_works_on_a_pid_that_leads_no_group() {
            let f = fake("echo $$; exec sleep 30", false);
            let said = stop_pid(f.pid, Duration::from_secs(5)).unwrap();
            assert!(said.contains("leads no group"), "{said}");
            assert!(gone(f.pid));
        }

        #[test]
        fn stop_says_when_nothing_runs() {
            let f = fake("echo $$", true);
            assert!(gone(f.pid));
            assert!(stop_pid(f.pid, Duration::from_secs(1)).is_err());
        }
    }
}
