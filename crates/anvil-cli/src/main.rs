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

const HELP: &str = "anvil: manage local LLM engines and models, and benchmark them

USAGE:
  anvil hw                         Show CPU, memory, GPUs and disks
  anvil storage [--read DISK] [--write DISK [--yes]] [--json]
                                   Drives, PCIe links, CPU or chipset lanes, and where to keep models;
                                   --read times a model file on DISK (read-only), --write writes
                                   and deletes a 1 GiB temporary file (--yes needed on a hard drive)
  anvil engines                    Find running engines on local ports
  anvil installed                  Show which engines are installed, and how to install the rest
  anvil versions [ENGINE] [--use ID]
                                   Engine versions kept side by side (llamacpp, koboldcpp,
                                   llamafile, llama-swap), the active one and the profiles pinned
                                   to each; --use makes ID the version Anvil launches (rollback)
  anvil models                     List GGUF files in the library and engine folders
  anvil info <file.gguf> [--context N] [--kv q8_0]
                                   Read a GGUF header and estimate whether it fits
  anvil suites                     List the standard benchmark suites
  anvil bench [--url URL] [--model ID] [--suite quick|standard|deep] [--thinking off|on|default]
              [--profile NAME]     Run a suite and save the result
  anvil results                    List saved results
  anvil report <id> [--vs <id>]    Print a result (or a comparison) as Markdown
  anvil preflight                  Show running programs that would skew a benchmark
  anvil profiles                   List profiles
  anvil share <id> [--url URL] [--yes]
                                   Share a result with the community server (opt-in)
  anvil community [--model ID] [--url URL]
                                   List results others shared
  anvil run <quality|multi-agent|thinking-pair|parallel-sweep|suite> --url URL --model ID
            [--thinking off|on|default] [--suite S] [--levels 1,2,4] [--turns N] [--label L]
                                   Run any of the app's run types and save the result
  anvil build [--tier ID]          This PC's build tier, community-reported speeds and the
                                   biggest models it can run (JSON)

Files live in ~/Anvil (set ANVIL_HOME to move them, or put portable.flag next to the program).";

fn flag(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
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
    let store = Store::open(Store::default_root())?;
    match args.first().map(String::as_str) {
        Some("hw") => {
            let h = tokio::task::spawn_blocking(hardware::detect).await.unwrap();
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
        Some("storage") => storage_cmd(&store, args).await?,
        Some("engines") => {
            let settings = store.settings()?;
            let found = detect::detect_local(&settings.ports, None).await;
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
            for k in EngineKind::ALL.into_iter().filter(|k| *k != EngineKind::OpenAiCompatible) {
                let i = install::find_installation(k, &store.engines_dir());
                let p = install::install_plan(k, Os::current());
                match i.path {
                    Some(path) => println!("{:<22} installed  {}", k.display_name(), path),
                    None => println!("{:<22} missing    {}", k.display_name(), p.official_url),
                }
            }
        }
        Some("versions") => {
            use anvil_core::engines::builds;
            let dir = store.engines_dir();
            let kinds: Vec<EngineKind> = match args.get(1).filter(|a| !a.starts_with("--")) {
                Some(name) => {
                    let k: EngineKind = serde_json::from_value(serde_json::Value::String(name.clone()))
                        .map_err(|_| anvil_core::Error::Invalid(format!("unknown engine '{name}'")))?;
                    builds::layout(k).ok_or_else(|| anvil_core::Error::Invalid(format!("Anvil does not keep versions of {}", k.display_name())))?;
                    vec![k]
                }
                None => builds::KEPT_KINDS.to_vec(),
            };
            if let Some(id) = flag(args, "--use") {
                let [k] = kinds[..] else {
                    return Err(anvil_core::Error::Invalid("name the engine: anvil versions <engine> --use <id>".into()));
                };
                let b = builds::set_active(&dir, k, &builds::default_external_roots(k), &id)?;
                println!("{} {} is now the version Anvil launches ({}). Restart running engines to use it.", k.display_name(), b.tag, b.server);
                return Ok(());
            }
            let profiles = store.profiles().unwrap_or_default();
            for k in kinds {
                let list = builds::list_builds(&dir, k, &builds::default_external_roots(k));
                if list.is_empty() {
                    continue;
                }
                println!("{}", k.display_name());
                for b in list {
                    let pinned: Vec<&str> = profiles
                        .iter()
                        .filter(|p| p.engine == k && p.engine_build.as_deref().map(str::trim).is_some_and(|id| id == b.id || id == b.tag))
                        .map(|p| p.name.as_str())
                        .collect();
                    println!(
                        "  {} {:<14} {:<9} {}{}",
                        if b.active { "*" } else { " " },
                        b.tag,
                        if b.managed { "anvil" } else { "external" },
                        b.dir,
                        if pinned.is_empty() { String::new() } else { format!("  pinned by {}", pinned.join(", ")) }
                    );
                }
            }
        }
        Some("models") => {
            let mut dirs = scan::default_model_dirs(&store.models_dir());
            dirs.extend(store.settings()?.model_dirs.iter().map(std::path::PathBuf::from));
            for d in dirs {
                let files: Vec<_> = scan::scan_dir(&d).into_iter().filter(|f| !f.mmproj && !f.extra_shard).collect();
                if files.is_empty() {
                    continue;
                }
                println!("{}", d.display());
                for f in files {
                    println!("  {:>9}  {}", gb(f.size), f.repo.map(|r| format!("{r}/{}", f.file_name)).unwrap_or(f.file_name));
                }
            }
        }
        Some("info") => {
            let path = args.get(1).ok_or_else(|| anvil_core::Error::Invalid("info needs a .gguf path".into()))?;
            let info = gguf::read_gguf_header(std::path::Path::new(path))?;
            println!("{}", serde_json::to_string_pretty(&serde_json::json!({
                "name": info.name, "architecture": info.architecture, "layers": info.block_count,
                "trained_context": info.context_length, "kv_heads": info.head_count_kv, "experts": info.expert_count,
            })).unwrap());
            let context: u64 = flag(args, "--context").and_then(|s| s.parse().ok()).unwrap_or(32768);
            let kv = flag(args, "--kv").unwrap_or_else(|| "f16".into());
            let h = tokio::task::spawn_blocking(hardware::detect).await.unwrap();
            let budget = fit::memory_budget(&h, store.settings()?.unified_gpu_share);
            let size = std::fs::metadata(path)?.len();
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
            for s in suite::suites() {
                println!("{:<9} {}", s.id, s.description);
                for sc in &s.scenarios {
                    println!("    {:<12} {} (x{} rounds)", sc.id, sc.description, sc.repeats);
                }
            }
        }
        Some("bench") => {
            let profile = match flag(args, "--profile") {
                Some(name) => Some(
                    store
                        .profiles()?
                        .into_iter()
                        .find(|p| p.name == name)
                        .ok_or_else(|| anvil_core::Error::Invalid(format!("no profile named {name}")))?,
                ),
                None => None,
            };
            let settings = store.settings()?;
            let found = detect::detect_local(&settings.ports, None).await;
            let url = flag(args, "--url").or_else(|| profile.as_ref().and_then(|p| p.port.map(|port| format!("http://127.0.0.1:{port}"))));
            let engine = match &url {
                // A server on a port the settings do not probe is still identified, so the
                // result names its engine and version instead of "OpenAI-compatible server".
                Some(u) => match found.iter().find(|e| anvil_core::engines::runstate::same_endpoint(&e.base_url, u)).cloned() {
                    Some(e) => Some(e),
                    None => detect::probe_url(&detect::client(std::time::Duration::from_secs(3)), u, None).await.ok().flatten(),
                },
                None => found.first().cloned(),
            };
            let base_url = url.or_else(|| engine.as_ref().map(|e| e.base_url.clone())).ok_or_else(|| {
                anvil_core::Error::Invalid("no running engine found; start one or pass --url".into())
            })?;
            let model = flag(args, "--model")
                .or_else(|| profile.as_ref().map(|p| p.name.clone()).filter(|_| profile.as_ref().is_some_and(|p| p.engine == EngineKind::LmStudio)))
                .or_else(|| {
                    let e = engine.as_ref()?;
                    let chat: Vec<_> = e.models.iter().filter(|m| !m.embedding).collect();
                    chat.iter().find(|m| m.loaded).or(chat.first()).map(|m| m.id.clone())
                })
                .ok_or_else(|| anvil_core::Error::Invalid("pass --model (the server lists none)".into()))?;
            let suite_id = flag(args, "--suite").unwrap_or_else(|| settings.default_suite.clone());
            let suite = suite::suite(&suite_id).ok_or_else(|| anvil_core::Error::Invalid(format!("unknown suite {suite_id}")))?;
            let (overrides, thinking) = match &profile {
                Some(p) => (p.request_overrides(), format!("{:?}", p.thinking).to_lowercase()),
                None => {
                    let t = flag(args, "--thinking").unwrap_or_else(|| settings.default_thinking.clone());
                    let v = match t.as_str() {
                        "off" => serde_json::json!({"reasoning_effort":"none","chat_template_kwargs":{"enable_thinking":false}}),
                        "on" => serde_json::json!({"chat_template_kwargs":{"enable_thinking":true}}),
                        _ => serde_json::json!({}),
                    };
                    (v, t)
                }
            };
            println!("Benchmarking {model} at {base_url}, suite {suite_id}, thinking {thinking}");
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
            let on_progress: Arc<dyn Fn(Progress) + Send + Sync> = Arc::new(|p| match p {
                Progress::Warmup => println!("  warm-up"),
                Progress::Scenario { index, total, id } => println!("  [{}/{}] {id}", index + 1, total),
                Progress::Request { done, total, metrics: Some(m), .. } => println!(
                    "      {done}/{total}: ttft {:.2}s, decode {:.1} tok/s, {} tokens",
                    m.ttft_s, m.decode_tps, m.output_tokens
                ),
                Progress::Request { done, total, error: Some(e), .. } => println!("      {done}/{total}: error {e}"),
                _ => {}
            });
            let result = runner::run(cfg, Arc::new(AtomicBool::new(false)), on_progress).await?;
            let path = store.save_result(&result)?;
            println!("\n{}", report::to_markdown(&result));
            println!("Saved {}", path.display());
        }
        Some("results") => {
            for r in store.results()? {
                let decode = r.scenarios.iter().find(|s| s.id == "chat").map(|s| s.decode_tps.median).unwrap_or(0.0);
                println!("{}  {:<10} {:<9} {:?}  chat decode {:.1} tok/s  {}", r.id, r.engine.display_name(), r.suite, r.validity, decode, r.model);
            }
        }
        Some("report") => {
            let id = args.get(1).ok_or_else(|| anvil_core::Error::Invalid("report needs a result id".into()))?;
            let all = store.results()?;
            let find = |x: &str| all.iter().find(|r| r.id == x).ok_or_else(|| anvil_core::Error::Invalid(format!("no result {x}")));
            match flag(args, "--vs") {
                Some(b) => println!("{}", report::compare_markdown(find(id)?, find(&b)?)),
                None => println!("{}", report::to_markdown(find(id)?)),
            }
        }
        Some("share") => {
            let id = args.get(1).ok_or_else(|| anvil_core::Error::Invalid("share needs a result id".into()))?;
            let key = anvil_core::share::SUBMIT_KEY.ok_or_else(|| {
                anvil_core::Error::Other("this build cannot share results (no submit key); official releases can".into())
            })?;
            let mut settings = store.settings()?;
            if !settings.share_results && !args.iter().any(|a| a == "--yes") {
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
                .find(|r| &r.id == id)
                .ok_or_else(|| anvil_core::Error::Invalid(format!("no result {id}")))?;
            let sub = anvil_core::share::build_submission(&result, &install_id)?;
            let url = flag(args, "--url").unwrap_or(settings.community_url);
            let out = anvil_core::share::submit(&url, &sub, key).await?;
            println!("{} ({})", out.status, url);
        }
        Some("community") => {
            let url = flag(args, "--url").unwrap_or(store.settings()?.community_url);
            for r in anvil_core::share::community(&url, flag(args, "--model").as_deref(), 50).await? {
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
        Some("profiles") => {
            for p in store.profiles()? {
                println!("{:<24} {:<10} {} (ctx {} x {}, thinking {:?})", p.name, p.engine.display_name(), p.model, p.context, p.parallel, p.thinking);
            }
        }
        Some("run") => {
            // Any run type the app offers (quality, multi-agent, thinking-pair, parallel-sweep, suite).
            let run_type = args.get(1).cloned().ok_or_else(|| anvil_core::Error::Invalid("run needs a run type".into()))?;
            let url = flag(args, "--url").ok_or_else(|| anvil_core::Error::Invalid("run needs --url".into()))?;
            let model = flag(args, "--model").ok_or_else(|| anvil_core::Error::Invalid("run needs --model".into()))?;
            let settings = store.settings()?;
            let found = detect::detect_local(&settings.ports, None).await;
            let engine = found.iter().find(|e| e.base_url == url.trim_end_matches('/')).cloned();
            let levels = flag(args, "--levels").map(|s| s.split(',').filter_map(|x| x.trim().parse().ok()).collect::<Vec<u32>>());
            let req = anvil_core::bench::modes::TypedRequest {
                run_type: run_type.clone(),
                base_url: url,
                model,
                api_key: None,
                engine: engine.as_ref().map(|e| e.kind).unwrap_or(EngineKind::OpenAiCompatible),
                engine_version: engine.as_ref().and_then(|e| e.version.clone()),
                profile: None,
                thinking: Some(flag(args, "--thinking").unwrap_or_else(|| "off".into())),
                suite: flag(args, "--suite"),
                levels,
                agent_turns: flag(args, "--turns").and_then(|t| t.parse().ok()),
                label: flag(args, "--label"),
                gpu_sampling: Some(true),
            };
            println!("Running {run_type} on {} at {}", req.model, req.base_url);
            let hw = tokio::task::spawn_blocking(hardware::detect).await.ok().map(|h| h.summary());
            let on_progress: Arc<dyn Fn(Progress) + Send + Sync> = Arc::new(|p| match p {
                Progress::Phase { label, .. } => println!("  {label}"),
                Progress::Scenario { index, total, id } => println!("  [{}/{}] {id}", index + 1, total),
                Progress::Quality { done, total, id, passed, .. } => println!("      {done}/{total} {id}: {}", if passed { "pass" } else { "fail" }),
                Progress::AgentTurn { agents, agent, turn, turns, latency_s, error } => {
                    println!("      {agents} agents: agent {agent} turn {turn}/{turns} {latency_s:.1}s{}", error.map(|e| format!(" error {e}")).unwrap_or_default())
                }
                _ => {}
            });
            for result in anvil_core::bench::modes::run_typed(req, hw, Arc::new(AtomicBool::new(false)), on_progress).await? {
                let path = store.save_result(&result)?;
                println!("\n{}", report::to_markdown(&result));
                println!("Saved {}", path.display());
            }
        }
        Some("build") => {
            // "Your build: what to expect" as JSON: tier, plan, upgrade (docs/BUILDS.md).
            use anvil_core::library::{builds, hub};
            let hw = tokio::task::spawn_blocking(hardware::detect).await.map_err(|e| anvil_core::Error::Other(e.to_string()))?;
            let view = builds::view(&hub::load(&store.root), &builds::bundled(), &hw, flag(args, "--tier").as_deref())
                .ok_or_else(|| anvil_core::Error::Invalid("no build tier matches (or unknown --tier)".into()))?;
            println!("{}", serde_json::to_string_pretty(&view)?);
        }
        _ => println!("{HELP}"),
    }
    Ok(())
}

async fn storage_cmd(store: &Store, args: &[String]) -> anvil_core::Result<()> {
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
    for (flag_name, kind) in [("--read", speed::SpeedKind::Read), ("--write", speed::SpeedKind::Write)] {
        if let Some(id) = flag(args, flag_name) {
            let d = drives
                .iter()
                .find(|d| d.id == id || d.volumes.iter().any(|v| storage::same_mount(&v.mount, &id) || v.mount.trim_end_matches(['\\', ':']).eq_ignore_ascii_case(id.trim_end_matches(':'))))
                .ok_or_else(|| anvil_core::Error::Invalid(format!("no drive {id}")))?
                .clone();
            let (f, home, yes) = (files.clone(), store.root.clone(), args.iter().any(|a| a == "--yes"));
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
    if args.iter().any(|a| a == "--json") {
        println!("{}", serde_json::to_string_pretty(&view)?);
        return Ok(());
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
