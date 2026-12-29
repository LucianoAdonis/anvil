//! llama.cpp router mode: one `llama-server` with no model of its own that starts a child
//! server per model on demand and forwards each request by its `"model"` field. Anvil 0.6 runs
//! llama.cpp profiles through one router (L's choice, 2026-12-10): every saved llama.cpp profile
//! is a preset in an INI file Anvil writes, named after the profile, so every tool uses one URL
//! and picks a profile by its model name. A profile can still ask for its own server
//! (`Profile::own_server`), and benchmark starts always get one, so other loaded models do not
//! skew their numbers.
//!
//! Upstream facts, checked against llama.cpp master on 2026-12-10 (tools/server/README.md,
//! tools/server/server-models.cpp, common/preset.cpp):
//! - Router mode starts when `llama-server` gets no model. `--models-preset FILE` reads an INI
//!   file: each `[section]` is a model whose id is the section name, its keys are command-line
//!   flags without the dashes (`c = 32768`, `ngl = all`, `jinja = true`) or `LLAMA_ARG_*`
//!   environment names. An unknown key makes the whole file fail to load, so Anvil writes only
//!   flags the build's `--help` lists.
//! - Values are not quoted: a value runs to the end of the line or to the first `;` or `#`, and
//!   surrounding blanks are dropped. A value with `;`, `#` or a line break cannot be written.
//! - The router sets `host` and `port` of each child itself and drops API key, SSL and
//!   `models-*` keys from presets. `alias = a,b` in a section adds routing names (checked
//!   against llama.cpp master on 2026-12-15: server-models.cpp reads it, and a name or alias
//!   that two sections share makes the load fail). A section name with `:` has its tag
//!   rewritten, so ids here never contain one. An alias is matched as written, `:` included
//!   (`qwen3:8b`; server-models.cpp on 2026-12-28, and a real load on b13525).
//! - Keys are kept in a sorted map per section and every spelling maps to one option, so two
//!   spellings of one option would not keep command-line order: Anvil writes one key per option.
//! - `GET /models` lists every model with `status.value` (`unloaded`, `loading`, `loaded`,
//!   `sleeping`, `downloading`, `incomplete`) plus `failed` and `exit_code` after a crash;
//!   `?reload=1` reads the preset file again (a running model whose preset changed is
//!   unloaded). `POST /models/load` and `POST /models/unload` take `{"model": id}`; load
//!   answers at once (`{"success":true}`) and the child loads in the background, or an error
//!   "model is already running" / "model is not found".
//! - `GET /props` without `?model=` answers `{"role":"router", ...}`.
//! - `--models-max N` (default 4) caps how many models stay loaded (least recently used is
//!   unloaded first); `--models-memory-margin N` (MiB kept free per device) also unloads idle
//!   models until a new one fits. Requests load their model on demand (`--models-autoload`,
//!   on by default).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::flags::{flags_in, looks_like_flag, HelpFlags, LlamaNames};
use super::EngineKind;
use crate::profiles::Profile;
use crate::{Error, Result};

/// Run key of the router process itself.
pub const ROUTER_KEY: &str = "llamacpp-router";

/// The preset file Anvil writes, in Anvil's home folder.
pub const PRESET_FILE: &str = "llamacpp-router.ini";

/// MiB the router keeps free on each GPU before it loads another model (only for builds that
/// list `--models-memory-margin`). The same 1 GiB llama.cpp's `--fit` keeps free by default.
pub const MEMORY_MARGIN_MIB: u32 = 1024;

/// Run keys of quick launches served by the router start with this (`llamacpp-quick-<id>`).
pub const QUICK_PREFIX: &str = "llamacpp-quick-";

/// Whether this llama-server build has router mode with presets. A build whose help could not be
/// read counts as not having it: starting a router it does not know would only fail.
pub fn supports_router(help: Option<&HelpFlags>) -> bool {
    help.is_some_and(|h| !h.is_empty() && h.accepts("--models-preset"))
}

/// The model id a profile gets in the router: its name with every character other than ASCII
/// letters, digits, `.`, `_` and `-` replaced by `-` (`Qwen 3: 32K` becomes `Qwen-3--32K`).
pub fn model_id(name: &str) -> String {
    let id: String = name.trim().chars().map(|c| if c.is_ascii_alphanumeric() || "._-".contains(c) { c } else { '-' }).collect();
    let id = id.trim_matches('-').to_string();
    if id.is_empty() {
        "model".into()
    } else {
        id
    }
}

/// The model id of a quick launch: the model file's name without `.gguf`.
pub fn quick_id(model_path: &str) -> String {
    let file = model_path.trim().trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or(model_path);
    let stem = file.strip_suffix(".gguf").or_else(|| file.strip_suffix(".GGUF")).unwrap_or(file);
    model_id(stem)
}

/// The run key of a quick launch served by the router.
pub fn quick_key(id: &str) -> String {
    format!("{QUICK_PREFIX}{id}")
}

/// One model in the preset file.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RouterEntry {
    /// The id tools send as `"model"` (the section name).
    pub id: String,
    /// The run key in Anvil: the profile name, or `llamacpp-quick-<id>`.
    pub key: String,
    /// `key = value` lines, `model` first.
    pub options: Vec<(String, String)>,
}

/// Flags the router sets in a preset, dropped from it: the model is the section's own `model`
/// key, and host and port are the router's.
const ROUTER_OWNED: &[&str] = &["-m", "--model", "--host", "--port"];

/// Flags of a profile's own that only a whole server can take (the router's host, API key and
/// TLS are its own, set in Settings): such a profile gets a server of its own, with this reason.
const SERVER_ONLY: &[&str] = &["--host", "--api-key", "--api-key-file", "--ssl-key-file", "--ssl-cert-file"];

/// `-a` / `--alias`: extra names the router routes to the model (written as `alias = a,b`).
const ALIAS: &[&str] = &["-a", "--alias"];

/// Spellings of one llama-server option, for builds whose help was not read (checked against
/// llama.cpp's `common/arg.cpp` on 2026-12-15). A preset keeps one key per option: the INI
/// reader sorts keys by name, so two spellings of one option would not keep command-line order.
const SAME_OPTION: &[&[&str]] = &[
    &["-c", "--ctx-size"],
    &["-np", "--parallel"],
    &["-ngl", "--gpu-layers", "--n-gpu-layers"],
    &["-lv", "--verbosity", "--log-verbosity"],
    &["-fa", "--flash-attn"],
    &["-ctk", "--cache-type-k"],
    &["-ctv", "--cache-type-v"],
    &["-cmoe", "--cpu-moe"],
    &["-ncmoe", "--n-cpu-moe"],
    &["-b", "--batch-size"],
    &["-ub", "--ubatch-size"],
    &["-t", "--threads"],
    &["-tb", "--threads-batch"],
    &["-lm", "--load-mode"],
    &["-fitt", "--fit-target"],
    &["-ts", "--tensor-split"],
    &["-mg", "--main-gpu"],
    &["-mm", "--mmproj"],
    &["-md", "--model-draft", "--spec-draft-model"],
    &["-rea", "--reasoning"],
    &["--temp", "--temperature"],
    &["-a", "--alias"],
];

/// A name for the option `flag` sets, the same for each of its spellings.
fn option_of(flag: &str, help: Option<&HelpFlags>) -> String {
    let group: Option<Vec<String>> = help.and_then(|h| h.same_option(flag)).map(<[String]>::to_vec).or_else(|| SAME_OPTION.iter().find(|g| g.contains(&flag)).map(|g| g.iter().map(|s| s.to_string()).collect()));
    match group {
        Some(g) => g.iter().filter(|n| n.starts_with("--")).min().cloned().unwrap_or_else(|| flag.to_string()),
        None => flag.to_string(),
    }
}

/// A value the INI reader keeps whole: no `;` or `#` (a comment starts there), no line break,
/// and no blanks around it (they are dropped).
fn ini_safe(v: &str) -> bool {
    !v.contains([';', '#', '\n', '\r']) && v.trim() == v
}

/// A preset key: letters, digits, `-` and `_`, starting with a letter or digit. Anything else
/// (a newline, `[`, `=`) could write extra lines or sections into the preset file.
fn ini_key_safe(k: &str) -> bool {
    k.starts_with(|c: char| c.is_ascii_alphanumeric()) && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Command-line arguments as preset keys, in order: `--flag value` becomes `flag = value`,
/// `--flag=value` the same, and a flag with no value after it `flag = true`. A bare value with
/// no flag before it is an error (the preset has no place for it).
pub fn args_to_options(args: &[String]) -> std::result::Result<Vec<(String, String, String)>, String> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if !looks_like_flag(a) {
            return Err(format!("the argument \"{a}\" is not a flag"));
        }
        let (flag, inline) = match a.split_once('=') {
            Some((f, v)) if a.starts_with("--") => (f.to_string(), Some(v.to_string())),
            _ => (a.clone(), None),
        };
        let value = match inline {
            Some(v) => v,
            None => match args.get(i + 1) {
                Some(next) if !looks_like_flag(next) => {
                    i += 1;
                    next.clone()
                }
                _ => "true".into(),
            },
        };
        out.push((flag.trim_start_matches('-').to_string(), value, flag));
        i += 1;
    }
    Ok(out)
}

/// The preset of one llama.cpp profile (`p`, its model already resolved to `model_path`), with
/// the flags spelled the way the build takes them (`names`) and checked against its help: the
/// same settings its own server would get, less what the router owns (host, port, model alias).
/// `Err` says in plain words why the profile needs its own server instead: environment
/// variables other than `LLAMA_ARG_*` (they apply to a whole process), a flag the build does not
/// list, or a value the preset file cannot hold.
pub fn entry_for(p: &Profile, key: &str, id: &str, model_path: &str, names: LlamaNames, help: Option<&HelpFlags>) -> std::result::Result<RouterEntry, String> {
    if p.engine != EngineKind::LlamaCpp {
        return Err(format!("{} is not llama.cpp", p.engine.display_name()));
    }
    if model_path.trim().is_empty() {
        return Err("it names no model file".into());
    }
    if !ini_safe(model_path) {
        return Err("its model path has a ; or # in it, which the router's preset file cannot hold".into());
    }
    let process_env: Vec<&str> = p.env.keys().filter(|k| !k.starts_with("LLAMA_ARG_")).map(String::as_str).collect();
    if !process_env.is_empty() {
        return Err(format!("its environment variables ({}) apply to a whole process", process_env.join(", ")));
    }
    let raw: Vec<String> = flags_in(&p.args).into_iter().chain(p.extra.keys().map(|k| format!("--{}", k.trim_start_matches('-')))).collect();
    if let Some(f) = raw.iter().find(|f| SERVER_ONLY.contains(&f.as_str())) {
        return Err(format!("it sets {f}, which is the router's (set the router's host and API key in Settings)"));
    }
    let spawned = p.with_auto_mmproj(Some(model_path));
    // No `-lv 4` in presets: it exists so Anvil can read a server's load log, and router models
    // share one console Anvil does not read (it logs every token at that level).
    let names = LlamaNames { trace_log: false, ..names };
    let args = spawned.llama_server_args_with(model_path, names);
    let pairs = args_to_options(&args)?;
    let help = help.filter(|h| !h.is_empty());
    let mut options = vec![("model".to_string(), model_path.to_string())];
    // Option name -> index in `options`: a later spelling of the same option replaces the value
    // in place, the way the last one wins on a command line.
    let mut at: BTreeMap<String, usize> = BTreeMap::new();
    let mut aliases: Vec<String> = Vec::new();
    for (k, v, flag) in pairs {
        if ROUTER_OWNED.contains(&flag.as_str()) {
            continue;
        }
        if ALIAS.contains(&flag.as_str()) {
            aliases.extend(v.split(',').map(str::trim).filter(|a| !a.is_empty()).map(str::to_string));
            continue;
        }
        if let Some(h) = help {
            if !h.accepts(&flag) {
                return Err(match h.removed.get(&flag) {
                    Some(advice) if !advice.is_empty() => format!("this llama.cpp build refuses {flag} ({advice})"),
                    _ => format!("this llama.cpp build does not take {flag}"),
                });
            }
        }
        if !ini_key_safe(&k) {
            return Err(format!("the flag {flag:?} is not a plain option name, which the router's preset file cannot hold"));
        }
        if !ini_safe(&v) {
            return Err(format!("the value of {flag} has a ; or # in it, which the router's preset file cannot hold"));
        }
        let option = option_of(&flag, help);
        match at.get(&option) {
            Some(&i) => options[i].1 = v,
            None => {
                at.insert(option, options.len());
                options.push((k, v));
            }
        }
    }
    if !aliases.is_empty() {
        if !aliases.iter().all(|a| ini_safe(a)) {
            return Err("its --alias has a character the router's preset file cannot hold".into());
        }
        aliases.dedup();
        options.push(("alias".into(), aliases.join(",")));
    }
    for (k, v) in &p.env {
        if !ini_key_safe(k) {
            return Err(format!("the environment variable name {k:?} is not a plain option name"));
        }
        if !ini_safe(v) {
            return Err(format!("the value of {k} has a ; or # in it, which the router's preset file cannot hold"));
        }
        options.push((k.clone(), v.clone()));
    }
    Ok(RouterEntry { id: id.to_string(), key: key.to_string(), options })
}

/// The preset file for `entries` (ids must be unique; a later entry with the same id wins).
pub fn preset_ini(entries: &[RouterEntry]) -> String {
    preset_ini_with(entries, &[])
}

/// The preset file, with `global` options in a `[*]` section that every model gets.
pub fn preset_ini_with(entries: &[RouterEntry], global: &[(String, String)]) -> String {
    let mut seen = std::collections::BTreeMap::new();
    for (i, e) in entries.iter().enumerate() {
        seen.insert(e.id.clone(), i);
    }
    let mut out = String::from(
        "; Written by Anvil from your llama.cpp profiles. Anvil rewrites this file whenever it\n\
         ; starts a model in the router: change the profiles in Anvil instead.\n\
         version = 1\n",
    );
    if !global.is_empty() {
        out.push_str("\n; Every model (Settings, llama.cpp router)\n[*]\n");
        for (k, v) in global {
            out.push_str(&format!("{k} = {v}\n"));
        }
    }
    for (i, e) in entries.iter().enumerate() {
        if seen.get(&e.id) != Some(&i) {
            continue;
        }
        out.push_str(&format!("\n; Anvil run: {}\n[{}]\n", e.key.replace(['\n', '\r'], " "), e.id));
        for (k, v) in &e.options {
            out.push_str(&format!("{k} = {v}\n"));
        }
    }
    out
}

/// One entry as the preset file holds it (`[id]` and its keys), for the editor's preview.
pub fn section_text(e: &RouterEntry) -> String {
    let mut out = format!("[{}]", e.id);
    for (k, v) in &e.options {
        out.push_str(&format!("\n{k} = {v}"));
    }
    out
}

/// The names a preset entry answers to: its id and its aliases.
pub fn entry_names(e: &RouterEntry) -> Vec<String> {
    let mut out = vec![e.id.clone()];
    if let Some((_, a)) = e.options.iter().find(|(k, _)| k == "alias") {
        out.extend(a.split(',').map(str::trim).filter(|x| !x.is_empty()).map(str::to_string));
    }
    out
}

/// Entries in write order with every router name unique, and the ones left out with why. A later
/// entry of the same run (same key) replaces the earlier one (an unsaved start of a saved profile
/// wins over the saved one); one of another run whose id or alias is taken is left out: the
/// router refuses the whole file when two sections share a name, and a silent overwrite would
/// load one profile's flags under another's name. Names compare exactly (the router does).
pub fn dedupe(entries: Vec<RouterEntry>) -> (Vec<RouterEntry>, Vec<(String, String)>) {
    let mut kept: Vec<RouterEntry> = Vec::new();
    let mut left = Vec::new();
    for e in entries {
        if let Some(i) = kept.iter().position(|k| k.key == e.key) {
            kept.remove(i);
        }
        let names = entry_names(&e);
        let clash = kept.iter().find(|k| entry_names(k).iter().any(|n| names.contains(n)));
        match clash {
            Some(k) => {
                let name = entry_names(k).into_iter().find(|n| names.contains(n)).unwrap_or_default();
                left.push((e.key.clone(), format!("its router name \"{name}\" is already {}'s, so rename it or change its --alias", k.key)));
            }
            None => kept.push(e),
        }
    }
    (kept, left)
}

/// Router-wide options from Settings (`Settings::llamacpp_router_options`). All empty by
/// default: loopback on 9931 or the next free port, llama.cpp's own model limit, no key.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct RouterSettings {
    /// The port to use instead of 9931.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    /// Fail when the port is taken instead of moving to the next free one (tools configured for
    /// the port would silently reach nothing).
    pub strict_port: bool,
    /// `--models-max`: how many models stay loaded at once (llama.cpp's default is 4).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub models_max: Option<u32>,
    /// `--host`: `127.0.0.1` when unset; `0.0.0.0` serves the network (needs `api_key`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    /// Require an API key. Anvil makes one and keeps it in its key store for the router's
    /// address (never in settings); tools send it as a Bearer token.
    pub api_key: bool,
    /// `sleep-idle-seconds` for every model: an idle model frees its memory and wakes on the
    /// next request.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sleep_idle_seconds: Option<u32>,
    /// `cache-ram` (MiB of host RAM for prompt caches) for every model; unset: Anvil's default
    /// (`default_cache_ram`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_ram_mib: Option<u32>,
    /// More router flags, as on a command line (checked against the build's help).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub extra_args: Vec<String>,
}

/// Flags of the router's command line that Anvil sets itself.
const ROUTER_ARGS_OWNED: &[&str] = &["--models-preset", "--host", "--port", "--api-key", "--api-key-file", "--models-max", "-m", "--model"];

impl RouterSettings {
    /// The host the router listens on.
    pub fn host(&self) -> &str {
        self.host.as_deref().map(str::trim).filter(|h| !h.is_empty()).unwrap_or("127.0.0.1")
    }

    /// Whether the router can be reached from other machines.
    pub fn serves_network(&self) -> bool {
        !matches!(self.host(), "127.0.0.1" | "localhost" | "::1")
    }

    /// Problems, as sentences (empty: fine). `help`: the build's help, when read.
    pub fn validate(&self, help: Option<&HelpFlags>) -> Vec<String> {
        let mut out = Vec::new();
        if self.port.is_some_and(|p| p < 1024) {
            out.push("the router's port must be 1024 or higher".into());
        }
        if self.models_max == Some(0) {
            out.push("models at once must be 1 or more".into());
        }
        if self.host().contains(char::is_whitespace) {
            out.push("the router's host has a blank in it".into());
        }
        if self.serves_network() && !self.api_key {
            out.push("a router that serves the network needs an API key".into());
        }
        let help = help.filter(|h| !h.is_empty());
        for f in flags_in(&self.extra_args) {
            if ROUTER_ARGS_OWNED.contains(&f.as_str()) {
                out.push(format!("{f} is set by Anvil; use the router fields instead"));
            } else if help.is_some_and(|h| !h.accepts(&f)) {
                out.push(format!("this llama.cpp build does not take {f}"));
            }
        }
        if self.extra_args.first().is_some_and(|a| !looks_like_flag(a)) {
            out.push("extra router arguments must start with a flag".into());
        }
        out
    }

    /// The `[*]` section: options every model in the router gets. Only keys the build takes
    /// (an unknown key fails the whole file). `default_cache_ram`: Anvil's default when the
    /// user set none.
    pub fn global_options(&self, help: Option<&HelpFlags>, default_cache_ram: Option<u32>) -> Vec<(String, String)> {
        let takes = |f: &str| help.filter(|h| !h.is_empty()).is_some_and(|h| h.accepts(f));
        let mut out = Vec::new();
        if let Some(mib) = self.cache_ram_mib.or(default_cache_ram).filter(|_| takes("--cache-ram")) {
            out.push(("cache-ram".to_string(), mib.to_string()));
        }
        if let Some(s) = self.sleep_idle_seconds.filter(|_| takes("--sleep-idle-seconds")) {
            out.push(("sleep-idle-seconds".to_string(), s.to_string()));
        }
        out
    }
}

/// The prompt cache each router model may keep in host RAM by default, in MiB. llama-server's
/// own default is 8192 per server, and in the router every model has its own: with four models
/// that is 32 GiB, on a unified-memory Mac the same memory the GPU uses. 2048 on unified-memory
/// machines with 32 GB or less, else llama.cpp's default (`None`).
pub fn default_cache_ram(unified_memory: bool, ram_mb: u64) -> Option<u32> {
    (unified_memory && ram_mb > 0 && ram_mb <= 32 * 1024).then_some(2048)
}

/// The router's own command line (after the program): the preset file, the host and `port`,
/// a 1 GiB free-memory margin per GPU when the build has `--models-memory-margin` (a model
/// loaded on demand unloads idle ones instead of failing for lack of memory), and the options
/// from Settings. The API key goes in the environment (`LLAMA_ARG_API_KEY`), not here.
pub fn router_args(preset_path: &str, port: u16, help: Option<&HelpFlags>, rs: &RouterSettings) -> Vec<String> {
    let mut args: Vec<String> = vec!["--models-preset".into(), preset_path.into(), "--host".into(), rs.host().into(), "--port".into(), port.to_string()];
    if help.is_some_and(|h| h.accepts("--models-memory-margin")) {
        args.extend(["--models-memory-margin".into(), MEMORY_MARGIN_MIB.to_string()]);
    }
    if let Some(n) = rs.models_max.filter(|n| *n > 0) {
        args.extend(["--models-max".into(), n.to_string()]);
    }
    args.extend(rs.extra_args.iter().cloned());
    args
}

/// The steps a load into the router runs, as previews show them: the router's own command line
/// first when it is not running yet (`start`: program and its arguments), then the load request.
pub fn load_steps(start: Option<(&str, &[String])>, base_url: &str, id: &str) -> Vec<String> {
    let mut out = Vec::new();
    if let Some((program, args)) = start {
        let line: Vec<String> = std::iter::once(program.to_string()).chain(args.iter().cloned()).map(|a| crate::profiles::quote_arg(&a)).collect();
        out.push(line.join(" "));
    }
    out.push(format!("POST {}/models/load {}", base_url.trim_end_matches('/'), serde_json::json!({ "model": id })));
    out
}

/// What the profile editor says under the command line of a llama.cpp profile that runs in the
/// router: the flags go into the router's preset file as model `id`, without host and port.
pub fn editor_note(id: &str) -> String {
    format!("Runs in the llama.cpp router as model \"{id}\": these flags go into the router's preset file (host, port and the model path are the router's), and every tool reaches it at one URL.")
}

/// A model's state in the router.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ModelState {
    Unloaded,
    Loading,
    Loaded,
    Sleeping,
    Downloading,
    Incomplete,
    /// It exited with an error (`failed`), and is unloaded.
    Failed,
    Unknown,
}

impl ModelState {
    /// In memory and answering (a sleeping model wakes on its next request).
    pub fn in_memory(self) -> bool {
        matches!(self, ModelState::Loaded | ModelState::Sleeping)
    }
}

/// One model the router lists.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RouterModel {
    pub id: String,
    pub state: ModelState,
    /// Exit code of the last child that failed.
    pub exit_code: Option<i32>,
    /// The context the model runs with (its child's `-c`), else its trained context.
    pub context_length: Option<u64>,
    /// `preset`: from Anvil's preset file; `cache` or `dir`: found by the router itself.
    pub source: Option<String>,
}

/// `GET /models` (or `/v1/models`) of a router. `Err(Parse)` when the body is not a model list.
pub fn parse_models(body: &str) -> Result<Vec<RouterModel>> {
    let v: Value = serde_json::from_str(body).map_err(|e| Error::Parse(e.to_string()))?;
    let data = v.get("data").and_then(Value::as_array).ok_or_else(|| Error::Parse("missing data array".into()))?;
    Ok(data
        .iter()
        .filter_map(|m| {
            let id = m.get("id")?.as_str()?.to_string();
            let failed = m.pointer("/status/failed").and_then(Value::as_bool).unwrap_or(false);
            let state = match m.pointer("/status/value").and_then(Value::as_str) {
                _ if failed => ModelState::Failed,
                Some("unloaded") => ModelState::Unloaded,
                Some("loading") => ModelState::Loading,
                Some("loaded") => ModelState::Loaded,
                Some("sleeping") => ModelState::Sleeping,
                Some("downloading") => ModelState::Downloading,
                Some("incomplete") => ModelState::Incomplete,
                _ => ModelState::Unknown,
            };
            Some(RouterModel {
                id,
                state,
                exit_code: m.pointer("/status/exit_code").and_then(Value::as_i64).map(|c| c as i32),
                // The child's command line (`status.args`) holds the context it runs with; the
                // router's own `context_length` is the model's trained one.
                context_length: m
                    .pointer("/status/args")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect::<Vec<_>>())
                    .and_then(|a| args_context(&a))
                    .or_else(|| m.get("context_length").and_then(Value::as_u64).filter(|c| *c > 0)),
                source: m.get("source").and_then(Value::as_str).map(str::to_string),
            })
        })
        .collect())
}

/// The `-c` / `--ctx-size` value in a command line (`--ctx-size=N` too), when positive.
pub fn args_context(args: &[String]) -> Option<u64> {
    let mut it = args.iter();
    while let Some(a) = it.next() {
        let v = match a.as_str() {
            "-c" | "--ctx-size" => it.next().map(String::as_str),
            _ => a.strip_prefix("--ctx-size="),
        };
        if let Some(n) = v.and_then(|v| v.trim().parse::<u64>().ok()).filter(|n| *n > 0) {
            return Some(n);
        }
    }
    None
}

/// The context each section of a preset file sets (`ctx-size`, `c` or `LLAMA_ARG_CTX_SIZE`), by
/// model id. Anvil writes a context into every section it makes, so this is what the router runs
/// each of them with.
pub fn preset_contexts(ini: &str) -> BTreeMap<String, u64> {
    let mut out = BTreeMap::new();
    let mut section: Option<String> = None;
    for line in ini.lines() {
        let line = line.trim();
        if let Some(name) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            section = Some(name.trim().to_string());
            continue;
        }
        let (Some(id), Some((k, v))) = (&section, line.split_once('=')) else { continue };
        if matches!(k.trim(), "ctx-size" | "c" | "LLAMA_ARG_CTX_SIZE") {
            if let Some(n) = v.trim().parse::<u64>().ok().filter(|n| *n > 0) {
                out.insert(id.clone(), n);
            }
        }
    }
    out
}

/// `<base>/<path>?model=<id>&autoload=false`: one model's own endpoint through the router,
/// without loading it when it is not loaded.
pub fn model_url(base: &str, path: &str, id: &str) -> String {
    let base = base.trim_end_matches('/');
    match reqwest::Url::parse_with_params(&format!("{base}/{path}"), &[("model", id), ("autoload", "false")]) {
        Ok(u) => u.to_string(),
        Err(_) => format!("{base}/{path}"),
    }
}

/// Whether a `/props` body is a router's (`"role": "router"`).
pub fn is_router_props(body: &str) -> bool {
    serde_json::from_str::<Value>(body).ok().and_then(|v| v.get("role").and_then(Value::as_str).map(|r| r == "router")).unwrap_or(false)
}

/// What a `POST /models/load` answer means.
#[derive(Clone, Debug, PartialEq)]
pub enum LoadAnswer {
    /// Accepted: the model loads in the background.
    Loading,
    /// It was already loaded or loading.
    AlreadyRunning,
    /// The router has no model by that id (the preset file was not read again).
    NotFound,
    Failed(String),
}

/// Read a `POST /models/load` answer (`status`, body).
pub fn load_answer(status: u16, body: &str) -> LoadAnswer {
    let v: Option<Value> = serde_json::from_str(body).ok();
    if (200..300).contains(&status) && v.as_ref().and_then(|v| v.get("success")).and_then(Value::as_bool).unwrap_or(true) {
        return LoadAnswer::Loading;
    }
    let msg = v
        .as_ref()
        .and_then(|v| v.pointer("/error/message").or_else(|| v.get("error")).and_then(Value::as_str).map(str::to_string))
        .unwrap_or_else(|| body.chars().take(200).collect());
    let lower = msg.to_ascii_lowercase();
    if lower.contains("already running") {
        LoadAnswer::AlreadyRunning
    } else if lower.contains("not found") || status == 404 {
        LoadAnswer::NotFound
    } else {
        LoadAnswer::Failed(format!("the router answered {status}: {msg}"))
    }
}

/// Context a router model gets when its profile leaves it Auto, when 32K does not fit or the
/// model is not known to allow 32K.
pub const ROUTER_FALLBACK_CONTEXT: u64 = 8192;

/// The context (per slot) a profile with Auto context is pinned to in the router. With no
/// context set, a router child sizes itself to nearly all free GPU memory (`--fit`), and the
/// next model loaded next to it fails at its first request: on L's Mac (2026-12-10) a 9B child
/// took 231168 tokens beside a loaded 1.5B and every chat answered 500 "Compute error." (Metal
/// out of memory) while the router kept listing it as loaded. llama.cpp's router README says the
/// same: pin `-c` in a preset to leave room for other models.
///
/// `fits_32k` is `fit::quick_launch_context` saying 32K fits (and the model allows more);
/// `trained` is the model's own context. 32K when it fits, else the model's own context when
/// that is 32K or less, else `ROUTER_FALLBACK_CONTEXT`.
pub fn pinned_context(trained: Option<u64>, fits_32k: bool) -> u64 {
    const QUICK: u64 = crate::library::fit::QUICK_LAUNCH_CONTEXT;
    if fits_32k {
        return QUICK;
    }
    match trained {
        Some(t) if t > 0 && t <= QUICK => t,
        _ => ROUTER_FALLBACK_CONTEXT,
    }
}

/// Why a llama.cpp start does not go through the router, or `None` when it does. `own_server`
/// is the start's own request (benchmarks); `router_on` is the Settings switch.
pub fn own_server_reason(p: &Profile, own_server: bool, router_on: bool, supported: bool) -> Option<String> {
    if p.engine != EngineKind::LlamaCpp {
        return Some(format!("{} has no router", p.engine.display_name()));
    }
    if own_server {
        return Some("benchmarks run on their own server, so other loaded models do not change the numbers".into());
    }
    if p.own_server {
        return Some("the profile asks for its own server".into());
    }
    if !router_on {
        return Some("the llama.cpp router is switched off in Settings".into());
    }
    if !supported {
        return Some("this llama.cpp build has no router mode (--models-preset); update llama.cpp to use it".into());
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::{GpuLayers, Thinking};

    fn help(flags: &[&str]) -> HelpFlags {
        HelpFlags { flags: flags.iter().map(|s| s.to_string()).collect(), ..Default::default() }
    }

    fn profile() -> Profile {
        Profile {
            name: "qwen 32k".into(),
            engine: EngineKind::LlamaCpp,
            model: "/models/Qwen3-8B-Q4_K_M.gguf".into(),
            context: Some(32768),
            parallel: Some(2),
            gpu_layers: GpuLayers::Max,
            flash_attention: Some(true),
            kv_cache: Some("q8_0".into()),
            thinking: Thinking::Off,
            port: Some(8081),
            temperature: Some(0.6),
            mmproj: Some("off".into()),
            ..Profile::default()
        }
    }

    const ALL: &[&str] = &["-m", "-c", "-np", "-ngl", "--host", "--port", "-lv", "-fa", "-ctk", "-ctv", "--jinja", "--reasoning", "--reasoning-budget", "--temp", "--models-preset", "--no-mmap", "--top-k"];

    #[test]
    fn router_support_comes_from_the_help() {
        assert!(supports_router(Some(&help(ALL))));
        assert!(!supports_router(Some(&help(&["-m", "-c"]))));
        assert!(!supports_router(None));
        assert!(!supports_router(Some(&HelpFlags::default())));
    }

    #[test]
    fn ids_are_safe_section_names() {
        assert_eq!(model_id("qwen 32k"), "qwen-32k");
        assert_eq!(model_id("Qwen3: coder [fast]"), "Qwen3--coder--fast");
        assert_eq!(model_id("  "), "model");
        assert_eq!(quick_id("C:\\models\\Qwen3-8B-Q4_K_M.gguf"), "Qwen3-8B-Q4_K_M");
        assert_eq!(quick_id("/m/gemma-3-4b-it.GGUF"), "gemma-3-4b-it");
        assert_eq!(quick_key("x"), "llamacpp-quick-x");
    }

    #[test]
    fn args_become_preset_keys() {
        let a: Vec<String> = ["-c", "4096", "--jinja", "--temp", "-0.5", "--x=1", "-ngl", "all"].iter().map(|s| s.to_string()).collect();
        let o = args_to_options(&a).unwrap();
        let kv: Vec<(&str, &str)> = o.iter().map(|(k, v, _)| (k.as_str(), v.as_str())).collect();
        assert_eq!(kv, vec![("c", "4096"), ("jinja", "true"), ("temp", "-0.5"), ("x", "1"), ("ngl", "all")]);
        assert!(args_to_options(&["stray".to_string()]).is_err());
    }

    #[test]
    fn a_profile_becomes_a_preset_without_host_port_or_model_flags() {
        let e = entry_for(&profile(), "qwen 32k", "qwen-32k", "/models/Qwen3-8B-Q4_K_M.gguf", LlamaNames::CURRENT, Some(&help(ALL))).unwrap();
        let keys: Vec<&str> = e.options.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(keys, vec!["model", "c", "np", "ngl", "fa", "ctk", "ctv", "jinja", "reasoning", "temp"]);
        let get = |k: &str| e.options.iter().find(|(x, _)| x == k).map(|(_, v)| v.as_str());
        assert_eq!(get("model"), Some("/models/Qwen3-8B-Q4_K_M.gguf"));
        assert_eq!(get("c"), Some("65536"), "the total context: 32768 per slot times 2 slots");
        assert_eq!(get("ngl"), Some("all"));
        assert_eq!(get("reasoning"), Some("off"), "a template default that clients can still turn on");
        assert_eq!(get("jinja"), Some("true"));
        // A build without --reasoning keeps the old budget switch.
        let old = entry_for(&profile(), "q", "q", "/m/a.gguf", LlamaNames { reasoning_switch: false, ..LlamaNames::CURRENT }, None).unwrap();
        assert!(old.options.contains(&("reasoning-budget".into(), "0".into())));
    }

    #[test]
    fn auto_settings_write_no_key() {
        let p = Profile { name: "auto".into(), model: "/m/a.gguf".into(), mmproj: Some("off".into()), thinking: Thinking::Default, ..Profile::default() };
        let e = entry_for(&p, "auto", "auto", "/m/a.gguf", LlamaNames::CURRENT, None).unwrap();
        let keys: Vec<&str> = e.options.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(keys, vec!["model", "jinja"], "no trace log level in the router");
    }

    #[test]
    fn what_needs_its_own_server() {
        let mut p = profile();
        p.env.insert("CUDA_VISIBLE_DEVICES".into(), "1".into());
        let why = entry_for(&p, "k", "k", "/m/a.gguf", LlamaNames::CURRENT, None).unwrap_err();
        assert!(why.contains("CUDA_VISIBLE_DEVICES"), "{why}");

        let mut p = profile();
        p.env.insert("LLAMA_ARG_CACHE_RAM".into(), "0".into());
        let e = entry_for(&p, "k", "k", "/m/a.gguf", LlamaNames::CURRENT, None).unwrap();
        assert!(e.options.contains(&("LLAMA_ARG_CACHE_RAM".into(), "0".into())));

        let mut p = profile();
        p.args = vec!["--x.y".into(), "1".into()];
        let why = entry_for(&p, "k", "k", "/m/a.gguf", LlamaNames::CURRENT, None).unwrap_err();
        assert!(why.contains("plain option name"), "{why}");
        assert!(ini_key_safe("n-gpu-layers") && ini_key_safe("LLAMA_ARG_X") && !ini_key_safe("x\n[y]") && !ini_key_safe("-a"));

        let mut p = profile();
        p.args = vec!["--made-up".into()];
        let why = entry_for(&p, "k", "k", "/m/a.gguf", LlamaNames::CURRENT, Some(&help(ALL))).unwrap_err();
        assert!(why.contains("--made-up"), "{why}");

        let why = entry_for(&profile(), "k", "k", "/m/a;b.gguf", LlamaNames::CURRENT, None).unwrap_err();
        assert!(why.contains("model path"), "{why}");

        let mut p = profile();
        p.args = vec!["--chat-template".into(), "a # b".into()];
        assert!(entry_for(&p, "k", "k", "/m/a.gguf", LlamaNames::CURRENT, None).is_err());
    }

    #[test]
    fn raw_port_is_the_routers_and_an_alias_is_kept() {
        let mut p = profile();
        p.args = vec!["--alias".into(), "mine,gpt-4o".into(), "--port=9".into(), "-a".into(), "other".into()];
        let e = entry_for(&p, "k", "k", "/m/a.gguf", LlamaNames::CURRENT, None).unwrap();
        assert!(!e.options.iter().any(|(k, _)| k == "port" || k == "host"));
        assert!(e.options.contains(&("alias".into(), "mine,gpt-4o,other".into())));
        assert_eq!(entry_names(&e), vec!["k", "mine", "gpt-4o", "other"]);
        // Only a section name has its tag rewritten; an Ollama-style alias stays whole.
        p.args = vec!["--alias".into(), "qwen3:8b,coder".into()];
        let e = entry_for(&p, "k", "qwen3-8b", "/m/a.gguf", LlamaNames::CURRENT, None).unwrap();
        assert!(preset_ini(&[e]).contains("alias = qwen3:8b,coder\n"));
        p.args = vec!["--alias".into(), "a#b".into()];
        assert!(entry_for(&p, "k", "k", "/m/a.gguf", LlamaNames::CURRENT, None).is_err());
    }

    #[test]
    fn raw_host_or_api_key_needs_its_own_server() {
        for flag in ["--host", "--api-key", "--api-key-file", "--ssl-cert-file"] {
            let mut p = profile();
            p.args = vec![flag.into(), "x".into()];
            let why = entry_for(&p, "k", "k", "/m/a.gguf", LlamaNames::CURRENT, None).unwrap_err();
            assert!(why.contains(flag) && why.contains("Settings"), "{why}");
        }
    }

    #[test]
    fn two_spellings_of_one_option_keep_the_last_value() {
        let mut p = profile();
        p.args = vec!["--n-gpu-layers".into(), "30".into(), "--cache-type-k".into(), "f16".into()];
        let e = entry_for(&p, "k", "k", "/m/a.gguf", LlamaNames::CURRENT, None).unwrap();
        let ngl: Vec<&(String, String)> = e.options.iter().filter(|(k, _)| k == "ngl" || k == "n-gpu-layers" || k == "gpu-layers").collect();
        assert_eq!(ngl, vec![&("ngl".to_string(), "30".to_string())], "one key, the raw value wins as on a command line");
        let ctk: Vec<&(String, String)> = e.options.iter().filter(|(k, _)| k == "ctk" || k == "cache-type-k").collect();
        assert_eq!(ctk, vec![&("ctk".to_string(), "f16".to_string())]);
        // The same with the build's own help.
        let h = HelpFlags { groups: vec![vec!["-ngl".into(), "--gpu-layers".into(), "--n-gpu-layers".into()]], ..help(&["-ngl", "--gpu-layers", "--n-gpu-layers", "-c", "-np", "-lv", "-fa", "-ctk", "--cache-type-k", "-ctv", "--jinja", "--reasoning", "--temp"]) };
        let e = entry_for(&p, "k", "k", "/m/a.gguf", LlamaNames::CURRENT, Some(&h)).unwrap();
        assert_eq!(e.options.iter().filter(|(k, _)| k.contains("gpu-layers") || k == "ngl").count(), 1);
    }

    #[test]
    fn colliding_router_names_are_left_out() {
        let e = |id: &str, key: &str, alias: Option<&str>| {
            let mut options = vec![("model".to_string(), format!("/m/{key}.gguf"))];
            if let Some(a) = alias {
                options.push(("alias".into(), a.into()));
            }
            RouterEntry { id: id.into(), key: key.into(), options }
        };
        let (kept, left) = dedupe(vec![e("a", "A", None), e("b", "B", Some("x")), e("a", "llamacpp-quick-a", None), e("c", "C", Some("x")), e("A", "A2", None), e("a", "A", Some("y"))]);
        let ids: Vec<(&str, &str)> = kept.iter().map(|k| (k.id.as_str(), k.key.as_str())).collect();
        assert_eq!(ids, vec![("b", "B"), ("A", "A2"), ("a", "A")], "same key: the later entry wins; case differs: another name");
        assert_eq!(left.len(), 2);
        assert!(left[0].0 == "llamacpp-quick-a" && left[0].1.contains("\"a\"") && left[0].1.contains("A's"), "{left:?}");
        assert!(left[1].0 == "C" && left[1].1.contains("\"x\""), "{left:?}");
    }

    #[test]
    fn the_preset_file() {
        let a = RouterEntry { id: "a".into(), key: "A".into(), options: vec![("model".into(), "/m/a.gguf".into()), ("c".into(), "8192".into())] };
        let b = RouterEntry { id: "b".into(), key: "llamacpp-quick-b".into(), options: vec![("model".into(), "/m/b.gguf".into())] };
        let a2 = RouterEntry { id: "a".into(), key: "A".into(), options: vec![("model".into(), "/m/a2.gguf".into())] };
        let ini = preset_ini(&[a, b, a2]);
        assert!(ini.contains("version = 1\n"));
        assert!(ini.contains("[b]\nmodel = /m/b.gguf\n"));
        assert!(ini.contains("[a]\nmodel = /m/a2.gguf\n"), "the later entry with the same id wins:\n{ini}");
        assert!(!ini.contains("/m/a.gguf"));
        assert_eq!(ini.matches("[a]").count(), 1);
    }

    #[test]
    fn router_command_line() {
        let none = RouterSettings::default();
        let a = router_args("/h/llamacpp-router.ini", 9931, Some(&help(ALL)), &none);
        assert_eq!(a, vec!["--models-preset", "/h/llamacpp-router.ini", "--host", "127.0.0.1", "--port", "9931"]);
        let mut h = help(ALL);
        h.flags.insert("--models-memory-margin".into());
        assert!(router_args("/p", 9932, Some(&h), &none).ends_with(&["--models-memory-margin".to_string(), "1024".to_string()]));
        let rs = RouterSettings { models_max: Some(1), host: Some("0.0.0.0".into()), api_key: true, extra_args: vec!["--models-autoload".into()], ..Default::default() };
        let a = router_args("/p", 9931, None, &rs);
        assert_eq!(a, vec!["--models-preset", "/p", "--host", "0.0.0.0", "--port", "9931", "--models-max", "1", "--models-autoload"]);
    }

    #[test]
    fn router_settings_are_checked() {
        let h = help(&["--models-max", "--models-autoload", "--cache-ram", "--sleep-idle-seconds"]);
        assert!(RouterSettings::default().validate(Some(&h)).is_empty());
        let lan = RouterSettings { host: Some("0.0.0.0".into()), ..Default::default() };
        assert!(lan.validate(None).iter().any(|e| e.contains("API key")));
        let bad = RouterSettings { port: Some(80), models_max: Some(0), extra_args: vec!["--port".into(), "1".into(), "--made-up".into()], ..Default::default() };
        let errs = bad.validate(Some(&h));
        assert_eq!(errs.len(), 4, "{errs:?}");
        // The [*] section: only keys the build takes.
        let rs = RouterSettings { sleep_idle_seconds: Some(300), ..Default::default() };
        assert_eq!(rs.global_options(Some(&h), Some(2048)), vec![("cache-ram".to_string(), "2048".to_string()), ("sleep-idle-seconds".to_string(), "300".to_string())]);
        assert!(rs.global_options(None, Some(2048)).is_empty(), "no help, no keys the build may refuse");
        let ini = preset_ini_with(&[], &rs.global_options(Some(&h), None));
        assert!(ini.contains("[*]\nsleep-idle-seconds = 300\n"), "{ini}");
        assert!(!preset_ini(&[]).contains("[*]"));
        assert_eq!(default_cache_ram(true, 24 * 1024), Some(2048));
        assert_eq!(default_cache_ram(true, 64 * 1024), None);
        assert_eq!(default_cache_ram(false, 16 * 1024), None);
    }

    #[test]
    fn model_list() {
        let body = r#"{"data":[
            {"id":"qwen-32k","status":{"value":"loaded","args":[]},"source":"preset","context_length":40960},
            {"id":"b","status":{"value":"unloaded","failed":true,"exit_code":1}},
            {"id":"c","status":{"value":"loading"}},
            {"id":"d","status":{"value":"sleeping"}},
            {"status":{"value":"loaded"}}
        ]}"#;
        let m = parse_models(body).unwrap();
        assert_eq!(m.len(), 4);
        assert_eq!(m[0].state, ModelState::Loaded);
        assert_eq!(m[0].context_length, Some(40960));
        assert_eq!(m[0].source.as_deref(), Some("preset"));
        assert_eq!((m[1].state, m[1].exit_code), (ModelState::Failed, Some(1)));
        assert_eq!(m[2].state, ModelState::Loading);
        assert!(m[3].state.in_memory());
        assert!(parse_models("nope").is_err());
        // The router reports the trained context; the child's -c is the one it runs with
        // (seen on llama.cpp b11541, Windows, 2026-12-19: 262144 listed for a 16K preset; the
        // router writes the long --ctx-size spelling).
        let run = parse_models(r#"{"data":[{"id":"q","status":{"value":"loaded","args":["llama-server","--ctx-size","16384"]},"context_length":262144}]}"#).unwrap();
        assert_eq!(run[0].context_length, Some(16384));
    }

    #[test]
    fn router_props_and_load_answers() {
        assert!(is_router_props(r#"{"role":"router","max_instances":4,"model_path":"none"}"#));
        assert!(!is_router_props(r#"{"model_path":"/m/a.gguf"}"#));
        assert_eq!(load_answer(200, r#"{"success":true}"#), LoadAnswer::Loading);
        assert_eq!(load_answer(400, r#"{"error":{"code":400,"message":"model is already running","type":"invalid_request_error"}}"#), LoadAnswer::AlreadyRunning);
        assert_eq!(load_answer(404, r#"{"error":{"code":404,"message":"model is not found","type":"not_found_error"}}"#), LoadAnswer::NotFound);
        assert!(matches!(load_answer(500, "boom"), LoadAnswer::Failed(m) if m.contains("500")));
    }

    #[test]
    fn preview_steps() {
        let args = router_args("/h/My Anvil/llamacpp-router.ini", 9931, None, &RouterSettings::default());
        let steps = load_steps(Some(("/opt/homebrew/bin/llama-server", &args)), "http://127.0.0.1:9931/", "qwen-32k");
        assert_eq!(steps.len(), 2);
        assert!(steps[0].starts_with("/opt/homebrew/bin/llama-server --models-preset "));
        assert!(steps[0].contains("\"/h/My Anvil/llamacpp-router.ini\"") || steps[0].contains("'/h/My Anvil/llamacpp-router.ini'"), "{}", steps[0]);
        assert_eq!(steps[1], r#"POST http://127.0.0.1:9931/models/load {"model":"qwen-32k"}"#);
        assert_eq!(load_steps(None, "http://127.0.0.1:9931", "a").len(), 1);
        assert!(editor_note("a").contains("\"a\""));
        let e = RouterEntry { id: "a".into(), key: "A".into(), options: vec![("model".into(), "/m/a.gguf".into()), ("c".into(), "8192".into())] };
        assert_eq!(section_text(&e), "[a]\nmodel = /m/a.gguf\nc = 8192");
    }

    #[test]
    fn auto_context_is_pinned_in_the_router() {
        assert_eq!(pinned_context(Some(262_144), true), 32_768);
        assert_eq!(pinned_context(Some(16_384), false), 16_384, "a small model keeps its own context");
        assert_eq!(pinned_context(Some(262_144), false), ROUTER_FALLBACK_CONTEXT, "32K does not fit");
        assert_eq!(pinned_context(None, false), ROUTER_FALLBACK_CONTEXT);
    }

    #[test]
    fn who_gets_its_own_server() {
        let p = profile();
        assert_eq!(own_server_reason(&p, false, true, true), None);
        assert!(own_server_reason(&p, true, true, true).unwrap().contains("benchmarks"));
        assert!(own_server_reason(&Profile { own_server: true, ..p.clone() }, false, true, true).unwrap().contains("own server"));
        assert!(own_server_reason(&p, false, false, true).unwrap().contains("Settings"));
        assert!(own_server_reason(&p, false, true, false).unwrap().contains("update llama.cpp"));
        assert!(own_server_reason(&Profile { engine: EngineKind::LmStudio, ..p }, false, true, true).is_some());
    }

    #[test]
    fn contexts_from_args_and_presets() {
        let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(args_context(&a(&["llama-server", "-m", "x.gguf", "--ctx-size", "32768"])), Some(32768));
        assert_eq!(args_context(&a(&["-c", "8192", "--parallel", "1"])), Some(8192));
        assert_eq!(args_context(&a(&["--ctx-size=4096"])), Some(4096));
        assert_eq!(args_context(&a(&["-c", "0"])), None);
        assert_eq!(args_context(&a(&[])), None);
        let ini = "version = 1\n\n; Anvil run: small a\n[small-a]\nmodel = /m/a.gguf\nc = 8192\n\n[small-b]\nmodel = /m/b.gguf\nctx-size = 32768\n[c]\nmodel = x\n";
        let m = preset_contexts(ini);
        assert_eq!(m.get("small-a"), Some(&8192));
        assert_eq!(m.get("small-b"), Some(&32768));
        assert_eq!(m.get("c"), None);
    }
}
