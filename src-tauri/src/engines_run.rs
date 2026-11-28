//! Engines Anvil starts itself: tracked so they can be stopped (and are stopped on exit), with
//! their console output kept in memory and streamed to the UI as `engine://log` events.
//! Engines that were already running are never touched.

use std::collections::{BTreeMap, VecDeque};
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};

use anvil_core::engines::EngineKind;
use anvil_core::profiles::Profile;
use anvil_core::{Error, Result};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

const MAX_LINES: usize = 2000;

#[derive(Default)]
pub struct RunningEngines {
    children: Mutex<BTreeMap<String, (Child, StartedEngine)>>,
    logs: Arc<Mutex<BTreeMap<String, VecDeque<String>>>>,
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

impl RunningEngines {
    pub fn list(&self) -> Vec<StartedEngine> {
        let mut map = self.children.lock().unwrap();
        map.retain(|_, (child, _)| matches!(child.try_wait(), Ok(None)));
        map.values().map(|(_, s)| s.clone()).collect()
    }

    pub fn logs(&self, key: &str) -> Vec<String> {
        self.logs.lock().unwrap().get(key).map(|q| q.iter().cloned().collect()).unwrap_or_default()
    }

    fn push_log(logs: &Arc<Mutex<BTreeMap<String, VecDeque<String>>>>, app: &AppHandle, key: &str, line: String) {
        {
            let mut map = logs.lock().unwrap();
            let q = map.entry(key.to_string()).or_default();
            q.push_back(line.clone());
            while q.len() > MAX_LINES {
                q.pop_front();
            }
        }
        let _ = app.emit("engine://log", LogLine { profile: key.to_string(), line });
    }

    /// Spawn a long-running engine process and stream its output.
    fn spawn(&self, app: &AppHandle, key: &str, engine: EngineKind, exe: &str, args: Vec<String>, base_url: String) -> Result<StartedEngine> {
        if let Some((child, _)) = self.children.lock().unwrap().get_mut(key) {
            if matches!(child.try_wait(), Ok(None)) {
                return Err(Error::Invalid(format!("{key} is already running; stop it first")));
            }
        }
        let mut cmd = Command::new(exe);
        cmd.args(&args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        no_window(&mut cmd);
        let mut child = cmd.spawn().map_err(|e| Error::Other(format!("could not start {exe}: {e}")))?;
        self.logs.lock().unwrap().insert(key.to_string(), VecDeque::new());
        let header = format!("$ {} {}", exe, args.join(" "));
        Self::push_log(&self.logs, app, key, header);
        for stream in [child.stdout.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>), child.stderr.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>)]
            .into_iter()
            .flatten()
        {
            let logs = self.logs.clone();
            let app = app.clone();
            let key = key.to_string();
            std::thread::spawn(move || {
                for line in BufReader::new(stream).lines().map_while(|l| l.ok()) {
                    Self::push_log(&logs, &app, &key, line);
                }
                Self::push_log(&logs, &app, &key, "[process ended]".into());
            });
        }
        let started = StartedEngine {
            profile: key.to_string(),
            engine,
            base_url,
            pid: Some(child.id()),
            command: std::iter::once(exe.to_string()).chain(args).collect(),
        };
        self.children.lock().unwrap().insert(key.to_string(), (child, started.clone()));
        Ok(started)
    }

    /// Run a short command (e.g. `lms load`) to completion, logging its output.
    fn run_once(&self, app: &AppHandle, key: &str, exe: &str, args: &[String]) -> Result<()> {
        Self::push_log(&self.logs, app, key, format!("$ {} {}", exe, args.join(" ")));
        let mut cmd = Command::new(exe);
        cmd.args(args);
        no_window(&mut cmd);
        let out = cmd.output().map_err(|e| Error::Other(format!("could not run {exe}: {e}")))?;
        for line in String::from_utf8_lossy(&out.stdout).lines().chain(String::from_utf8_lossy(&out.stderr).lines()) {
            Self::push_log(&self.logs, app, key, line.to_string());
        }
        if out.status.success() {
            Ok(())
        } else {
            Err(Error::Other(format!("{exe} {} failed ({})", args.first().map(String::as_str).unwrap_or(""), out.status)))
        }
    }

    /// Start an engine for a profile.
    /// - llama.cpp: `llama-server` with the profile's arguments (`model_path` is the GGUF file).
    /// - LM Studio: `lms server start --port`, then `lms load` when the profile names a model.
    /// - Ollama: `ollama serve`.
    /// - Strata: `strata serve --profile <run config>` (`model_path` is the run config).
    pub fn start(&self, app: &AppHandle, profile: &Profile, exe: &str, model_path: Option<&str>) -> Result<StartedEngine> {
        let key = profile.name.clone();
        match profile.engine {
            EngineKind::LlamaCpp => {
                let problems = profile.validate();
                if !problems.is_empty() {
                    return Err(Error::Invalid(problems.join("; ")));
                }
                let port = profile.port.unwrap_or(8080);
                let args = profile.llama_server_args(model_path.unwrap_or(&profile.model));
                self.spawn(app, &key, profile.engine, exe, args, format!("http://127.0.0.1:{port}"))
            }
            EngineKind::Strata => {
                let config = model_path.ok_or_else(|| Error::Invalid("pick a Strata model to serve".into()))?;
                let port = profile.port.unwrap_or(8080);
                let parallel = (profile.parallel > 1).then_some(profile.parallel);
                let args = anvil_core::engines::strata::serve_args(config, port, parallel);
                self.spawn(app, &key, profile.engine, exe, args, format!("http://127.0.0.1:{port}"))
            }
            EngineKind::LmStudio => {
                let port = profile.port.unwrap_or(1234);
                self.run_once(app, &key, exe, &["server".into(), "start".into(), "--port".into(), port.to_string()])?;
                if !profile.model.trim().is_empty() {
                    self.run_once(app, &key, exe, &profile.lms_load_args())?;
                }
                Ok(StartedEngine {
                    profile: key,
                    engine: profile.engine,
                    base_url: format!("http://127.0.0.1:{port}"),
                    pid: None,
                    command: vec![exe.to_string(), "server".into(), "start".into()],
                })
            }
            EngineKind::Ollama => self.spawn(app, &key, profile.engine, exe, vec!["serve".into()], "http://127.0.0.1:11434".into()),
            other => Err(Error::Invalid(format!("{} cannot be launched by Anvil", other.display_name()))),
        }
    }

    pub fn stop(&self, key: &str) -> Result<bool> {
        let entry = self.children.lock().unwrap().remove(key);
        match entry {
            Some((mut child, _)) => {
                kill_tree(&mut child);
                Ok(true)
            }
            None => Ok(false),
        }
    }

    pub fn stop_all(&self) {
        let mut map = self.children.lock().unwrap();
        for (_, (mut child, _)) in std::mem::take(&mut *map) {
            kill_tree(&mut child);
        }
    }
}

/// Stop a process and its children. `.cmd` launchers (Strata) start the real server as a child of
/// cmd.exe, so killing only the direct child would leave the server running on Windows.
fn kill_tree(child: &mut Child) {
    #[cfg(windows)]
    {
        let mut tk = Command::new("taskkill");
        tk.args(["/T", "/F", "/PID", &child.id().to_string()]).stdout(Stdio::null()).stderr(Stdio::null());
        no_window(&mut tk);
        let _ = tk.status();
    }
    let _ = child.kill();
    let _ = child.wait();
}
