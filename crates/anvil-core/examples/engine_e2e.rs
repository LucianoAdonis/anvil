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
//! ```
//!
//! `<engine>` is the id the app uses (`koboldcpp`, `llamafile`, `llamaswap`, `ollama`, ...).
//! `launch` builds the command exactly as the app's `engines_run::start` does and starts it
//! detached, writing its console to `[log]`; it prints the PID so the caller can stop it.

use std::process::{Command, Stdio};

use anvil_core::engines::identify::PROBE_PATHS;
use anvil_core::engines::install::{self, Os};
use anvil_core::engines::{detect, launch, release_install, versions, EngineKind};
use anvil_core::hardware;
use anvil_core::profiles::{GpuLayers, Profile, Thinking};
use anvil_core::store::Store;

fn kind(s: &str) -> EngineKind {
    serde_json::from_value(serde_json::Value::String(s.to_string())).unwrap_or_else(|_| panic!("unknown engine id {s}"))
}

/// The quick-launch profile the app builds (`commands::engine_launch`), with the fields the
/// harness can set.
fn quick_profile(engine: EngineKind, model: &str, port: u16, gpu: Option<&str>, ctx: Option<u64>) -> Profile {
    Profile {
        name: format!("{}-quick", serde_json::to_value(engine).unwrap().as_str().unwrap()),
        engine,
        model: model.to_string(),
        context: ctx.unwrap_or(8192),
        parallel: 1,
        gpu_layers: match gpu {
            Some("max") | None => GpuLayers::Max,
            Some("0") | Some("off") => GpuLayers::Off,
            Some(n) => GpuLayers::Count(n.parse().expect("gpu_layers: max, off or a number")),
        },
        kv_cache: None,
        flash_attention: None,
        thinking: Thinking::Off,
        port: Some(port),
        temperature: None,
        extra: Default::default(),
        args: Default::default(),
        env: Default::default(),
    }
}

/// The program arguments `engines_run::start` would use.
fn start_args(p: &Profile) -> anvil_core::Result<(Vec<String>, Vec<String>)> {
    Ok(match p.engine {
        EngineKind::LlamaCpp => (p.llama_server_args(&p.model), vec![]),
        EngineKind::Ollama => (vec!["serve".into()], vec![]),
        k if launch::uses_launch_args(k) => {
            let la = launch::launch_args(k, p, &p.model)?;
            (la.command_line(), la.not_applied)
        }
        other => return Err(anvil_core::Error::Invalid(format!("{} cannot be launched by Anvil", other.display_name()))),
    })
}

#[tokio::main]
async fn main() -> anvil_core::Result<()> {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let arg = |i: usize| a.get(i).cloned().unwrap_or_default();
    let store = Store::open(Store::default_root())?;
    let dir = store.engines_dir();
    match a.first().map(String::as_str) {
        Some("plan") => println!("{}", serde_json::to_string_pretty(&install::install_plan(kind(&arg(1)), Os::current()))?),
        Some("find") => println!("{}", serde_json::to_string_pretty(&install::find_installation(kind(&arg(1)), &dir))?),
        Some("install") => {
            let k = kind(&arg(1));
            let plan = install::install_plan(k, Os::current());
            if plan.release.is_some() {
                let hw = tokio::task::spawn_blocking(hardware::detect).await.unwrap();
                let tag = release_install::install_release(&dir, k, Os::current(), hw.primary_gpu_vendor(), std::env::consts::ARCH, |m| println!("  {m}")).await?;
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
            let inst = install::find_installation(k, &dir);
            let exe = inst.path.ok_or_else(|| anvil_core::Error::Invalid("not installed".into()))?;
            if k == EngineKind::MlxLm {
                // mlx_lm.server has no --version: ask the install's own Python, as the app does.
                let python = anvil_core::engines::mlx::read_shebang(std::path::Path::new(&exe))
                    .ok_or_else(|| anvil_core::Error::Invalid("cannot read the mlx_lm.server script's Python".into()))?;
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
            let k = kind(&arg(1));
            let port: u16 = arg(3).parse().expect("port");
            let p = quick_profile(k, &arg(2), port, a.get(4).map(String::as_str), a.get(5).and_then(|c| c.parse().ok()));
            let inst = install::find_installation(k, &dir);
            let exe = inst.path.ok_or_else(|| anvil_core::Error::Invalid(format!("{} is not installed", k.display_name())))?;
            let (args, not_applied) = start_args(&p)?;
            println!("$ {} {}", exe, args.join(" "));
            for n in not_applied {
                println!("[anvil] not applied: {n}");
            }
            let log = a.get(6).cloned().unwrap_or_else(|| format!("{}.log", p.name));
            let f = std::fs::File::create(&log)?;
            // `engines_run::start` gives `ollama serve` its port through OLLAMA_HOST.
            let env = if k == EngineKind::Ollama { launch::ollama_env(&p) } else { p.env.clone() };
            for (key, val) in &env {
                println!("env {key}={val}");
            }
            let mut cmd = Command::new(&exe);
            cmd.args(&args).envs(&env).stdin(Stdio::null()).stdout(f.try_clone()?).stderr(f);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                // CREATE_NO_WINDOW | DETACHED_PROCESS-free: same flag as the app.
                cmd.creation_flags(0x0800_0000);
            }
            let child = cmd.spawn()?;
            println!("pid {}", child.id());
        }
        Some("stop") => {
            // What `engines_run::stop` does: kill the process tree, then (KoboldCpp) remove the
            // unpacked copy its one-file build leaves in the temp folder.
            let k = kind(&arg(1));
            let pid: u32 = arg(2).parse().expect("pid");
            let st = if cfg!(windows) {
                Command::new("taskkill").args(["/T", "/F", "/PID", &pid.to_string()]).output()?
            } else {
                Command::new("kill").args(["-TERM", &pid.to_string()]).output()?
            };
            println!("{}", String::from_utf8_lossy(&st.stdout).trim());
            if k == EngineKind::KoboldCpp {
                std::thread::sleep(std::time::Duration::from_millis(500));
                let temp = std::env::temp_dir();
                let names: Vec<String> = std::fs::read_dir(&temp)?.flatten().filter_map(|e| e.file_name().into_string().ok()).collect();
                for n in launch::pyinstaller_leftovers(&names, pid) {
                    let r = std::fs::remove_dir_all(temp.join(&n));
                    println!("removed {n}: {r:?}");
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
            let client = detect::client(std::time::Duration::from_secs(3));
            let s = detect::probe_url(&client, &arg(1), None).await?;
            println!("{}", serde_json::to_string_pretty(&s)?);
        }
        Some("dump") => {
            let client = detect::client(std::time::Duration::from_secs(5));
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
