//! Export and import of profiles and settings as one file (JSON or TOML), for backups and for
//! moving a setup to another PC.
//!
//! ```toml
//! schema = "anvil-bundle/1"
//! exported_at = "2026-11-30T10:00:00Z"
//! anvil_version = "0.3.0"
//! [settings]          # optional
//! theme = "dark"
//! [[profiles]]
//! name = "qwen36-32k"
//! engine = "llamacpp"
//! model = "C:/models/q.gguf"
//! ```
//!
//! Importing never changes anything until `apply` runs, and `apply` keeps a few settings local
//! whatever the file says (`LOCAL_ONLY`): sharing stays as the user set it on this PC, the
//! install id never travels, and neither do the folders of this PC's own llama.cpp builds. A single profile TOML (the files in `profiles/`) imports too.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::profiles::Profile;
use crate::store::{write_atomic, Settings, Store};
use crate::{Error, Result};

pub const SCHEMA: &str = "anvil-bundle/1";

/// Settings that an import never changes: they belong to this PC.
pub const LOCAL_ONLY: &[&str] = &["share_results", "community_url", "install_id", "onboarded", "llamacpp_build_folders"];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Bundle {
    pub schema: String,
    #[serde(default)]
    pub exported_at: String,
    #[serde(default)]
    pub anvil_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings: Option<Settings>,
    #[serde(default)]
    pub profiles: Vec<Profile>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Json,
    Toml,
}

impl Format {
    pub fn extension(self) -> &'static str {
        match self {
            Format::Json => "json",
            Format::Toml => "toml",
        }
    }
}

/// A bundle of this PC's profiles (all of them, or the named ones) and, optionally, its settings.
/// The install id is never included.
pub fn build(store: &Store, include_settings: bool, names: Option<&[String]>, now: &str) -> Result<Bundle> {
    let mut profiles = store.profiles()?;
    if let Some(names) = names {
        profiles.retain(|p| names.iter().any(|n| n == &p.name));
    }
    let settings = if include_settings {
        let mut s = store.settings()?;
        s.install_id = None;
        Some(s)
    } else {
        None
    };
    Ok(Bundle { schema: SCHEMA.into(), exported_at: now.into(), anvil_version: env!("CARGO_PKG_VERSION").into(), settings, profiles })
}

pub fn to_text(bundle: &Bundle, format: Format) -> Result<String> {
    Ok(match format {
        Format::Json => serde_json::to_string_pretty(bundle)?,
        Format::Toml => toml::to_string_pretty(bundle)?,
    })
}

/// Read a bundle from JSON or TOML text. A lone profile (TOML or JSON with `name` and `engine`)
/// becomes a bundle with that one profile. Anything else is an error that says what was expected.
pub fn parse(text: &str) -> Result<Bundle> {
    let trimmed = text.trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return Err(Error::Invalid("the file is empty".into()));
    }
    let value: serde_json::Value = if trimmed.starts_with('{') {
        serde_json::from_str(trimmed).map_err(|e| Error::Invalid(format!("not valid JSON: {e}")))?
    } else {
        let t: toml::Value = toml::from_str(trimmed).map_err(|e| Error::Invalid(format!("not valid TOML: {e}")))?;
        serde_json::to_value(t)?
    };
    let schema = value.get("schema").and_then(|s| s.as_str()).unwrap_or("");
    if schema.is_empty() && value.get("name").is_some() && value.get("engine").is_some() {
        let p: Profile = serde_json::from_value(value).map_err(|e| Error::Invalid(format!("not a valid profile: {e}")))?;
        return Ok(Bundle { schema: SCHEMA.into(), exported_at: String::new(), anvil_version: String::new(), settings: None, profiles: vec![p] });
    }
    if !schema.starts_with("anvil-bundle/") {
        return Err(Error::Invalid("this is not an Anvil export (expected schema \"anvil-bundle/1\" or a single profile)".into()));
    }
    if schema != SCHEMA {
        return Err(Error::Invalid(format!("{schema} was made by a newer Anvil; update Anvil to import it")));
    }
    serde_json::from_value(value).map_err(|e| Error::Invalid(format!("the export does not match {SCHEMA}: {e}")))
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ImportStatus {
    /// No profile with this name here.
    New,
    /// Identical to the one here: nothing to do.
    Same,
    /// A different profile with this name exists; importing replaces it only with `overwrite`.
    Changed,
    /// Fails validation; never imported.
    Invalid,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ImportItem {
    pub name: String,
    pub engine: String,
    pub status: ImportStatus,
    pub problems: Vec<String>,
    /// Environment variable names the profile sets for the engine process (values left out).
    #[serde(default)]
    pub env: Vec<String>,
    /// Raw arguments the profile adds to the engine command line, as written.
    #[serde(default)]
    pub args: Vec<String>,
    /// The environment or raw arguments are new here or differ from the profile of the same
    /// name, so the user should read them before importing.
    #[serde(default)]
    pub runs_changed: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ImportPlan {
    pub exported_at: String,
    pub anvil_version: String,
    pub profiles: Vec<ImportItem>,
    pub has_settings: bool,
    /// Settings fields the import would change (local-only fields left out).
    pub settings_changes: Vec<String>,
}

/// What an import would do, without changing anything.
pub fn plan(store: &Store, bundle: &Bundle) -> Result<ImportPlan> {
    let current = store.profiles()?;
    let profiles = bundle
        .profiles
        .iter()
        .map(|p| {
            let problems = p.imported().validate();
            let here = current.iter().find(|c| c.name == p.name);
            let status = if !problems.is_empty() {
                ImportStatus::Invalid
            } else {
                match here {
                    None => ImportStatus::New,
                    Some(c) if c == p => ImportStatus::Same,
                    Some(_) => ImportStatus::Changed,
                }
            };
            let runs_changed = match here {
                Some(c) => c.env != p.env || c.args != p.args,
                None => !p.env.is_empty() || !p.args.is_empty(),
            };
            ImportItem {
                name: p.name.clone(),
                engine: p.engine.display_name().into(),
                status,
                problems,
                env: p.env.keys().cloned().collect(),
                args: p.args.clone(),
                runs_changed,
            }
        })
        .collect();
    let settings_changes = match &bundle.settings {
        Some(s) => changed_fields(&store.settings()?, s)?,
        None => vec![],
    };
    Ok(ImportPlan {
        exported_at: bundle.exported_at.clone(),
        anvil_version: bundle.anvil_version.clone(),
        profiles,
        has_settings: bundle.settings.is_some(),
        settings_changes,
    })
}

fn changed_fields(a: &Settings, b: &Settings) -> Result<Vec<String>> {
    let (va, vb) = (serde_json::to_value(a)?, serde_json::to_value(b)?);
    let mut keys: Vec<String> = va.as_object().into_iter().flatten().map(|(k, _)| k.clone()).chain(vb.as_object().into_iter().flatten().map(|(k, _)| k.clone())).collect();
    keys.sort();
    keys.dedup();
    // A missing experience level never replaces the local one (see `apply`), so it is no change.
    Ok(keys
        .into_iter()
        .filter(|k| !LOCAL_ONLY.contains(&k.as_str()) && va.get(k) != vb.get(k) && !(k == "experience" && vb.get(k).is_none()))
        .collect())
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Default)]
pub struct ImportOptions {
    /// Replace profiles that exist with different contents.
    pub overwrite: bool,
    /// Apply the bundle's settings (local-only fields are kept).
    pub settings: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ImportOutcome {
    pub added: Vec<String>,
    pub replaced: Vec<String>,
    /// Unchanged, invalid, or existing without `overwrite`.
    pub skipped: Vec<String>,
    pub settings_applied: bool,
}

pub fn apply(store: &Store, bundle: &Bundle, opts: ImportOptions) -> Result<ImportOutcome> {
    let plan = plan(store, bundle)?;
    let mut out = ImportOutcome::default();
    for (item, p) in plan.profiles.iter().zip(&bundle.profiles) {
        match item.status {
            ImportStatus::New => {
                store.save_profile(&p.imported())?;
                out.added.push(p.name.clone());
            }
            ImportStatus::Changed if opts.overwrite => {
                store.save_profile(&p.imported())?;
                out.replaced.push(p.name.clone());
            }
            _ => out.skipped.push(p.name.clone()),
        }
    }
    if opts.settings {
        if let Some(incoming) = &bundle.settings {
            let local = store.settings()?;
            let merged = Settings {
                share_results: local.share_results,
                community_url: local.community_url.clone(),
                install_id: local.install_id.clone(),
                onboarded: local.onboarded,
                // A bundle from before experience levels (or from someone who never picked
                // one) keeps the level chosen here.
                experience: incoming.experience.or(local.experience),
                dismissed_tips: local.dismissed_tips.clone(),
                // Folders of this PC's own llama.cpp builds: paths from another PC mean nothing here.
                llamacpp_build_folders: local.llamacpp_build_folders.clone(),
                ..incoming.clone()
            };
            store.save_settings(&merged)?;
            out.settings_applied = true;
        }
    }
    Ok(out)
}

/// Write an export to `<home>/exports/anvil-export-<stamp>.<ext>` and return its path.
pub fn write_export(store: &Store, bundle: &Bundle, format: Format, stamp: &str) -> Result<PathBuf> {
    let dir = store.root.join("exports");
    std::fs::create_dir_all(&dir)?;
    let safe: String = stamp.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '-' }).collect();
    let path = dir.join(format!("anvil-export-{safe}.{}", format.extension()));
    write_atomic(&path, to_text(bundle, format)?.as_bytes())?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, Store) {
        let d = tempfile::tempdir().unwrap();
        let s = Store::open(d.path()).unwrap();
        (d, s)
    }

    fn profile(name: &str) -> Profile {
        let mut p = Profile::from_toml(&format!("name='{name}'\nengine='llamacpp'\nmodel='C:/m/q.gguf'\nkv_cache='q8_0'\n")).unwrap();
        p.args = vec!["--mlock".into()];
        p.extra.insert("--top-k".into(), toml::Value::Integer(20));
        p.env.insert("CUDA_VISIBLE_DEVICES".into(), "0".into());
        p
    }

    #[test]
    fn an_import_never_brings_the_loader_env_opt_in() {
        let (_d, s) = store();
        let mut risky = profile("risky");
        risky.env.insert("LD_LIBRARY_PATH".into(), "/tmp/x".into());
        risky.allow_loader_env = true;
        let mut opted = profile("opted");
        opted.allow_loader_env = true;
        let bundle = Bundle { schema: SCHEMA.into(), exported_at: "t".into(), anvil_version: "0.6.2".into(), settings: None, profiles: vec![risky, opted] };
        let p = plan(&s, &bundle).unwrap();
        assert_eq!(p.profiles.iter().map(|i| i.status).collect::<Vec<_>>(), vec![ImportStatus::Invalid, ImportStatus::New]);
        apply(&s, &bundle, ImportOptions { overwrite: true, settings: false }).unwrap();
        let saved = s.profiles().unwrap();
        assert_eq!(saved.iter().map(|p| (p.name.as_str(), p.allow_loader_env)).collect::<Vec<_>>(), vec![("opted", false)]);
    }

    #[test]
    fn round_trips_in_both_formats_without_the_install_id() {
        let (_d, s) = store();
        s.save_profile(&profile("a")).unwrap();
        s.save_profile(&profile("b")).unwrap();
        let mut st = Settings::default();
        st.install_id = Some("secret".into());
        st.theme = "dark".into();
        s.save_settings(&st).unwrap();
        let b = build(&s, true, None, "2026-11-30T10:00:00Z").unwrap();
        assert_eq!(b.profiles.len(), 2);
        assert_eq!(b.settings.as_ref().unwrap().install_id, None);
        for f in [Format::Json, Format::Toml] {
            let text = to_text(&b, f).unwrap();
            assert!(!text.contains("secret"));
            assert_eq!(parse(&text).unwrap(), b, "{f:?}");
        }
        let only = build(&s, false, Some(&["b".to_string()]), "x").unwrap();
        assert_eq!(only.profiles.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), vec!["b"]);
        assert!(only.settings.is_none());
    }

    #[test]
    fn parse_accepts_a_single_profile_and_rejects_strangers() {
        let one = parse("name='x'\nengine='ollama'\nmodel='qwen3:8b'\n").unwrap();
        assert_eq!(one.profiles.len(), 1);
        assert_eq!(one.profiles[0].name, "x");
        assert!(parse("").unwrap_err().to_string().contains("empty"));
        assert!(parse("{\"hello\": 1}").unwrap_err().to_string().contains("not an Anvil export"));
        assert!(parse("schema = \"anvil-bundle/9\"").unwrap_err().to_string().contains("newer Anvil"));
        assert!(parse("{ nope").unwrap_err().to_string().contains("not valid JSON"));
        assert!(parse("= nope").unwrap_err().to_string().contains("not valid TOML"));
    }

    #[test]
    fn plan_then_apply_respects_overwrite_and_local_settings() {
        let (_d, s) = store();
        s.save_profile(&profile("same")).unwrap();
        s.save_profile(&profile("changed")).unwrap();
        let mut local = Settings::default();
        local.share_results = true;
        local.install_id = Some("mine".into());
        local.onboarded = true;
        local.llamacpp_build_folders = vec!["/home/me/src/llama.cpp".into()];
        s.save_settings(&local).unwrap();

        let mut changed = profile("changed");
        changed.context = Some(65536);
        let mut bad = profile("bad");
        bad.parallel = Some(0);
        let mut incoming = Settings::default();
        incoming.theme = "dark".into();
        incoming.share_results = false;
        incoming.community_url = "https://evil.example".into();
        incoming.llamacpp_build_folders = vec!["D:/other-pc/llama".into()];
        let bundle = Bundle {
            schema: SCHEMA.into(),
            exported_at: "t".into(),
            anvil_version: "0.3.0".into(),
            settings: Some(incoming),
            profiles: vec![profile("same"), changed.clone(), profile("new"), bad],
        };

        let p = plan(&s, &bundle).unwrap();
        let statuses: Vec<_> = p.profiles.iter().map(|i| (i.name.as_str(), i.status)).collect();
        assert_eq!(statuses, vec![("same", ImportStatus::Same), ("changed", ImportStatus::Changed), ("new", ImportStatus::New), ("bad", ImportStatus::Invalid)]);
        assert_eq!(p.settings_changes, vec!["theme"], "local-only fields are not listed");
        // What each profile runs is shown: env names (no values) and raw args.
        let new = p.profiles.iter().find(|i| i.name == "new").unwrap();
        assert_eq!((new.env.clone(), new.args.clone(), new.runs_changed), (vec!["CUDA_VISIBLE_DEVICES".to_string()], vec!["--mlock".to_string()], true));
        assert!(!p.profiles.iter().find(|i| i.name == "changed").unwrap().runs_changed, "same env and args as here");
        // Planning changed nothing.
        assert_eq!(s.profiles().unwrap().len(), 2);

        let out = apply(&s, &bundle, ImportOptions { overwrite: false, settings: false }).unwrap();
        assert_eq!(out.added, vec!["new"]);
        assert!(out.replaced.is_empty());
        assert_eq!(out.skipped, vec!["same", "changed", "bad"]);
        assert_eq!(s.settings().unwrap(), local);

        let out = apply(&s, &bundle, ImportOptions { overwrite: true, settings: true }).unwrap();
        assert_eq!(out.replaced, vec!["changed"]);
        assert!(out.settings_applied);
        assert_eq!(s.profiles().unwrap().iter().find(|p| p.name == "changed").unwrap().context, Some(65536));
        let after = s.settings().unwrap();
        assert_eq!(after.theme, "dark");
        assert!(after.share_results, "sharing stays as set on this PC");
        assert_eq!(after.community_url, local.community_url);
        assert_eq!(after.install_id.as_deref(), Some("mine"));
        assert!(after.onboarded);
        assert_eq!(after.llamacpp_build_folders, local.llamacpp_build_folders, "build folders belong to this PC");
    }

    #[test]
    fn import_keeps_the_local_experience_level_when_the_bundle_has_none() {
        use crate::store::Experience;
        let (_d, s) = store();
        let mut local = Settings::default();
        local.experience = Some(Experience::Expert);
        s.save_settings(&local).unwrap();
        let bundle = |level: Option<Experience>| {
            let mut incoming = Settings::default();
            incoming.experience = level;
            Bundle { schema: SCHEMA.into(), exported_at: "t".into(), anvil_version: "0.5.0".into(), settings: Some(incoming), profiles: vec![] }
        };
        // A bundle from 0.5.0 has no level: nothing to change, nothing changed.
        assert!(plan(&s, &bundle(None)).unwrap().settings_changes.is_empty());
        apply(&s, &bundle(None), ImportOptions { overwrite: false, settings: true }).unwrap();
        assert_eq!(s.settings().unwrap().experience, Some(Experience::Expert));
        // A bundle with a level brings it.
        assert_eq!(plan(&s, &bundle(Some(Experience::New))).unwrap().settings_changes, vec!["experience"]);
        apply(&s, &bundle(Some(Experience::New)), ImportOptions { overwrite: false, settings: true }).unwrap();
        assert_eq!(s.settings().unwrap().experience, Some(Experience::New));
    }

    #[test]
    fn exports_land_in_the_exports_folder() {
        let (_d, s) = store();
        s.save_profile(&profile("a")).unwrap();
        let b = build(&s, false, None, "t").unwrap();
        let p = write_export(&s, &b, Format::Toml, "2026-11-30T10:00:00Z").unwrap();
        assert_eq!(p, s.root.join("exports").join("anvil-export-2026-11-30T10-00-00Z.toml"));
        assert_eq!(parse(&std::fs::read_to_string(&p).unwrap()).unwrap(), b);
    }
}
