//! Where Anvil keeps its files, and reading/writing them.
//!
//! Layout under the Anvil home (default `~/Anvil`, override with `ANVIL_HOME`):
//! ```text
//! settings.json
//! profiles/<name>.toml
//! results/<id>.json
//! capabilities/probe-<id>.json             (v2 probe history plus legacy latest-only files)
//! models/<publisher>/<repo>/<file>.gguf      (the shared library)
//! engines/llamacpp/<tag>/...                 (engines Anvil installed itself, side by side)
//! logs/<engine key>.log                       (console of engines Anvil started; .prev.log before)
//! downloads.json                              (the download queue, resumed after a restart)
//! hashes.json                                 (SHA-256 cache for model files)
//! card-links.json                             (cards put online, so they can be deleted)
//! ```

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::bench::BenchResult;
use crate::bench::probes::CapabilityReport;
use crate::profiles::Profile;
use crate::{Error, Result};

pub mod audit;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Settings {
    /// Extra folders to scan for GGUF files (besides the library and engines' own folders).
    #[serde(default)]
    pub model_dirs: Vec<String>,
    /// Extra OpenAI-compatible servers to probe (`http://host:port`).
    #[serde(default)]
    pub extra_endpoints: Vec<String>,
    /// Ports probed on 127.0.0.1.
    #[serde(default = "default_ports")]
    pub ports: Vec<u16>,
    /// llama.cpp builds kept outside Anvil: each entry is a folder with `llama-server` in it (or
    /// in `bin/` or `build/bin/`), or a folder with one build per subfolder. Listed next to
    /// Anvil's own builds (`engines::builds`); Anvil never changes or removes them.
    #[serde(default = "legacy_build_folders")]
    pub llamacpp_build_folders: Vec<String>,
    #[serde(default = "default_theme")]
    pub theme: String,
    /// Suite preselected on the Benchmarks page and used by `anvil bench` without `--suite`.
    #[serde(default = "default_suite")]
    pub default_suite: String,
    /// Thinking state preselected for new runs ("off", "on", "default").
    #[serde(default = "default_thinking")]
    pub default_thinking: String,
    /// Opt-in: offer to share results with the community endpoint. Off by default.
    #[serde(default)]
    pub share_results: bool,
    /// Community endpoint (a Convex HTTP actions URL).
    #[serde(default = "default_community_url")]
    pub community_url: String,
    /// Random id for this installation, created the first time a result is shared.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub install_id: Option<String>,
    /// Share of RAM counted as GPU memory on unified-memory machines (Apple Silicon), 0.1 to
    /// 1.0. `None` uses the macOS default of about 75%.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unified_gpu_share: Option<f64>,
    /// The first-run guide was finished or skipped. Settings can open it again.
    #[serde(default)]
    pub onboarded: bool,
    /// How much the app explains. `None` until the user answers (the first-run guide asks;
    /// installs from before 0.5.1 are asked once). Unknown values read as `None`.
    #[serde(default, deserialize_with = "lenient_experience", skip_serializing_if = "Option::is_none")]
    pub experience: Option<Experience>,
    /// Check GitHub for a new Anvil release at start-up and every 6 hours. On by default; the
    /// manual check in Settings works either way.
    #[serde(default = "default_true")]
    pub update_checks: bool,
    /// A system notification when a download, a benchmark or an engine install ends while the
    /// Anvil window is not in front. On by default.
    #[serde(default = "default_true")]
    pub notifications: bool,
    /// llama.cpp profiles and quick launches load into one llama-server router (one URL for every
    /// tool, `engines::router`). On by default; off starts each on a server of its own.
    #[serde(default = "default_true")]
    pub llamacpp_router: bool,
    /// Engines Anvil starts keep running after it closes, and the next session takes them back
    /// (`engines::leftovers`). Off by default: a loaded model holds its memory.
    #[serde(default)]
    pub keep_engines_running: bool,
    /// The router's own options: port, host, API key, models at once, extra flags.
    #[serde(default)]
    pub llamacpp_router_options: crate::engines::router::RouterSettings,
    /// Which llama.cpp builds Install and Update offer: stable releases (default) or nightlies.
    #[serde(default)]
    pub llamacpp_channel: crate::engines::install::LlamaCppChannel,
    /// How model downloads use the network: speed limit, connections, files at once, retries.
    #[serde(default)]
    pub downloads: crate::downloads::DownloadSettings,
    /// Open every editor with its advanced options showing.
    #[serde(default)]
    pub show_advanced: bool,
    /// Built-in default profiles the user hid from the Profiles page ("Restore defaults" brings
    /// them back; see `defaults.rs`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hidden_defaults: Vec<String>,
    /// Tips and advice banners the user dismissed (their ids and titles); the lightbulb in the
    /// status bar lists them and brings them back.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dismissed_tips: Vec<DismissedTip>,
}

/// The user's experience with local models, asked once. It decides how much the UI explains:
/// definitions and tips for newcomers, data instead of explanations for experts.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Experience {
    /// New to local models: explain the words, suggest a first engine and model.
    New,
    /// Uses LM Studio or Ollama: skip the basics, keep suggestions.
    #[serde(rename = "some")]
    Familiar,
    /// Runs llama.cpp themselves: no explanations, advanced options open.
    Expert,
}

/// `experience` as written, or `None` for a value this version does not know (a hand edit, or
/// a level added by a newer Anvil), so one odd field never makes the whole settings file fail.
fn lenient_experience<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Option<Experience>, D::Error> {
    let raw = Option::<serde_json::Value>::deserialize(d)?;
    Ok(match raw.as_ref().and_then(|v| v.as_str()).map(|s| s.trim().to_ascii_lowercase()) {
        Some(s) if s == "new" => Some(Experience::New),
        Some(s) if s == "some" => Some(Experience::Familiar),
        Some(s) if s == "expert" => Some(Experience::Expert),
        _ => None,
    })
}

/// A dismissed tip. The title is kept so the tips list can name it on any page.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DismissedTip {
    pub id: String,
    pub title: String,
}

/// Longest tip id and title kept; anything longer is cut (ids come from the UI).
const TIP_ID_MAX: usize = 200;
const TIP_TITLE_MAX: usize = 200;
/// Most dismissed tips kept; the oldest go first.
const TIPS_MAX: usize = 200;

impl Settings {
    /// Remember that the tip `id` was dismissed. Dismissing it again only updates its title.
    /// Empty ids are ignored.
    pub fn dismiss_tip(&mut self, id: &str, title: &str) {
        let id: String = id.trim().chars().take(TIP_ID_MAX).collect();
        if id.is_empty() {
            return;
        }
        let title: String = title.trim().chars().take(TIP_TITLE_MAX).collect();
        if let Some(t) = self.dismissed_tips.iter_mut().find(|t| t.id == id) {
            t.title = title;
            return;
        }
        self.dismissed_tips.push(DismissedTip { id, title });
        if self.dismissed_tips.len() > TIPS_MAX {
            let extra = self.dismissed_tips.len() - TIPS_MAX;
            self.dismissed_tips.drain(..extra);
        }
    }

    /// Bring back one tip, or all of them with `None`. Returns how many came back.
    pub fn restore_tips(&mut self, id: Option<&str>) -> usize {
        let before = self.dismissed_tips.len();
        match id {
            Some(id) => self.dismissed_tips.retain(|t| t.id != id.trim()),
            None => self.dismissed_tips.clear(),
        }
        before - self.dismissed_tips.len()
    }
}

fn default_true() -> bool {
    true
}

/// Where shared results go unless the user changes it.
pub const DEFAULT_COMMUNITY_URL: &str = "https://dashing-emu-340.convex.site";

fn default_suite() -> String {
    "quick".into()
}
fn default_thinking() -> String {
    "off".into()
}
fn default_community_url() -> String {
    DEFAULT_COMMUNITY_URL.into()
}

fn default_ports() -> Vec<u16> {
    crate::engines::detect::DEFAULT_PORTS.to_vec()
}
fn default_theme() -> String {
    "system".into()
}

/// Settings saved before 0.5.1 have no build folders. Anvil 0.5.0 and older always scanned
/// `C:\ai\llama.cpp` on Windows; when that folder exists it is kept as an ordinary entry the
/// user can remove, so builds there do not vanish on update. New installs start with none.
fn legacy_build_folders() -> Vec<String> {
    let legacy = Path::new(r"C:\ai\llama.cpp");
    if cfg!(windows) && legacy.is_dir() {
        vec![legacy.display().to_string()]
    } else {
        vec![]
    }
}

/// Text from a file without the byte order mark Windows editors (Notepad) put in front, which
/// JSON and TOML parsers refuse.
pub(crate) fn strip_bom(t: &str) -> &str {
    t.strip_prefix('\u{feff}').unwrap_or(t)
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            model_dirs: vec![],
            extra_endpoints: vec![],
            ports: default_ports(),
            llamacpp_build_folders: vec![],
            theme: default_theme(),
            default_suite: default_suite(),
            default_thinking: default_thinking(),
            share_results: false,
            community_url: default_community_url(),
            install_id: None,
            unified_gpu_share: None,
            onboarded: false,
            experience: None,
            update_checks: true,
            notifications: true,
            llamacpp_router: true,
            keep_engines_running: false,
            llamacpp_router_options: Default::default(),
            llamacpp_channel: Default::default(),
            downloads: Default::default(),
            show_advanced: false,
            hidden_defaults: vec![],
            dismissed_tips: vec![],
        }
    }
}

#[derive(Clone, Debug)]
pub struct Store {
    pub root: PathBuf,
    /// Files that could not be read the last time they were listed, and a settings file that
    /// was reset. Shared by clones, so every command sees the same list.
    problems: Arc<Mutex<Vec<StoreProblem>>>,
}

/// A store file that could not be read: it was skipped (profiles, results, capabilities) or,
/// for settings.json, moved aside and reset.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct StoreProblem {
    /// "settings", "profiles", "results" or "capabilities".
    pub area: String,
    /// The file it is about.
    pub file: String,
    pub error: String,
    /// Where the unreadable copy was moved (settings only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub moved_to: Option<String>,
}

/// Settings read-modify-write is serialized across the process, so two commands that save at
/// once (a tip dismiss and a settings save) cannot lose each other's change.
static SETTINGS_LOCK: Mutex<()> = Mutex::new(());

impl Store {
    pub fn default_root() -> PathBuf {
        Self::locate().0
    }

    /// The Anvil home and why it was chosen, from the real environment (see `resolve_root`).
    pub fn locate() -> (PathBuf, HomeSource) {
        let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf));
        resolve_root(std::env::var_os("ANVIL_HOME"), exe_dir.as_deref(), dirs::home_dir())
    }

    pub fn open(root: impl Into<PathBuf>) -> Result<Store> {
        let s = Store { root: root.into(), problems: Arc::default() };
        // A new Anvil home is owner-only on macOS and Linux (it holds tools.json with API keys
        // and the endpoint key file). An existing folder keeps the mode its owner chose.
        #[cfg(unix)]
        if !s.root.exists() {
            use std::os::unix::fs::DirBuilderExt;
            std::fs::DirBuilder::new().recursive(true).mode(0o700).create(&s.root)?;
        }
        for d in [s.profiles_dir(), s.results_dir(), s.models_dir(), s.engines_dir(), s.logs_dir()] {
            std::fs::create_dir_all(&d).map_err(|e| Error::io_at(&d, e))?;
        }
        Ok(s)
    }

    /// Store files that could not be read (see [`StoreProblem`]).
    pub fn problems(&self) -> Vec<StoreProblem> {
        self.problems.lock().map(|p| p.clone()).unwrap_or_default()
    }

    /// Record a problem found outside the store (a download queue that was moved aside).
    pub fn add_problem(&self, p: StoreProblem) {
        if let Ok(mut all) = self.problems.lock() {
            all.retain(|x| !(x.area == p.area && x.file == p.file));
            all.push(p);
        }
    }

    /// Replace the problems of one area with `found` (an area that reads cleanly again clears).
    fn set_problems(&self, area: &str, found: Vec<StoreProblem>) {
        if let Ok(mut p) = self.problems.lock() {
            p.retain(|x| x.area != area);
            p.extend(found);
        }
    }

    pub fn profiles_dir(&self) -> PathBuf {
        self.root.join("profiles")
    }
    pub fn results_dir(&self) -> PathBuf {
        self.root.join("results")
    }
    pub fn models_dir(&self) -> PathBuf {
        self.root.join("models")
    }
    pub fn engines_dir(&self) -> PathBuf {
        self.root.join("engines")
    }
    pub fn logs_dir(&self) -> PathBuf {
        self.root.join("logs")
    }
    pub fn downloads_path(&self) -> PathBuf {
        self.root.join("downloads.json")
    }
    pub fn hashes_path(&self) -> PathBuf {
        self.root.join("hashes.json")
    }

    /// Cards this install put online, newest first.
    pub fn card_links(&self) -> Result<Vec<crate::share::CardLink>> {
        match std::fs::read(self.root.join("card-links.json")) {
            Ok(b) => Ok(serde_json::from_slice(&b)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(e.into()),
        }
    }

    pub fn add_card_link(&self, link: crate::share::CardLink) -> Result<()> {
        let mut all = self.card_links()?;
        all.retain(|l| l.url != link.url);
        all.insert(0, link);
        write_atomic(&self.root.join("card-links.json"), &serde_json::to_vec_pretty(&all)?)
    }

    pub fn remove_card_link(&self, url: &str) -> Result<()> {
        let mut all = self.card_links()?;
        all.retain(|l| l.url != url);
        write_atomic(&self.root.join("card-links.json"), &serde_json::to_vec_pretty(&all)?)
    }

    /// Console log of an engine Anvil started (`key` made safe for a file name).
    pub fn log_path(&self, key: &str) -> PathBuf {
        let safe: String = key.chars().map(|c| if c.is_ascii_alphanumeric() || "._-".contains(c) { c } else { '_' }).collect();
        self.logs_dir().join(format!("{safe}.log"))
    }
    fn settings_path(&self) -> PathBuf {
        self.root.join("settings.json")
    }

    fn settings_backup_path(&self) -> PathBuf {
        self.root.join("settings.json.bak")
    }

    /// The settings. A file that does not parse (an empty file after a power cut, a bad hand
    /// edit) is moved aside to `settings.corrupt-<time>.json`, the last good copy
    /// (`settings.json.bak`) or the defaults are used, and a [`StoreProblem`] tells the UI.
    pub fn settings(&self) -> Result<Settings> {
        let path = self.settings_path();
        match std::fs::read_to_string(&path) {
            Ok(t) => match parse_settings(&t) {
                Ok(s) => Ok(s),
                Err(e) => Ok(self.recover_settings(&path, &e.to_string())),
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Settings::default()),
            Err(e) => Err(Error::io_at(&path, e)),
        }
    }

    fn recover_settings(&self, path: &Path, error: &str) -> Settings {
        let _guard = SETTINGS_LOCK.lock();
        let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
        let aside = self.root.join(format!("settings.corrupt-{stamp}.json"));
        // Another command may have recovered (or saved) it in the meantime.
        if let Ok(s) = std::fs::read_to_string(path).map_err(|_| ()).and_then(|t| parse_settings(&t).map_err(|_| ())) {
            return s;
        }
        let moved = std::fs::rename(path, &aside).is_ok();
        let backup = std::fs::read_to_string(self.settings_backup_path()).ok().and_then(|t| parse_settings(&t).ok());
        let from_backup = backup.is_some();
        let s = backup.unwrap_or_default();
        log::error!(
            "settings.json could not be read ({error}); moved to {}; using {}",
            if moved { aside.display().to_string() } else { "nowhere (rename failed)".into() },
            if from_backup { "settings.json.bak" } else { "the defaults" }
        );
        if let Ok(json) = serde_json::to_string_pretty(&s) {
            let _ = write_atomic(path, json.as_bytes());
        }
        self.set_problems(
            "settings",
            vec![StoreProblem {
                area: "settings".into(),
                file: path.display().to_string(),
                error: format!("{error}; {}", if from_backup { "restored the last good copy" } else { "reset to the defaults" }),
                moved_to: moved.then(|| aside.display().to_string()),
            }],
        );
        s
    }

    pub fn save_settings(&self, s: &Settings) -> Result<()> {
        let _guard = SETTINGS_LOCK.lock();
        self.write_settings(s)
    }

    /// Read, change and save the settings under one lock, so concurrent writers do not lose
    /// each other's change. Returns the saved settings.
    pub fn update_settings(&self, f: impl FnOnce(&mut Settings)) -> Result<Settings> {
        let mut s = self.settings()?;
        let _guard = SETTINGS_LOCK.lock();
        // Re-read under the lock: `settings()` may have recovered a corrupt file, which takes
        // the lock itself.
        if let Ok(t) = std::fs::read_to_string(self.settings_path()) {
            if let Ok(fresh) = parse_settings(&t) {
                s = fresh;
            }
        }
        f(&mut s);
        self.write_settings(&s)?;
        Ok(s)
    }

    fn write_settings(&self, s: &Settings) -> Result<()> {
        let path = self.settings_path();
        // Keep the previous good copy to fall back to (see `settings`).
        if let Ok(t) = std::fs::read_to_string(&path) {
            if parse_settings(&t).is_ok() {
                let _ = write_atomic(&self.settings_backup_path(), t.as_bytes());
            }
        }
        write_atomic(&path, serde_json::to_string_pretty(s)?.as_bytes())
    }

    pub fn profiles(&self) -> Result<Vec<Profile>> {
        let mut out = Vec::new();
        let mut skipped = Vec::new();
        let dir = self.profiles_dir();
        for e in std::fs::read_dir(&dir).map_err(|e| Error::io_at(&dir, e))?.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) == Some("toml") {
                match std::fs::read_to_string(&p).map_err(Error::from).and_then(|t| Profile::from_toml(&t)) {
                    Ok(prof) => out.push(prof),
                    Err(err) => skipped.push(skipped_file("profiles", &p, &err)),
                }
            }
        }
        self.set_problems("profiles", skipped);
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    }

    pub fn save_profile(&self, p: &Profile) -> Result<()> {
        let problems = p.validate();
        if !problems.is_empty() {
            return Err(Error::Invalid(problems.join("; ")));
        }
        // Windows and macOS file names ignore case: "Coder" would silently replace "coder".
        if let Some(other) = self.profiles()?.into_iter().find(|o| o.name != p.name && o.name.eq_ignore_ascii_case(&p.name)) {
            return Err(Error::Invalid(format!("a profile named \"{}\" already exists; pick another name or rename that one", other.name)));
        }
        // A file that does not parse is not in `profiles()`, but it still owns the name on disk.
        let file = format!("{}.toml", p.name);
        let dir = self.profiles_dir();
        for e in std::fs::read_dir(&dir).map_err(|e| Error::io_at(&dir, e))?.flatten() {
            let n = e.file_name().to_string_lossy().to_string();
            if n.eq_ignore_ascii_case(&file) {
                let readable = std::fs::read_to_string(e.path()).map_err(Error::from).and_then(|t| Profile::from_toml(&t));
                match readable {
                    Ok(o) if o.name == p.name => {}
                    Ok(o) if !o.name.eq_ignore_ascii_case(&p.name) => {}
                    Ok(o) => return Err(Error::Invalid(format!("a profile named \"{}\" already exists; pick another name or rename that one", o.name))),
                    Err(err) => {
                        return Err(Error::Invalid(format!(
                            "{} exists but could not be read ({err}); fix or remove it first, or pick another name",
                            e.path().display()
                        )))
                    }
                }
            }
        }
        write_atomic(&self.profiles_dir().join(format!("{}.toml", p.name)), p.to_toml()?.as_bytes())
    }

    pub fn delete_profile(&self, name: &str) -> Result<()> {
        check_name(name)?;
        let p = self.profiles_dir().join(format!("{name}.toml"));
        if p.exists() {
            std::fs::remove_file(p)?;
        }
        Ok(())
    }

    pub fn save_result(&self, r: &BenchResult) -> Result<PathBuf> {
        check_name(&r.id)?;
        let p = self.results_dir().join(format!("{}.json", r.id));
        write_atomic(&p, serde_json::to_string_pretty(r)?.as_bytes())?;
        Ok(p)
    }

    /// All results, newest first. Files that do not parse as `anvil-result/1` are skipped and
    /// listed in [`Store::problems`].
    pub fn results(&self) -> Result<Vec<BenchResult>> {
        let mut out: Vec<BenchResult> = Vec::new();
        let mut skipped = Vec::new();
        let dir = self.results_dir();
        for e in std::fs::read_dir(&dir).map_err(|e| Error::io_at(&dir, e))?.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) == Some("json") {
                match std::fs::read_to_string(&p).map_err(Error::from).and_then(|t| Ok(serde_json::from_str::<BenchResult>(strip_bom(&t))?)) {
                    Ok(mut r) => {
                        // Older runs kept the raw readings. Recover GPU power without rewriting the file.
                        if let Some(gpu) = &mut r.gpu {
                            gpu.refresh_power();
                        }
                        out.push(r);
                    }
                    Err(err) => skipped.push(skipped_file("results", &p, &err)),
                }
            }
        }
        self.set_problems("results", skipped);
        out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(out)
    }

    /// Read one saved result by its own ID. A renamed file cannot stand in for the baseline.
    pub fn result(&self, id: &str) -> Result<BenchResult> {
        check_name(id)?;
        let path = self.results_dir().join(format!("{id}.json"));
        let data = std::fs::read_to_string(&path).map_err(|e| Error::io_at(&path, e))?;
        let result: BenchResult = serde_json::from_str(strip_bom(&data))?;
        if result.id != id {
            return Err(Error::Invalid("The saved result ID changed. Reopen the result.".into()));
        }
        Ok(result)
    }

    pub fn delete_result(&self, id: &str) -> Result<()> {
        check_name(id)?;
        let p = self.results_dir().join(format!("{id}.json"));
        if p.exists() {
            std::fs::remove_file(p)?;
        }
        Ok(())
    }

    /// Finished tunes (`crate::tune::TuneReport`), one JSON file each.
    pub fn tuning_dir(&self) -> PathBuf {
        self.root.join("tuning")
    }

    pub fn save_tune(&self, r: &crate::tune::TuneReport) -> Result<PathBuf> {
        check_name(&r.id)?;
        let dir = self.tuning_dir();
        std::fs::create_dir_all(&dir).map_err(|e| Error::io_at(&dir, e))?;
        let p = dir.join(format!("{}.json", r.id));
        write_atomic(&p, serde_json::to_string_pretty(r)?.as_bytes())?;
        Ok(p)
    }

    /// Saved tunes, newest first. Unreadable files are skipped.
    pub fn tunes(&self) -> Result<Vec<crate::tune::TuneReport>> {
        let dir = self.tuning_dir();
        let mut out: Vec<crate::tune::TuneReport> = Vec::new();
        if !dir.exists() {
            return Ok(out);
        }
        for e in std::fs::read_dir(&dir).map_err(|e| Error::io_at(&dir, e))?.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) == Some("json") {
                if let Ok(r) = std::fs::read_to_string(&p).map_err(Error::from).and_then(|t| Ok(serde_json::from_str(strip_bom(&t))?)) {
                    out.push(r);
                }
            }
        }
        out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(out)
    }

    pub fn capabilities_dir(&self) -> PathBuf {
        self.root.join("capabilities")
    }

    /// Keep each new probe. Sanitized model names are neither unique nor
    /// stable enough to identify a measurement. Leave old files untouched.
    pub fn save_capability(&self, r: &CapabilityReport) -> Result<PathBuf> {
        let dir = self.capabilities_dir();
        std::fs::create_dir_all(&dir).map_err(|e| Error::io_at(&dir, e))?;
        if r.schema_version == crate::bench::probes::CAPABILITY_SCHEMA {
            let path = dir.join(format!("probe-{}.json", uuid::Uuid::new_v4()));
            write_atomic(&path, serde_json::to_string_pretty(r)?.as_bytes())?;
            return Ok(path);
        }
        let engine = r.engine.map(|e| serde_json::to_value(e).ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_default()).unwrap_or_else(|| "unknown".into());
        let name: String = format!("{engine}-{}", r.model)
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' { c } else { '-' })
            .take(100)
            .collect();
        check_name(&name)?;
        let p = self.capabilities_dir().join(format!("{name}.json"));
        write_atomic(&p, serde_json::to_string_pretty(r)?.as_bytes())?;
        Ok(p)
    }

    /// Every stored capability probe, newest first. Unreadable files are skipped and listed in
    /// [`Store::problems`].
    pub fn capabilities(&self) -> Result<Vec<CapabilityReport>> {
        let mut out: Vec<CapabilityReport> = Vec::new();
        let dir = self.capabilities_dir();
        if !dir.exists() {
            return Ok(out);
        }
        let mut skipped = Vec::new();
        for e in std::fs::read_dir(&dir).map_err(|e| Error::io_at(&dir, e))?.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) == Some("json") {
                match std::fs::read_to_string(&p).map_err(Error::from).and_then(|t| Ok(serde_json::from_str(strip_bom(&t))?)) {
                    Ok(r) => out.push(r),
                    Err(err) => skipped.push(skipped_file("capabilities", &p, &err)),
                }
            }
        }
        self.set_problems("capabilities", skipped);
        out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(out)
    }
}

/// Why the Anvil home is where it is.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum HomeSource {
    /// The `ANVIL_HOME` environment variable.
    Env,
    /// Portable mode: a `portable.flag` file next to the executable.
    Portable,
    /// `~/Anvil`.
    Default,
}

/// The marker file that turns on portable mode when it sits next to the Anvil executable.
pub const PORTABLE_FLAG: &str = "portable.flag";
/// The data folder used in portable mode, next to the executable.
pub const PORTABLE_DIR: &str = "AnvilData";

/// Pick the Anvil home, in this order: `ANVIL_HOME` when set and not empty; then portable mode,
/// `<exe dir>/AnvilData` when `<exe dir>/portable.flag` exists; then `<home>/Anvil`.
pub fn resolve_root(env: Option<std::ffi::OsString>, exe_dir: Option<&Path>, home: Option<PathBuf>) -> (PathBuf, HomeSource) {
    if let Some(p) = env.filter(|p| !p.is_empty()) {
        return (PathBuf::from(p), HomeSource::Env);
    }
    if let Some(dir) = exe_dir {
        if dir.join(PORTABLE_FLAG).is_file() {
            return (dir.join(PORTABLE_DIR), HomeSource::Portable);
        }
    }
    (home.unwrap_or_else(|| PathBuf::from(".")).join("Anvil"), HomeSource::Default)
}

fn check_name(name: &str) -> Result<()> {
    if name.is_empty() || name.contains(['/', '\\']) || name.contains("..") {
        return Err(Error::Invalid(format!("invalid name '{name}'")));
    }
    Ok(())
}

/// The last `n` lines of a text file (empty when it does not exist). Reads at most the last
/// 256 KiB, so a huge log stays cheap.
pub fn tail_lines(path: &Path, n: usize) -> Vec<String> {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(path) else { return vec![] };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let start = len.saturating_sub(256 << 10);
    if f.seek(SeekFrom::Start(start)).is_err() {
        return vec![];
    }
    let mut buf = Vec::new();
    let _ = f.read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf);
    let mut lines: Vec<&str> = text.lines().collect();
    if start > 0 && !lines.is_empty() {
        lines.remove(0); // probably cut in the middle
    }
    lines[lines.len().saturating_sub(n)..].iter().map(|s| s.to_string()).collect()
}

/// Parse settings.json text and apply the upgrades older files need.
fn parse_settings(t: &str) -> Result<Settings> {
    let mut s: Settings = serde_json::from_str(strip_bom(t))?;
    s.ports = crate::engines::detect::upgrade_ports(&s.ports);
    // 0.2 builds saved this placeholder before the real deployment existed.
    if s.community_url.trim_end_matches('/') == "https://anvil-results.convex.site" {
        s.community_url = DEFAULT_COMMUNITY_URL.into();
    }
    Ok(s)
}

fn skipped_file(area: &str, path: &Path, err: &Error) -> StoreProblem {
    log::warn!("skipped {}: {err}", path.display());
    StoreProblem { area: area.into(), file: path.display().to_string(), error: err.to_string(), moved_to: None }
}

/// Write a file so a crash or power cut leaves either the old or the new content: write a
/// temporary file with a name of its own, flush it to disk, then rename it over the target.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let tmp = path.with_file_name(format!(".{name}.{}-{}.tmp", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    let res = (|| {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, path)
    })();
    if let Err(e) = res {
        let _ = std::fs::remove_file(&tmp);
        return Err(Error::Other(format!("could not write {}: {e}", path.display())));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn card_links_are_kept_newest_first_and_removed() {
        let d = tempfile::tempdir().unwrap();
        let s = Store::open(d.path()).unwrap();
        assert!(s.card_links().unwrap().is_empty());
        let link = |id: &str| crate::share::CardLink { id: id.into(), url: format!("https://x.convex.site/c/{id}"), server: "https://x.convex.site".into(), card: "m=Q".into(), title: "Q".into(), made_at: "2026-12-23".into() };
        for id in ["a", "b", "a"] {
            s.add_card_link(link(id)).unwrap();
        }
        let ids = |s: &Store| s.card_links().unwrap().into_iter().map(|l| l.id).collect::<Vec<_>>();
        assert_eq!(ids(&s), ["a", "b"], "the same link is kept once");
        s.remove_card_link("https://x.convex.site/c/a").unwrap();
        assert_eq!(ids(&s), ["b"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_new_home_is_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        let root = d.path().join("Anvil");
        super::Store::open(&root).unwrap();
        assert_eq!(std::fs::metadata(&root).unwrap().permissions().mode() & 0o777, 0o700);
    }

    #[test]
    fn tips_are_dismissed_once_and_restored() {
        let mut s = Settings::default();
        s.dismiss_tip("storage:fastest", "Keep models on C:");
        s.dismiss_tip("storage:fastest", "Keep models on D:");
        s.dismiss_tip("  ", "ignored");
        s.dismiss_tip("builds:note", "About this data");
        assert_eq!(s.dismissed_tips.len(), 2);
        assert_eq!(s.dismissed_tips[0].title, "Keep models on D:", "a second dismissal updates the title");
        assert_eq!(s.restore_tips(Some("builds:note")), 1);
        assert_eq!(s.restore_tips(Some("nope")), 0);
        s.dismiss_tip("a", "A");
        assert_eq!(s.restore_tips(None), 2);
        assert!(s.dismissed_tips.is_empty());
    }

    #[test]
    fn dismissed_tips_are_capped_and_round_trip() {
        let mut s = Settings::default();
        for i in 0..(TIPS_MAX + 5) {
            s.dismiss_tip(&format!("tip-{i}"), "t");
        }
        assert_eq!(s.dismissed_tips.len(), TIPS_MAX);
        assert_eq!(s.dismissed_tips[0].id, "tip-5", "the oldest go first");
        let back: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
        assert_eq!(back.dismissed_tips, s.dismissed_tips);
        // Settings files from before this field still load.
        let old: Settings = serde_json::from_str("{}").unwrap();
        assert!(old.dismissed_tips.is_empty());
    }

    use super::*;
    use crate::engines::EngineKind;

    #[test]
    fn files_saved_with_a_byte_order_mark_still_load() {
        let d = tempfile::tempdir().unwrap();
        let s = Store::open(d.path()).unwrap();
        // Notepad on Windows saves UTF-8 with a BOM; serde_json and toml refuse it as is.
        std::fs::write(d.path().join("settings.json"), "\u{feff}{\"theme\":\"dark\",\"ports\":[1234]}").unwrap();
        assert_eq!(s.settings().unwrap().theme, "dark");
        let p = Profile::from_toml("\u{feff}name = \"a\"\nengine = \"llamacpp\"\nmodel = \"m.gguf\"\n").unwrap();
        assert_eq!(p.name, "a");
    }

    #[test]
    fn build_folders_start_empty_and_round_trip() {
        assert!(Settings::default().llamacpp_build_folders.is_empty());
        let old: Settings = serde_json::from_str(r#"{"theme":"dark"}"#).unwrap();
        if !cfg!(windows) {
            assert!(old.llamacpp_build_folders.is_empty(), "the old C:\\ai folder only matters on Windows");
        }
        let mut st = Settings::default();
        st.llamacpp_build_folders = vec!["/home/me/src/llama.cpp".into()];
        let back: Settings = serde_json::from_str(&serde_json::to_string(&st).unwrap()).unwrap();
        assert_eq!(back.llamacpp_build_folders, st.llamacpp_build_folders);
        let cleared: Settings = serde_json::from_str(r#"{"llamacpp_build_folders":[]}"#).unwrap();
        assert!(cleared.llamacpp_build_folders.is_empty(), "an emptied list stays empty");
    }

    #[test]
    fn settings_default_then_round_trip() {
        let d = tempfile::tempdir().unwrap();
        let s = Store::open(d.path()).unwrap();
        assert_eq!(s.settings().unwrap(), Settings::default());
        let mut st = Settings::default();
        st.model_dirs.push("D:/models".into());
        s.save_settings(&st).unwrap();
        assert_eq!(s.settings().unwrap(), st);
    }

    #[test]
    fn old_settings_files_get_new_defaults() {
        let s: Settings = serde_json::from_str(r#"{"model_dirs":[],"extra_endpoints":[],"ports":[1234],"theme":"dark"}"#).unwrap();
        assert_eq!(s.default_suite, "quick");
        assert_eq!(s.default_thinking, "off");
        assert!(!s.share_results);
        assert_eq!(s.community_url, DEFAULT_COMMUNITY_URL);
        assert_eq!(s.install_id, None);
    }

    #[test]
    fn new_settings_fields_default_safely() {
        let s: Settings = serde_json::from_str(r#"{"theme":"dark"}"#).unwrap();
        assert!(!s.onboarded);
        assert!(s.update_checks, "update checks stay on for existing installs");
        assert!(s.notifications, "notifications are on for existing installs");
        assert!(!s.show_advanced);
        let mut st = Settings::default();
        st.update_checks = false;
        let back: Settings = serde_json::from_str(&serde_json::to_string(&st).unwrap()).unwrap();
        assert!(!back.update_checks);
    }

    #[test]
    fn experience_round_trips_and_old_files_load_without_it() {
        // Before 0.5.1: no field, so the level is unknown (the UI asks once).
        let old: Settings = serde_json::from_str(r#"{"theme":"dark","onboarded":true}"#).unwrap();
        assert_eq!(old.experience, None);
        assert!(old.onboarded);
        // Unset is not written, so older Anvil versions read the file as before.
        assert!(!serde_json::to_string(&Settings::default()).unwrap().contains("experience"));
        for (level, text) in [(Experience::New, "new"), (Experience::Familiar, "some"), (Experience::Expert, "expert")] {
            let mut st = Settings::default();
            st.experience = Some(level);
            let json = serde_json::to_string(&st).unwrap();
            assert!(json.contains(&format!(r#""experience":"{text}""#)), "{json}");
            let back: Settings = serde_json::from_str(&json).unwrap();
            assert_eq!(back.experience, Some(level));
        }
        // Through the store, with and without the field.
        let d = tempfile::tempdir().unwrap();
        let store = Store::open(d.path()).unwrap();
        let mut st = Settings::default();
        st.experience = Some(Experience::Expert);
        store.save_settings(&st).unwrap();
        assert_eq!(store.settings().unwrap().experience, Some(Experience::Expert));
        st.experience = None;
        store.save_settings(&st).unwrap();
        assert_eq!(store.settings().unwrap().experience, None);
        // Odd values never break the file: case is ignored, unknown values read as unset.
        let caps: Settings = serde_json::from_str(r#"{"experience":"Expert"}"#).unwrap();
        assert_eq!(caps.experience, Some(Experience::Expert));
        for odd in [r#"{"experience":"guru"}"#, r#"{"experience":null}"#, r#"{"experience":3}"#] {
            let s: Settings = serde_json::from_str(odd).unwrap();
            assert_eq!(s.experience, None, "{odd}");
        }
    }

    #[test]
    fn home_resolution_order() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("app");
        std::fs::create_dir_all(&exe).unwrap();
        let home = Some(d.path().join("me"));
        // Default: ~/Anvil.
        assert_eq!(resolve_root(None, Some(&exe), home.clone()), (d.path().join("me").join("Anvil"), HomeSource::Default));
        // An empty ANVIL_HOME is ignored.
        assert_eq!(resolve_root(Some("".into()), Some(&exe), home.clone()).1, HomeSource::Default);
        // portable.flag next to the executable.
        std::fs::write(exe.join(PORTABLE_FLAG), "").unwrap();
        assert_eq!(resolve_root(None, Some(&exe), home.clone()), (exe.join("AnvilData"), HomeSource::Portable));
        // ANVIL_HOME wins over portable mode.
        assert_eq!(resolve_root(Some("E:/anvil".into()), Some(&exe), home.clone()), (PathBuf::from("E:/anvil"), HomeSource::Env));
        // A folder named portable.flag does not count.
        let exe2 = d.path().join("app2");
        std::fs::create_dir_all(exe2.join(PORTABLE_FLAG)).unwrap();
        assert_eq!(resolve_root(None, Some(&exe2), home).1, HomeSource::Default);
    }

    #[test]
    fn log_paths_and_tails() {
        let d = tempfile::tempdir().unwrap();
        let s = Store::open(d.path()).unwrap();
        let p = s.log_path("qwen/../x y");
        assert_eq!(p.file_name().unwrap().to_str().unwrap(), "qwen_.._x_y.log");
        assert!(p.starts_with(s.logs_dir()));
        assert!(tail_lines(&p, 3).is_empty());
        std::fs::write(&p, "a\nb\nc\nd\n").unwrap();
        assert_eq!(tail_lines(&p, 2), vec!["c", "d"]);
        assert_eq!(tail_lines(&p, 10).len(), 4);
    }

    #[test]
    fn profiles_crud_and_validation() {
        let d = tempfile::tempdir().unwrap();
        let s = Store::open(d.path()).unwrap();
        let p = Profile::from_toml("name='a'\nengine='ollama'\nmodel='qwen3:8b'\n").unwrap();
        s.save_profile(&p).unwrap();
        assert_eq!(s.profiles().unwrap(), vec![p.clone()]);
        let mut bad = p.clone();
        bad.parallel = Some(0);
        assert!(s.save_profile(&bad).is_err());
        s.delete_profile("a").unwrap();
        assert!(s.profiles().unwrap().is_empty());
        assert!(s.delete_profile("../x").is_err());
        let _ = EngineKind::Ollama;
    }

    #[test]
    fn legacy_capabilities_keep_the_latest_per_engine_and_model() {
        let d = tempfile::tempdir().unwrap();
        let s = Store::open(d.path()).unwrap();
        assert!(s.capabilities().unwrap().is_empty());
        let mut r = CapabilityReport { engine: Some(EngineKind::LmStudio), model: "unsloth/Qwen3.6".into(), created_at: "2026-11-28T10:00:00Z".into(), ..Default::default() };
        s.save_capability(&r).unwrap();
        r.created_at = "2026-11-29T10:00:00Z".into();
        s.save_capability(&r).unwrap();
        let mut other = r.clone();
        other.engine = Some(EngineKind::Strata);
        other.created_at = "2026-11-27T10:00:00Z".into();
        s.save_capability(&other).unwrap();
        let all = s.capabilities().unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].created_at, "2026-11-29T10:00:00Z");
        assert!(s.capabilities_dir().join("lmstudio-unsloth-Qwen3.6.json").exists());
    }

    #[test]
    fn keeps_capability_reruns_and_legacy_files_even_for_colliding_model_slugs() {
        let d = tempfile::tempdir().unwrap();
        let s = Store::open(d.path()).unwrap();
        let mut r = CapabilityReport {
            schema_version: "anvil-capability/1".into(),
            engine: Some(EngineKind::LmStudio),
            model: "private/model".into(),
            created_at: "2026-12-27T09:59:00Z".into(),
            ..Default::default()
        };
        let legacy = s.save_capability(&r).unwrap();
        let before = std::fs::read(&legacy).unwrap();
        r.schema_version = crate::bench::probes::CAPABILITY_SCHEMA.into();
        r.created_at = "2026-12-27T10:00:00Z".into();
        let first = s.save_capability(&r).unwrap();
        let second = s.save_capability(&r).unwrap();
        assert_ne!(first, second);
        assert!(!first.file_name().unwrap().to_string_lossy().contains("private"));
        r.model = "private-model".into();
        s.save_capability(&r).unwrap();
        let all = s.capabilities().unwrap();
        assert_eq!(all.len(), 4);
        assert_eq!(std::fs::read(&legacy).unwrap(), before);
        assert!(all.last().unwrap().evidence.is_none());
    }

    #[test]
    fn corrupt_settings_are_moved_aside_and_the_backup_is_used() {
        let d = tempfile::tempdir().unwrap();
        let s = Store::open(d.path()).unwrap();
        // No backup yet: an empty file (power cut) resets to the defaults.
        std::fs::write(d.path().join("settings.json"), "").unwrap();
        assert_eq!(s.settings().unwrap(), Settings::default());
        let probs = s.problems();
        assert_eq!(probs.len(), 1);
        assert_eq!(probs[0].area, "settings");
        let aside = PathBuf::from(probs[0].moved_to.clone().unwrap());
        assert!(aside.exists());
        // The reset file now reads cleanly.
        assert_eq!(s.settings().unwrap(), Settings::default());

        // Two saves leave the first as settings.json.bak; a broken file then falls back to it.
        let mut a = Settings::default();
        a.theme = "light".into();
        s.save_settings(&a).unwrap();
        let mut b = a.clone();
        b.theme = "dark".into();
        s.save_settings(&b).unwrap();
        std::fs::write(d.path().join("settings.json"), "{ not json").unwrap();
        assert_eq!(s.settings().unwrap().theme, "light");
        assert!(s.problems()[0].error.contains("last good copy"));
        // No temporary files are left behind.
        assert!(std::fs::read_dir(d.path()).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().ends_with(".tmp")));
    }

    #[test]
    fn concurrent_settings_updates_keep_every_change() {
        let d = tempfile::tempdir().unwrap();
        let s = Store::open(d.path()).unwrap();
        let hs: Vec<_> = (0..8)
            .map(|i| {
                let s = s.clone();
                std::thread::spawn(move || {
                    s.update_settings(|st| st.dismiss_tip(&format!("t{i}"), "x")).unwrap();
                })
            })
            .collect();
        for h in hs {
            h.join().unwrap();
        }
        assert_eq!(s.settings().unwrap().dismissed_tips.len(), 8);
    }

    #[test]
    fn legacy_power_is_recovered_without_modifying_the_result() {
        use crate::bench::gpu::{GpuSample, GpuTimeline};
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        let sample = |t_s| GpuSample { t_s, power_w: Some(180.), ..Default::default() };
        let gpu = GpuTimeline { interval_s: 1., samples: vec![sample(0.), sample(1.)], ..Default::default() };
        let result = BenchResult { id: "legacy".into(), gpu: Some(gpu), ..Default::default() };
        let file = store.save_result(&result).unwrap();
        let original = std::fs::read(&file).unwrap();
        let read = store.results().unwrap().pop().unwrap();
        let report = crate::bench::report::to_markdown(&read);
        assert!(report.contains("180.0 W mean, estimated 0.050 Wh over 1.0 s sampled"));
        assert_eq!(original, std::fs::read(file).unwrap());
    }

    #[test]
    fn unreadable_profiles_and_results_are_reported_and_keep_their_name() {
        let d = tempfile::tempdir().unwrap();
        let s = Store::open(d.path()).unwrap();
        std::fs::write(s.profiles_dir().join("coder.toml"), "name='coder'\nengine='nope'\nmodel='x'\n").unwrap();
        std::fs::write(s.results_dir().join("r1.json"), "{").unwrap();
        assert!(s.profiles().unwrap().is_empty());
        assert!(s.results().unwrap().is_empty());
        let probs = s.problems();
        assert_eq!(probs.len(), 2);
        assert!(probs.iter().any(|p| p.area == "profiles" && p.file.ends_with("coder.toml")));
        assert!(probs.iter().any(|p| p.area == "results" && p.file.ends_with("r1.json")));
        // Saving "Coder" must not overwrite the unreadable coder.toml.
        let p = Profile::from_toml("name='Coder'\nengine='ollama'\nmodel='qwen3:8b'\n").unwrap();
        if cfg!(any(windows, target_os = "macos")) {
            assert!(s.save_profile(&p).is_err());
        }
        let same = Profile::from_toml("name='coder'\nengine='ollama'\nmodel='qwen3:8b'\n").unwrap();
        assert!(s.save_profile(&same).is_err());
        // Fixing the file clears the problem.
        std::fs::remove_file(s.profiles_dir().join("coder.toml")).unwrap();
        s.profiles().unwrap();
        assert!(s.problems().iter().all(|p| p.area != "profiles"));
    }

    #[test]
    fn io_errors_name_the_path() {
        let d = tempfile::tempdir().unwrap();
        let target = d.path().join("missing-dir").join("f.json");
        let e = write_atomic(&target, b"x").unwrap_err().to_string();
        assert!(e.contains("f.json"), "{e}");
    }
}
