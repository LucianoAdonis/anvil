//! Engines Anvil starts itself, tracked so they can be stopped (and are stopped on exit).
//! Engines that were already running are never touched.

use std::collections::BTreeMap;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use anvil_core::engines::EngineKind;
use anvil_core::profiles::Profile;
use anvil_core::{Error, Result};
use serde::Serialize;

#[derive(Default)]
pub struct RunningEngines {
    children: Mutex<BTreeMap<String, (Child, StartedEngine)>>,
}

#[derive(Serialize, Clone, Debug)]
pub struct StartedEngine {
    pub profile: String,
    pub engine: EngineKind,
    pub base_url: String,
    pub pid: Option<u32>,
    /// What was run, for the log panel.
    pub command: Vec<String>,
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

    /// Start an engine for a profile. `exe` is the engine's executable (llama-server or lms).
    /// `model_path` is the GGUF path for llama.cpp.
    pub fn start(&self, profile: &Profile, exe: &str, model_path: Option<&str>) -> Result<StartedEngine> {
        let problems = profile.validate();
        if !problems.is_empty() {
            return Err(Error::Invalid(problems.join("; ")));
        }
        match profile.engine {
            EngineKind::LlamaCpp => {
                let model = model_path.unwrap_or(&profile.model);
                let args = profile.llama_server_args(model);
                let port = profile.port.unwrap_or(8080);
                let mut cmd = Command::new(exe);
                cmd.args(&args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
                no_window(&mut cmd);
                let child = cmd.spawn()?;
                let started = StartedEngine {
                    profile: profile.name.clone(),
                    engine: profile.engine,
                    base_url: format!("http://127.0.0.1:{port}"),
                    pid: Some(child.id()),
                    command: std::iter::once(exe.to_string()).chain(args).collect(),
                };
                self.children.lock().unwrap().insert(profile.name.clone(), (child, started.clone()));
                Ok(started)
            }
            EngineKind::LmStudio => {
                // LM Studio keeps its own server; `lms load` returns once the model is loaded.
                let port = profile.port.unwrap_or(1234);
                let mut server = Command::new(exe);
                server.args(["server", "start", "--port", &port.to_string()]);
                no_window(&mut server);
                let _ = server.output();
                let args = profile.lms_load_args();
                let mut cmd = Command::new(exe);
                cmd.args(&args);
                no_window(&mut cmd);
                let out = cmd.output()?;
                if !out.status.success() {
                    return Err(Error::Other(format!(
                        "lms load failed: {}",
                        String::from_utf8_lossy(&out.stderr).chars().take(400).collect::<String>()
                    )));
                }
                Ok(StartedEngine {
                    profile: profile.name.clone(),
                    engine: profile.engine,
                    base_url: format!("http://127.0.0.1:{port}"),
                    pid: None,
                    command: std::iter::once(exe.to_string()).chain(args).collect(),
                })
            }
            EngineKind::Ollama => {
                let mut cmd = Command::new(exe);
                cmd.arg("serve").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
                no_window(&mut cmd);
                let child = cmd.spawn()?;
                let started = StartedEngine {
                    profile: profile.name.clone(),
                    engine: profile.engine,
                    base_url: "http://127.0.0.1:11434".into(),
                    pid: Some(child.id()),
                    command: vec![exe.to_string(), "serve".into()],
                };
                self.children.lock().unwrap().insert(profile.name.clone(), (child, started.clone()));
                Ok(started)
            }
            other => Err(Error::Invalid(format!(
                "{} is started from its own app; Anvil detects it once it is running",
                other.display_name()
            ))),
        }
    }

    pub fn stop(&self, profile: &str) -> Result<bool> {
        let entry = self.children.lock().unwrap().remove(profile);
        match entry {
            Some((mut child, _)) => {
                let _ = child.kill();
                let _ = child.wait();
                Ok(true)
            }
            None => Ok(false),
        }
    }

    pub fn stop_all(&self) {
        let mut map = self.children.lock().unwrap();
        for (_, (mut child, _)) in std::mem::take(&mut *map) {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
