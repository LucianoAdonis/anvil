//! `anvil`: the command-line side of Anvil. Same core as the desktop app, same files in ~/Anvil.

use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use anvil_core::bench::runner::{self, Progress, RunConfig};
use anvil_core::bench::{report, suite};
use anvil_core::engines::install::{self, Os};
use anvil_core::engines::{EngineKind, detect};
use anvil_core::hardware;
use anvil_core::library::{fit, gguf, scan};
use anvil_core::store::Store;

mod args;
mod capacity;
mod replay;
mod study;
mod targets;
use args::Cmd;

const HELP: &str = "anvil: manage local LLM engines and models, and benchmark them

USAGE:
  anvil hw [--json]                Show CPU, memory, GPUs and disks
  anvil storage [--read DISK] [--write DISK [--yes]] [--json]
                                   Drives, PCIe links, CPU or chipset lanes, and where to keep models;
                                   --read times a model file on DISK (read-only), --write writes
                                   and deletes a 1 GiB temporary file (--yes needed on a hard drive)
  anvil engines [--json]           Find running engines on local ports
  anvil installed [--json]         Show which engines are installed, and how to install the rest
  anvil models [--json]            List GGUF files in the library and engine folders
  anvil info <file.gguf> [--context N] [--kv TYPE]
                                   Read a GGUF header and estimate whether it fits
                                   (defaults: 32768 tokens, f16 KV cache)
  anvil suites [--json]            List the standard benchmark suites
  anvil bench [--url URL] [--model ID] [--suite quick|standard|deep] [--thinking off|on|default]
              [--profile NAME] [--json]
                                   Run a suite and save the result. Suite and thinking default to
                                   the app's Settings. A llama.cpp profile without its own server
                                   is measured through the running router under its router id
                                   (the app benchmarks on a dedicated server instead; pass --url
                                   and --model to measure one you started)
  anvil audit [--json] [--gate]   Check local settings, profiles, results and chats without writing.
                                   Fail with --gate for any issue or incomplete scan.
  anvil results [--json]           List saved results
  anvil study ID ID ... vs ID ID ... [--pairs] [--json] [--gate]
                                   Compare two sets of 2 to 8 local speed trials. --gate fails
                                   for a consistent regression, mixed outcomes or a review.
  anvil change BASELINE REPEAT --intent build|slots|context|cache|control
               [--first-ms N] [--reply-ms N] [--min-tps N] [--meet PERCENT] [--json] [--gate]
                                   Set at least one positive target with --first-ms, --reply-ms
                                   or --min-tps. Verify one change in a direct repeat.
                                   --gate also requires no regression or review flags.
  anvil targets ID [--first-ms N] [--reply-ms N] [--min-tps N] [--meet PERCENT]
                   [--scenario SCENARIO] [--json] [--gate]
                                   Set at least one positive target with --first-ms, --reply-ms
                                   or --min-tps. Require 100% of requests to meet the targets
                                   by default. --gate fails on misses or inconclusive data.
  anvil capacity ID ID ID ... [--p95 SEC] [--wall SEC] [--fairness RATIO] [--min-tps RATE]
                                   [--require-agents N] [--json]  Check measured agent counts
                                   offline. Require p95 under 10 s by default, no failed turns.
  anvil report <id> [--vs <id> | --baseline | --series] [--json] [--gate]
                                   Show one result, compare two, reopen the saved baseline, or
                                   compare each direct repeat to the original. --gate fails
                                   a linked comparison on a regression or inconclusive evidence.
  anvil repeat <id> [--port PORT [--yes] [--expect-build BUILD] [--expect-slots N]] [--json]
                                   Inspect a saved workload offline. --port checks a local target.
                                   Add --yes to run against that port and save a linked result.
  anvil preflight [--json]         Show running programs that would skew a benchmark
  anvil profiles [--json]          List profiles
  anvil profiles show <name> [--toml|--cmd|--json]
                                   One profile: its settings, router id, port and command line;
                                   --toml prints the profile file, --cmd only the command line
  anvil share <id> [--url URL] [--yes]
                                   Share a result with the community server (opt-in)
  anvil community [--model ID] [--url URL] [--json]
                                   List results others shared
  anvil run <quality|tool-check|code-check|multi-agent|thinking-pair|parallel-sweep|suite> (--url URL --model ID | --profile NAME)
            [--thinking off|on|default] [--suite S] [--levels 1,2,4] [--turns N] [--passes N] [--label L] [--json]
                                   Run any of the app's run types and save the result
                                   (thinking defaults to off, unlike bench)
  anvil tune <file.gguf> [--goal chat|coding|subagents|extraction|longdocs] [--server PATH]
             [--profile NAME] [--draft FILE] [--context N] [--agents N] [--trials N]
             [--minutes N] [--save NAME] [--json]
                                   Find the fastest llama.cpp settings for a model on this PC: starts
                                   llama-server once per candidate (drafting, expert split or GPU
                                   layers, batch, KV cache, threads), probes it and stops it. Starts
                                   from the Optimizer's pick (or --profile); a few minutes for a model
                                   that fits the GPU, up to --minutes (20) for a split one.
                                   --save NAME saves the winner as a profile
  anvil build [--tier ID]          This PC's build tier, community-reported speeds and the
                                   biggest models it can run (JSON)
  anvil mcp [--read-only]          Serve Anvil to an LLM app over MCP (stdio): engines, models, results
                                   and benchmarks. Add it to Claude Code with
                                   `claude mcp add --scope user anvil -- /full/path/to/anvil mcp`;
                                   --read-only leaves out starting benchmarks (docs/MCP-SERVER.md)
  anvil --version                  Print the version
  anvil licenses                   Print Windows and Mac third-party notices

Flags take a value as `--flag value` or `--flag=value`; an unknown flag is an error.
Files live in ~/Anvil (set ANVIL_HOME to move them, or put portable.flag next to the program).";

fn invalid(m: impl Into<String>) -> anvil_core::Error {
    anvil_core::Error::Invalid(m.into())
}

fn print_json(v: &impl serde::Serialize) -> anvil_core::Result<()> {
    println!("{}", serde_json::to_string_pretty(v)?);
    Ok(())
}

/// `--url` as Anvil wants it: the engine's base, so `http://host:port/v1` (what most tools ask
/// for) works too instead of ending in `/v1/v1/...` and a 404, and Magnitude's bare port gets the
/// path its API is under.
fn engine_base(url: &str) -> String {
    anvil_core::engines::magnitude::api_base(url)
}

/// The engine at `url`: one the port scan found at the same endpoint (`localhost` and
/// `127.0.0.1`, a trailing `/v1` or `/` all match), else whatever answers there.
async fn engine_at(found: &[anvil_core::engines::EngineStatus], url: &str) -> Option<anvil_core::engines::EngineStatus> {
    match found.iter().find(|e| anvil_core::engines::runstate::same_endpoint(&e.base_url, url)).cloned() {
        Some(e) => Some(e),
        None => detect::probe_url(&detect::client(std::time::Duration::from_secs(3)), url, None).await.ok().flatten(),
    }
}

/// Where a profile is served when the CLI measures it: the llama.cpp router for a llama.cpp
/// profile without its own server (router switched on), under the profile's router id;
/// otherwise the profile's own port. Err when the router should serve it but does not list it.
pub(crate) fn profile_target(
    p: &anvil_core::profiles::Profile,
    router_on: bool,
    found: &[anvil_core::engines::EngineStatus],
) -> Result<(Option<String>, Option<String>, bool), String> {
    use anvil_core::engines::router;
    if p.engine == EngineKind::LlamaCpp && !p.own_server && router_on {
        let id = router::model_id(&p.name);
        return match found.iter().find(|e| e.kind == EngineKind::LlamaCpp && e.models.iter().any(|m| m.id == id)) {
            Some(e) => Ok((Some(e.base_url.clone()), Some(id), true)),
            None => Err(format!(
                "profile {} runs in the llama.cpp router as {id}, and no running router lists it. Start the router from the app (Profiles, Load), or start a server of your own and pass --url and --model",
                p.name
            )),
        };
    }
    let model = (p.engine == EngineKind::LmStudio).then(|| p.name.clone());
    Ok((p.port.map(|port| format!("http://127.0.0.1:{port}")), model, false))
}

/// Thinking request fields when no profile decides them (the same as the app's).
fn thinking_overrides(t: &str) -> serde_json::Value {
    anvil_core::bench::modes::with_thinking(&serde_json::json!({}), t)
}

/// A progress line. With `--json` it goes to stderr, so stdout holds only the JSON document.
fn say(json: bool, line: std::fmt::Arguments) {
    if json {
        eprintln!("{line}");
    } else {
        println!("{line}");
    }
}

fn gb(b: u64) -> String {
    format!("{:.1} GB", b as f64 / 1e9)
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match run(&args).await {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("error: {e}");
            1
        }
    };
    std::process::exit(code);
}

async fn run(args: &[String]) -> anvil_core::Result<()> {
    // `anvil bench --help` prints the help; it never runs the command.
    if args.iter().any(|a| a == "--help" || a == "-h") || args.first().is_some_and(|a| a == "help") {
        println!("{HELP}");
        return Ok(());
    }
    if args.first().is_some_and(|a| a == "--version" || a == "-V" || a == "version") {
        println!("anvil {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if args.len() == 1 && args[0] == "licenses" {
        use std::io::Write;
        let notices = include_bytes!("../../../docs/licensing/THIRD-PARTY-NOTICES.txt");
        std::io::stdout().lock().write_all(notices)?;
        return Ok(());
    }
    let c = match args::parse(args) {
        Ok(c) => c,
        Err(e) => {
            if e.starts_with("unknown command") {
                println!("{HELP}");
            }
            return Err(invalid(e));
        }
    };
    let json = c.has("json");
    // A health check must not create directories or repair a damaged settings file.
    if c.name == "audit" {
        if !c.positional.is_empty() {
            return Err(invalid("audit takes only --json and --gate"));
        }
        let report = anvil_core::store::audit::audit(&Store::default_root());
        if json {
            print_json(&report)?;
        } else {
            println!("Local data check (read only)");
            for (area, section) in report.sections() {
                if area == "Data folder" && section.issues.is_empty() { continue; }
                println!("{area:<16} {}/{} readable, {} bytes", section.readable, section.files, section.bytes);
                for (issue, count) in &section.issues {
                    println!("  {issue:?}  {count}");
                }
            }
            if report.needs_review() {
                println!("Review flagged records before moving your data. Skips and size limits mean coverage is partial.");
            } else {
                println!("No issues found in the checked records.");
            }
        }
        if c.has("gate") && report.needs_review() {
            return Err(invalid("local data check needs review"));
        }
        return Ok(());
    }
    if c.name == "mcp" {
        if let Some(extra) = c.arg(0) {
            return Err(invalid(format!("mcp takes only --read-only, not {extra}")));
        }
        return anvil_core::tools::serve::serve_stdio(Store::default_root(), c.has("read-only")).await;
    }
    let store = Store::open(Store::default_root())?;
    if c.name == "study" {
        return study::check(&store, &c);
    }
    if c.name == "change" {
        return targets::change(&store, &c);
    }
    if c.name == "targets" {
        return targets::check(&store, &c);
    }
    anvil_core::engines::builds::set_build_folders(&store.settings().unwrap_or_default().llamacpp_build_folders);
    match (!c.name.is_empty()).then_some(c.name.as_str()) {
        Some("hw") => {
            let h = tokio::task::spawn_blocking(hardware::detect).await.unwrap();
            if json {
                return print_json(&h);
            }
            println!("OS     {} {}", h.os, h.os_version.clone().unwrap_or_default());
            println!("CPU    {} ({} cores, {} threads)", h.cpu_brand, h.cpu_cores, h.cpu_threads);
            println!("RAM    {} total, {} available", gb(h.ram_total_bytes), gb(h.ram_available_bytes));
            for g in &h.gpus {
                println!(
                    "GPU    {} {} MiB VRAM{}{}",
                    g.name,
                    g.vram_total_mb,
                    g.vram_used_mb.map(|u| format!(", {u} MiB used")).unwrap_or_default(),
                    g.driver.as_ref().map(|d| format!(", driver {d}")).unwrap_or_default()
                );
            }
            for d in &h.disks {
                println!("Disk   {} {} {} ({} free)", d.mount, d.kind, gb(d.total_bytes), gb(d.available_bytes));
            }
        }
        Some("storage") => storage_cmd(&store, &c).await?,
        Some("engines") => {
            let settings = store.settings()?;
            let found = detect::detect_local(&settings.ports, None).await;
            if json {
                return print_json(&found);
            }
            if found.is_empty() {
                println!("No engine is answering on ports {:?}.", settings.ports);
            }
            for e in found {
                println!(
                    "{:<12} {:<24} {}{}",
                    e.kind.display_name(),
                    e.base_url,
                    e.version.clone().unwrap_or_default(),
                    e.note.as_ref().map(|n| format!("  ({n})")).unwrap_or_default()
                );
                for m in e.models.iter().filter(|m| !m.embedding) {
                    println!(
                        "    {} {}{}",
                        if m.loaded { "*" } else { " " },
                        m.id,
                        m.context_length.map(|c| format!("  ctx {c}")).unwrap_or_default()
                    );
                }
            }
        }
        Some("installed") => {
            if json {
                let all: Vec<_> = EngineKind::ALL
                    .into_iter()
                    .filter(|k| *k != EngineKind::OpenAiCompatible)
                    .map(|k| serde_json::json!({"engine": k, "installation": install::find_installation(k, &store.engines_dir()), "official_url": install::install_plan(k, Os::current()).official_url}))
                    .collect();
                return print_json(&all);
            }
            for k in EngineKind::ALL.into_iter().filter(|k| *k != EngineKind::OpenAiCompatible) {
                let i = install::find_installation(k, &store.engines_dir());
                let p = install::install_plan(k, Os::current());
                match i.path {
                    Some(path) => println!("{:<22} installed  {}", k.display_name(), path),
                    None => println!("{:<22} missing    {}", k.display_name(), p.official_url),
                }
            }
        }
        Some("models") => {
            let mut dirs = scan::default_model_dirs(&store.models_dir());
            dirs.extend(store.settings()?.model_dirs.iter().map(std::path::PathBuf::from));
            if json {
                let files: Vec<_> = dirs.iter().flat_map(|d| scan::scan_dir(d)).filter(|f| !f.mmproj && !f.extra_shard).collect();
                return print_json(&files);
            }
            for d in dirs {
                let files: Vec<_> = scan::scan_dir(&d).into_iter().filter(|f| !f.mmproj && !f.extra_shard).collect();
                if files.is_empty() {
                    continue;
                }
                println!("{}", d.display());
                for f in files {
                    println!("  {:>9}  {}", gb(f.model_size), f.repo.map(|r| format!("{r}/{}", f.file_name)).unwrap_or(f.file_name));
                }
            }
        }
        Some("info") => {
            let path = c.arg(0).ok_or_else(|| invalid("info needs a .gguf path"))?;
            if !std::path::Path::new(path).is_file() {
                return Err(anvil_core::Error::Invalid(format!("{path} is not a file")));
            }
            let info = gguf::read_gguf_header(std::path::Path::new(path))?;
            println!("{}", serde_json::to_string_pretty(&serde_json::json!({
                "name": info.name, "architecture": info.architecture, "layers": info.block_count,
                "trained_context": info.context_length, "kv_heads": info.head_count_kv, "experts": info.expert_count,
            })).unwrap());
            let context: u64 = match c.get("context") {
                Some(s) => s.parse().map_err(|_| invalid(format!("--context must be a number of tokens, not {s}")))?,
                None => 32768,
            };
            let kv = c.get("kv").unwrap_or_else(|| "f16".into());
            let h = tokio::task::spawn_blocking(hardware::detect).await.unwrap();
            let budget = fit::memory_budget(&h, store.settings()?.unified_gpu_share);
            let size = scan::model_bytes(std::path::Path::new(path))?;
            if let Some(l) = fit::attention_layout(&info) {
                println!(
                    "Attention: {} of {} layers keep a KV cache ({}); recurrent state {} per slot",
                    l.kv_layers, l.total_layers, l.source, gb(l.recurrent_state_bytes)
                );
            }
            match fit::input_for_budget(&info, size, context, &kv, &budget, 1) {
                Some(i) => {
                    let e = fit::estimate(&i);
                    println!(
                        "At {context} tokens with a {kv} KV cache: weights {} + KV {} + state {} + overhead = {} -> {:?} ({:.0}% on GPU)",
                        gb(size), gb(e.kv_cache_bytes), gb(e.recurrent_state_bytes), gb(e.total_bytes), e.verdict, e.gpu_fraction * 100.0
                    );
                    for n in &e.notes {
                        println!("  {n}");
                    }
                }
                None => println!("The header lacks what a fit estimate needs (or the KV type is unknown)."),
            }
        }
        Some("suites") => {
            if json {
                return print_json(&suite::suites());
            }
            for s in suite::suites() {
                println!("{:<9} {}", s.id, s.description);
                for sc in &s.scenarios {
                    println!("    {:<12} {} (x{} rounds)", sc.id, sc.description, sc.repeats);
                }
            }
        }
        Some("bench") => {
            let profile = match c.get("profile") {
                Some(name) => Some(store.profiles()?.into_iter().find(|p| p.name == name).ok_or_else(|| invalid(format!("no profile named {name}")))?),
                None => None,
            };
            let settings = store.settings()?;
            let found = detect::detect_local(&settings.ports, None).await;
            // A routed llama.cpp profile is served by the router under its router id, never by
            // whichever model happens to be loaded first.
            let (profile_url, profile_model, routed) = match (&profile, c.get("url")) {
                (Some(p), None) => profile_target(p, settings.llamacpp_router, &found).map_err(invalid)?,
                _ => (None, None, false),
            };
            let url = c.get("url").map(|u| engine_base(&u)).or(profile_url);
            let engine = match &url {
                // A server on a port the settings do not probe is still identified, so the
                // result names its engine and version instead of "OpenAI-compatible server".
                Some(u) => engine_at(&found, u).await,
                None => found.first().cloned(),
            };
            let base_url = url.or_else(|| engine.as_ref().map(|e| e.base_url.clone())).ok_or_else(|| invalid("no running engine found; start one or pass --url"))?;
            let model = c
                .get("model")
                .or(profile_model)
                .or_else(|| {
                    let e = engine.as_ref()?;
                    let chat: Vec<_> = e.models.iter().filter(|m| !m.embedding).collect();
                    chat.iter().find(|m| m.loaded).or(chat.first()).map(|m| m.id.clone())
                })
                .ok_or_else(|| invalid("pass --model (the server lists none)"))?;
            let suite_id = c.get("suite").unwrap_or_else(|| settings.default_suite.clone());
            let suite = suite::suite(&suite_id).ok_or_else(|| invalid(format!("unknown suite {suite_id}")))?;
            let (overrides, thinking) = match &profile {
                Some(p) => (p.request_overrides(), format!("{:?}", p.thinking).to_lowercase()),
                None => {
                    let t = c.get("thinking").unwrap_or_else(|| settings.default_thinking.clone());
                    (thinking_overrides(&t), t)
                }
            };
            say(json, format_args!("Benchmarking {model} at {base_url}, suite {suite_id}, thinking {thinking}"));
            let hw = tokio::task::spawn_blocking(hardware::detect).await.ok().map(|h| h.summary());
            let cfg = RunConfig {
                base_url,
                model,
                api_key: None,
                suite,
                overrides,
                thinking,
                engine: engine.as_ref().map(|e| e.kind).unwrap_or(EngineKind::OpenAiCompatible),
                engine_version: engine.as_ref().and_then(|e| e.version.clone()),
                profile,
                hardware: hw,
                warmup: true,
            };
            let on_progress: Arc<dyn Fn(Progress) + Send + Sync> = Arc::new(move |p| match p {
                Progress::Warmup => say(json, format_args!("  warm-up")),
                Progress::Scenario { index, total, id } => say(json, format_args!("  [{}/{}] {id}", index + 1, total)),
                Progress::Request { done, total, metrics: Some(m), .. } => say(json, format_args!(
                    "      {done}/{total}: ttft {:.2}s, decode {:.1} tok/s, {} tokens",
                    m.ttft_s, m.decode_tps, m.output_tokens
                )),
                Progress::Request { done, total, error: Some(e), .. } => say(json, format_args!("      {done}/{total}: error {e}")),
                _ => {}
            });
            let mut result = runner::run(cfg, Arc::new(AtomicBool::new(false)), on_progress).await?;
            if routed {
                result.validity_notes.push("measured through the shared llama.cpp router, not a dedicated server: other models loaded there can change the numbers".into());
            }
            let path = store.save_result(&result)?;
            if json {
                return print_json(&result);
            }
            println!("\n{}", report::to_markdown(&result));
            println!("Saved {}", path.display());
        }
        Some("results") => {
            let results = store.results()?;
            if json {
                let rows: Vec<_> = results
                    .iter()
                    .map(|r| serde_json::json!({
                        "id": r.id, "created_at": r.created_at, "engine": r.engine, "engine_version": r.engine_version, "model": r.model,
                        "suite": r.suite, "run_type": r.run_type, "thinking": r.effective_thinking(), "validity": r.validity,
                        "repeat_of": r.repeat_of, "thinking_requested": r.thinking,
                        "thinking_observed": r.thinking_observed.as_ref().map(|o| &o.state),
                        "slots": r.engine_state.as_ref().and_then(|s| s.reported_parallel()),
                        "chat_decode_tps": r.scenarios.iter().find(|s| s.id == "chat").map(|s| s.decode_tps.median),
                        "accuracy": r.quality.as_ref().map(|q| q.accuracy), "shared": r.shared.is_some(),
                    }))
                    .collect();
                return print_json(&rows);
            }
            if results.is_empty() {
                println!("No saved results yet. Run `anvil bench` or a benchmark in the app.");
            }
            for r in results {
                let decode = r.scenarios.iter().find(|s| s.id == "chat").map(|s| s.decode_tps.median).unwrap_or(0.0);
                println!("{}  {:<10} {:<9} {:?}  chat decode {:.1} tok/s  {}", r.id, r.engine.display_name(), r.suite, r.validity, decode, r.model);
            }
        }
        Some("capacity") => capacity::check(&store, &c)?,
        Some("report") => replay::report(&store, &c)?,
        Some("repeat") => replay::repeat(&store, &c).await?,
        Some("share") => {
            let id = c.arg(0).ok_or_else(|| invalid("share needs a result id"))?.to_string();
            let key = anvil_core::share::SUBMIT_KEY.ok_or_else(|| {
                anvil_core::Error::Other("this build cannot share results (no submit key); official releases can".into())
            })?;
            let mut settings = store.settings()?;
            if !settings.share_results && !c.has("yes") {
                return Err(anvil_core::Error::Invalid(
                    "sharing is off; turn it on in the app's Settings, or pass --yes to share this one result".into(),
                ));
            }
            let install_id = match settings.install_id.clone() {
                Some(i) => i,
                None => {
                    let i = anvil_core::share::new_install_id();
                    settings.install_id = Some(i.clone());
                    store.save_settings(&settings)?;
                    i
                }
            };
            let result = store
                .results()?
                .into_iter()
                .find(|r| r.id == id)
                .ok_or_else(|| anvil_core::Error::Invalid(format!("no result {id}")))?;
            let sub = anvil_core::share::build_submission(&result, &install_id)?;
            let url = c.get("url").unwrap_or(settings.community_url);
            let out = anvil_core::share::submit(&url, &sub, key).await?;
            println!("{} ({})", out.status, url);
        }
        Some("community") => {
            let url = c.get("url").unwrap_or(store.settings()?.community_url);
            let rows = anvil_core::share::community(&url, c.get("model").as_deref(), 50).await?;
            if json {
                return print_json(&rows);
            }
            for r in rows {
                // v2 rows add a run type, observed thinking, quality accuracy and agent throughput.
                let measure = match r["runType"].as_str().unwrap_or("suite") {
                    "quality" => r["qualityAccuracy"].as_f64().map(|a| format!("quality {:>5.1}%", a * 100.0)),
                    "multi-agent" => r["peakAgentTps"].as_f64().map(|v| format!("agents {v:>7.1} tok/s")),
                    _ => r["chatDecodeTps"].as_f64().map(|v| format!("chat {v:>7.1} tok/s")),
                }
                .unwrap_or_else(|| "n/a".into());
                println!(
                    "{:<36} {:<10} {:<15} thinking {:<7} {:<20}  {}",
                    r["model"].as_str().unwrap_or(""),
                    r["engine"].as_str().unwrap_or(""),
                    r["suite"].as_str().unwrap_or(""),
                    r["thinkingObserved"].as_str().or(r["thinking"].as_str()).unwrap_or(""),
                    measure,
                    r["hardware"]["gpus"].as_array().map(|g| g.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(" + ")).unwrap_or_default()
                );
            }
        }
        Some("preflight") => {
            let r = tokio::task::spawn_blocking(|| anvil_core::preflight::check(&[])).await.unwrap();
            if json {
                return print_json(&r);
            }
            println!("{}", r.summary);
            for f in &r.findings {
                println!(
                    "  [{}] {:<28} cpu {:>5.0}%  ram {:>5.1} GB  vram {}  {}",
                    f.impact,
                    f.name,
                    f.cpu_pct,
                    f.ram_bytes as f64 / 1073741824.0,
                    f.vram_bytes.map(|v| format!("{:>5.1} GB", v as f64 / 1073741824.0)).unwrap_or_else(|| "  n/a".into()),
                    f.reason
                );
            }
        }
        Some("profiles") if c.arg(0) == Some("show") => {
            let name = c.arg(1).ok_or_else(|| invalid("profiles show needs a profile name"))?;
            let p = store.profiles()?.into_iter().find(|p| p.name == name).ok_or_else(|| invalid(format!("no profile named {name}")))?;
            profile_show(&store, &p, &c)?;
        }
        Some("profiles") => {
            if let Some(other) = c.arg(0) {
                return Err(invalid(format!("profiles: unknown subcommand {other} (try `profiles show <name>`)")));
            }
            let profiles = store.profiles()?;
            if json {
                return print_json(&profiles);
            }
            if profiles.is_empty() {
                println!("No profiles yet. Create one on the app's Profiles page.");
            }
            for p in profiles {
                let auto = |v: Option<u64>| v.map(|n| n.to_string()).unwrap_or_else(|| "auto".into());
                println!("{:<24} {:<10} {} (ctx {} x {}, thinking {:?})", p.name, p.engine.display_name(), p.model, auto(p.context), auto(p.parallel.map(u64::from)), p.thinking);
            }
        }
        Some("run") => {
            // Any run type the app offers (quality, tool-check, code-check, multi-agent, thinking-pair, parallel-sweep, suite).
            let run_type = c.arg(0).map(String::from).ok_or_else(|| invalid("run needs a run type"))?;
            let settings = store.settings()?;
            let found = detect::detect_local(&settings.ports, None).await;
            let profile = match c.get("profile") {
                Some(name) => Some(store.profiles()?.into_iter().find(|p| p.name == name).ok_or_else(|| invalid(format!("no profile named {name}")))?),
                None => None,
            };
            let (profile_url, profile_model) = match (&profile, c.get("url")) {
                (Some(p), None) => {
                    let (u, m, _) = profile_target(p, settings.llamacpp_router, &found).map_err(invalid)?;
                    (u, m)
                }
                _ => (None, None),
            };
            let url = c.get("url").map(|u| engine_base(&u)).or(profile_url).ok_or_else(|| invalid("run needs --url (or a --profile with a port)"))?;
            let model = c.get("model").or(profile_model).ok_or_else(|| invalid("run needs --model"))?;
            let engine = engine_at(&found, &url).await;
            let levels = match c.get("levels") {
                Some(s) => Some(s.split(',').map(|x| x.trim().parse::<u32>().map_err(|_| invalid(format!("--levels takes numbers like 1,2,4, not {s}")))).collect::<Result<Vec<u32>, _>>()?),
                None => None,
            };
            let agent_turns = match c.get("turns") {
                Some(t) => Some(t.parse().map_err(|_| invalid(format!("--turns must be a number, not {t}")))?),
                None => None,
            };
            let passes = match c.get("passes") {
                Some(p) => Some(p.parse().map_err(|_| invalid(format!("--passes must be a number, not {p}")))?),
                None => None,
            };
            let req = anvil_core::bench::modes::TypedRequest {
                run_type: run_type.clone(),
                base_url: url,
                model,
                api_key: None,
                engine: engine.as_ref().map(|e| e.kind).unwrap_or(EngineKind::OpenAiCompatible),
                engine_version: engine.as_ref().and_then(|e| e.version.clone()),
                // A profile decides thinking itself; without one, thinking is off unless asked.
                thinking: if profile.is_some() { c.get("thinking") } else { Some(c.get("thinking").unwrap_or_else(|| "off".into())) },
                profile,
                suite: c.get("suite"),
                levels,
                agent_turns,
                passes,
                spend: Default::default(),
                label: c.get("label"),
                gpu_sampling: Some(true),
            };
            say(json, format_args!("Running {run_type} on {} at {}", req.model, req.base_url));
            let hw = tokio::task::spawn_blocking(hardware::detect).await.ok().map(|h| h.summary());
            let on_progress: Arc<dyn Fn(Progress) + Send + Sync> = Arc::new(move |p| match p {
                Progress::Phase { label, .. } => say(json, format_args!("  {label}")),
                Progress::Scenario { index, total, id } => say(json, format_args!("  [{}/{}] {id}", index + 1, total)),
                Progress::Quality { done, total, id, passed, .. } => say(json, format_args!("      {done}/{total} {id}: {}", if passed { "pass" } else { "fail" })),
                Progress::ToolCheck { done, total, id, mode, passed, error } => say(json, format_args!("      {done}/{total} {id} ({mode}): {}", error.map(|e| format!("error {e}")).unwrap_or_else(|| if passed { "pass".into() } else { "fail".into() }))),
                Progress::CodeCheck { done, total, title, solved, seconds, problem, .. } => {
                    say(json, format_args!("      {done}/{total} {title}: {} in {seconds:.0}s{}", if solved { "solved" } else { "not solved" }, problem.map(|p| format!(" ({})", p.replace('\n', " "))).unwrap_or_default()))
                }
                Progress::AgentTurn { agents, agent, turn, turns, latency_s, error } => {
                    say(json, format_args!("      {agents} agents: agent {agent} turn {turn}/{turns} {latency_s:.1}s{}", error.map(|e| format!(" error {e}")).unwrap_or_default()))
                }
                _ => {}
            });
            // Ctrl+C ends the run and still saves what finished, marked as cancelled.
            let cancel = Arc::new(AtomicBool::new(false));
            let stop = cancel.clone();
            tokio::spawn(async move {
                if tokio::signal::ctrl_c().await.is_ok() {
                    eprintln!("Stopping; what finished is saved.");
                    stop.store(true, std::sync::atomic::Ordering::Relaxed);
                }
            });
            let results = anvil_core::bench::modes::run_typed(req, hw, cancel, on_progress).await?;
            for result in &results {
                let path = store.save_result(result)?;
                if !json {
                    println!("\n{}", report::to_markdown(result));
                    println!("Saved {}", path.display());
                }
            }
            if json {
                return print_json(&results);
            }
        }
        Some("tune") => tune_cmd(&store, &c, json).await?,
        Some("build") => {
            // "Your build: what to expect" as JSON: tier, plan, upgrade (docs/BUILDS.md).
            use anvil_core::library::{builds, hub};
            let hw = tokio::task::spawn_blocking(hardware::detect).await.map_err(|e| anvil_core::Error::Other(e.to_string()))?;
            let view = builds::view(&hub::load(&store.root), &builds::bundled(), &hw, c.get("tier").as_deref())
                .ok_or_else(|| anvil_core::Error::Invalid("no build tier matches (or unknown --tier)".into()))?;
            println!("{}", serde_json::to_string_pretty(&view)?);
        }
        None => println!("{HELP}"),
        Some(other) => return Err(invalid(format!("unknown command: {other}"))),
    }
    Ok(())
}

/// `anvil profiles show <name>`: the profile's settings, where it is served and its command.
/// A goal as typed: the Optimizer's names (`coding-agent`) or the short ones (`coding`).
pub(crate) fn parse_goal(s: &str) -> Option<anvil_core::optimize::Goal> {
    use anvil_core::optimize::Goal;
    Some(match s.trim().to_ascii_lowercase().as_str() {
        "chat" => Goal::Chat,
        "coding" | "coding-agent" | "code" => Goal::CodingAgent,
        "subagents" | "agents" => Goal::Subagents,
        "extraction" | "json" => Goal::Extraction,
        "longdocs" | "long-documents" | "documents" => Goal::LongDocuments,
        _ => return None,
    })
}

async fn tune_cmd(store: &Store, c: &Cmd, json: bool) -> anvil_core::Result<()> {
    use anvil_core::tune::{self, driver, host};
    let number = |name: &str| -> anvil_core::Result<Option<u64>> {
        c.get(name).map(|v| v.parse::<u64>().map_err(|_| invalid(format!("--{name} must be a number, not {v}")))).transpose()
    };
    let settings = store.settings()?;
    let profile = match c.get("profile") {
        Some(name) => Some(store.profiles()?.into_iter().find(|p| p.name == name).ok_or_else(|| invalid(format!("no profile named {name}")))?),
        None => None,
    };
    let model_path = match (c.arg(0), &profile) {
        (Some(m), _) => m.to_string(),
        (None, Some(p)) => p.model.clone(),
        (None, None) => return Err(invalid("tune needs a GGUF file (or --profile)")),
    };
    let goal = match c.get("goal") {
        Some(g) => parse_goal(&g).ok_or_else(|| invalid(format!("unknown goal {g}: chat, coding, subagents, extraction or longdocs")))?,
        None => anvil_core::optimize::Goal::Chat,
    };
    let req = tune::TuneRequest {
        goal,
        model_path,
        profile,
        draft_model: c.get("draft"),
        context: number("context")?,
        agents: number("agents")?.map(|n| n as u32),
        max_trials: number("trials")?.map(|n| n as u32),
        minutes: number("minutes")?.map(|n| n as u32),
    };
    let exe = match c.get("server") {
        Some(s) => std::path::PathBuf::from(s),
        None => anvil_core::engines::builds::active_server(&store.engines_dir(), &anvil_core::engines::builds::build_folders())
            .ok_or_else(|| invalid("no llama.cpp build is installed: install one in the app (Engines, llama.cpp) or pass --server PATH"))?,
    };
    let engine_version = anvil_core::engines::builds::list_builds(&store.engines_dir(), &anvil_core::engines::builds::build_folders())
        .into_iter()
        .find(|b| std::path::Path::new(&b.server) == exe)
        .map(|b| b.tag)
        .or_else(|| host::read_version(&exe));
    let hw = tokio::task::spawn_blocking(hardware::detect).await.map_err(|e| anvil_core::Error::Other(e.to_string()))?;
    let exe2 = exe.clone();
    let help = tokio::task::spawn_blocking(move || host::read_help(&exe2)).await.ok().flatten();
    let budget = fit::memory_budget(&hw, settings.unified_gpu_share);
    let (base, facts) = tune::prepare(&req, budget, help.as_ref(), hw.cpu_cores)?;
    let names = anvil_core::engines::flags::LlamaNames::from_help(help.as_ref());
    if !json {
        println!("Tuning {} for {} with {}", anvil_core::bench::runner::public_model_id(&base.model), goal.label().to_lowercase(), exe.display());
        println!("Starting point: {}", tune::Settings::from_profile(&base).describe());
        let line = anvil_core::engines::model_ops::command_line(&exe.to_string_lossy(), &anvil_core::engines::model_ops::spawn_argv_with(&base, None, names)?);
        println!("Each trial starts a command like this one (on a free port) and stops it after a short probe:\n  {line}\nCtrl+C stops the tune.\n");
    }
    let job = driver::TuneJob {
        goal,
        base,
        facts,
        max_trials: req.max_trials.unwrap_or(tune::DEFAULT_MAX_TRIALS),
        budget: std::time::Duration::from_secs(u64::from(req.minutes.unwrap_or(20)) * 60),
        engine_version: engine_version.clone(),
        hardware: Some(hw.summary()),
    };
    let runner = host::ProcessHost { exe, names, goal, engine_version, hardware: Some(hw.summary()), gpu_sampling: true };
    let cancel = Arc::new(AtomicBool::new(false));
    let c2 = cancel.clone();
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            c2.store(true, std::sync::atomic::Ordering::Relaxed);
        }
    });
    let on_progress: Arc<dyn Fn(driver::TuneProgress) + Send + Sync> = Arc::new(move |p| {
        if json {
            return;
        }
        match p {
            driver::TuneProgress::Starting { candidate } => println!("[{}] {}: {}", candidate.index, candidate.axis.label(), candidate.description),
            driver::TuneProgress::Finished { trial, .. } => match &trial.measures {
                Some(m) if trial.status == tune::TrialStatus::Ok => {
                    println!(
                    "      {:.1} tok/s decode, {:.0} tok/s prompt{}{}, load {:.0}s{}",
                    m.decode_tps,
                    m.prompt_tps,
                    m.parallel_tps.map(|p| format!(", {p:.1} tok/s x4")).unwrap_or_default(),
                    m.draft_acceptance.map(|a| format!(", {:.0}% drafts accepted", a * 100.0)).unwrap_or_default(),
                    m.load_s,
                    if trial.kept { "  <- best so far" } else { "" }
                    );
                    if let Some(msg) = &trial.message {
                        println!("      {msg}");
                    }
                }
                _ => println!("      {:?}{}", trial.status, trial.message.as_deref().map(|m| format!(": {m}")).unwrap_or_default()),
            },
        }
    });
    let report = driver::run(job, &runner, cancel, on_progress).await;
    let path = store.save_tune(&report)?;
    if let Some(name) = c.get("save") {
        let mut p = report.profile.clone();
        p.name = name.clone();
        store.save_profile(&p)?;
        if !json {
            println!("Saved profile {name}");
        }
    }
    if json {
        return print_json(&report);
    }
    let o = &report.outcome;
    println!();
    if o.improved {
        println!("Best: {} ({:.2}x the starting point)", o.best.describe(), o.speedup.unwrap_or(1.0));
    } else {
        println!("Keep the starting point: {}", o.best.describe());
    }
    if let Some(n) = &o.note {
        println!("Note: {n}");
    }
    if o.best.kv.is_some() && report.trials.first().is_some_and(|t| t.settings.kv != o.best.kv) {
        println!("The KV cache is quantized: run `anvil run quality` on the saved profile to check answers stay good.");
    }
    println!("{} trials in {:.1} minutes. Saved {}", report.trials.len(), report.minutes, path.display());
    Ok(())
}

fn profile_show(store: &Store, p: &anvil_core::profiles::Profile, c: &Cmd) -> anvil_core::Result<()> {
    use anvil_core::engines::router;
    if c.has("toml") {
        print!("{}", p.to_toml()?);
        return Ok(());
    }
    let program = install::find_installation(p.engine, &store.engines_dir()).path.unwrap_or_else(|| anvil_core::profiles::default_program(p.engine).to_string());
    let preview = p.command_preview(&program, None);
    if c.has("cmd") {
        println!("{}", preview.line);
        return Ok(());
    }
    let routed = p.engine == EngineKind::LlamaCpp && !p.own_server && store.settings()?.llamacpp_router;
    let router_id = routed.then(|| router::model_id(&p.name));
    if c.has("json") {
        return print_json(&serde_json::json!({"profile": p, "router_id": router_id, "command": preview}));
    }
    let auto = |v: Option<u64>| v.map(|n| n.to_string()).unwrap_or_else(|| "auto".into());
    println!("{} ({})", p.name, p.engine.display_name());
    println!("  model     {}", p.model);
    println!("  context   {}  slots {}  thinking {:?}", auto(p.context), auto(p.parallel.map(u64::from)), p.thinking);
    match &router_id {
        Some(id) => println!("  served    in the llama.cpp router as {id}"),
        None => println!("  served    on its own server{}", p.port.map(|n| format!(", port {n}")).unwrap_or_default()),
    }
    println!("  command   {}", preview.line);
    for w in &preview.warnings {
        println!("  note      {w}");
    }
    Ok(())
}

async fn storage_cmd(store: &Store, c: &Cmd) -> anvil_core::Result<()> {
    use anvil_core::storage::{self, service, speed};
    let settings = store.settings()?;
    let mut dirs = scan::default_model_dirs(&store.models_dir());
    dirs.extend(settings.model_dirs.iter().map(std::path::PathBuf::from).filter(|p| p.is_dir()));
    dirs.sort();
    dirs.dedup();
    let files: Vec<_> = dirs.iter().flat_map(|d| scan::scan_dir(d)).collect();
    let drives = tokio::task::spawn_blocking(storage::detect).await.unwrap();
    let hist_path = store.root.join("storage-speed.json");
    let mut hist = speed::load_history(&hist_path);
    for (flag_name, kind) in [("read", speed::SpeedKind::Read), ("write", speed::SpeedKind::Write)] {
        if let Some(id) = c.get(flag_name) {
            let d = drives
                .iter()
                .find(|d| d.id == id || d.volumes.iter().any(|v| storage::same_mount(&v.mount, &id) || v.mount.trim_end_matches(['\\', ':']).eq_ignore_ascii_case(id.trim_end_matches(':'))))
                .ok_or_else(|| anvil_core::Error::Invalid(format!("no drive {id}")))?
                .clone();
            let (f, home, yes) = (files.clone(), store.root.clone(), c.has("yes"));
            let results = tokio::task::spawn_blocking(move || service::speed_test(&d, kind, &f, &home, yes)).await.unwrap()?;
            for r in results {
                println!("{:<6} {:?} {:.0} MB/s ({} in {:.2} s, {}, cache {})", r.mount, r.kind, r.mb_per_s, gb(r.bytes), r.seconds, r.source, if r.cache_bypassed { "bypassed" } else { "NOT bypassed" });
                hist = speed::merge(hist, r);
            }
            speed::save_history(&hist_path, &hist)?;
        }
    }
    let hw = tokio::task::spawn_blocking(hardware::detect).await.unwrap();
    let (vram, ram) = hw.fit_budget();
    let view = service::overview(drives, hist, &store.models_dir(), &files, vram, ram);
    if c.has("json") {
        return print_json(&view);
    }
    for d in &view.drives {
        let mounts: Vec<&str> = d.volumes.iter().map(|v| v.mount.as_str()).collect();
        let link = d
            .link
            .map(|l| format!("PCIe {}.0 x{} (max {}.0 x{})", l.current_gen.unwrap_or(0), l.current_width.unwrap_or(0), l.max_gen.unwrap_or(0), l.max_width.unwrap_or(0)))
            .unwrap_or_default();
        println!("{:<6} {:<10} {:<22} {:?}/{:?} {} {} free {}", d.id, mounts.join(" "), d.model, d.bus, d.media, gb(d.size_bytes), gb(d.free_bytes()), link);
        println!("       {}", d.attachment_basis);
        if !d.shares_uplink_with.is_empty() {
            println!("       shares the uplink with: {}", d.shares_uplink_with.join(", "));
        }
    }
    println!();
    for a in &view.advice.advice {
        println!("[{:?}] {}\n       {}", a.level, a.title, a.detail);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use anvil_core::engines::{EngineModel, EngineStatus};
    use anvil_core::profiles::Profile;

    fn engine(kind: EngineKind, url: &str, ids: &[&str]) -> EngineStatus {
        EngineStatus {
            kind,
            base_url: url.into(),
            running: true,
            version: None,
            models: ids.iter().map(|id| EngineModel { id: (*id).into(), loaded: true, context_length: None, quantization: None, embedding: false, ..Default::default() }).collect(),
            note: None,
        }
    }

    fn profile(toml: &str) -> Profile {
        Profile::from_toml(toml).unwrap()
    }

    #[test]
    fn a_url_with_v1_is_the_same_engine() {
        assert_eq!(engine_base("http://127.0.0.1:8095/v1"), "http://127.0.0.1:8095");
        assert_eq!(engine_base("http://127.0.0.1:8095/v1/"), "http://127.0.0.1:8095");
        assert_eq!(engine_base("http://127.0.0.1:8095"), "http://127.0.0.1:8095");
    }

    #[test]
    fn a_routed_profile_is_measured_under_its_router_id_never_the_first_loaded_model() {
        let p = profile("name='Qwen 3: 32K'\nengine='llamacpp'\nmodel='q.gguf'\n");
        let id = anvil_core::engines::router::model_id(&p.name);
        // The router serves another profile first; the CLI still picks this one.
        let found = [engine(EngineKind::LmStudio, "http://127.0.0.1:1234", &["other"]), engine(EngineKind::LlamaCpp, "http://127.0.0.1:9931", &["gemma-4k", &id])];
        assert_eq!(profile_target(&p, true, &found), Ok((Some("http://127.0.0.1:9931".into()), Some(id.clone()), true)));
        // No router lists it: a clear error, not a run of some other model.
        let err = profile_target(&p, true, &found[..1]).unwrap_err();
        assert!(err.contains(&id) && err.contains("--url"), "{err}");
        // Router off, or a profile with its own server: its own port.
        let own = profile("name='q'\nengine='llamacpp'\nmodel='q.gguf'\nport=8085\nown_server=true\n");
        assert_eq!(profile_target(&own, true, &found), Ok((Some("http://127.0.0.1:8085".into()), None, false)));
        assert_eq!(profile_target(&p, false, &found), Ok((None, None, false)));
        // LM Studio profiles name their model by the profile name, as before.
        let lm = profile("name='qwen-lm'\nengine='lmstudio'\nmodel='qwen'\n");
        assert_eq!(profile_target(&lm, true, &found).unwrap().1.as_deref(), Some("qwen-lm"));
    }

    #[test]
    fn tune_goals_take_short_and_long_names() {
        use anvil_core::optimize::Goal;
        assert_eq!(parse_goal("coding"), Some(Goal::CodingAgent));
        assert_eq!(parse_goal("long-documents"), Some(Goal::LongDocuments));
        assert_eq!(parse_goal("Chat"), Some(Goal::Chat));
        assert_eq!(parse_goal("speed"), None);
        let c = crate::args::parse(&["tune".into(), "m.gguf".into(), "--goal".into(), "coding".into(), "--minutes=10".into(), "--save".into(), "fast".into()]).unwrap();
        assert_eq!((c.arg(0), c.get("goal").as_deref(), c.get("minutes").as_deref(), c.get("save").as_deref()), (Some("m.gguf"), Some("coding"), Some("10"), Some("fast")));
        assert!(crate::args::parse(&["tune".into(), "--fast".into()]).is_err());
    }

    #[test]
    fn no_profile_thinking_matches_the_app() {
        for t in ["off", "on", "default"] {
            assert_eq!(thinking_overrides(t), anvil_core::bench::modes::with_thinking(&serde_json::json!({}), t));
        }
        assert_eq!(thinking_overrides("off")["chat_template_kwargs"]["enable_thinking"], false);
    }
}
