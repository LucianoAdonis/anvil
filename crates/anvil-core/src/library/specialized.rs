//! Specialized models: open models that do one job (images, OCR, speech, embeddings, vision,
//! code completion, translation and classification), kept apart from the general Model Hub.
//! The dataset (`data/specialized.json`) is bundled into the binary and can be refreshed from
//! GitHub like the hub; a refreshed copy is cached in the Anvil home. Schema: `docs/SPECIALIZED.md`.
//!
//! Everything here is pure except `refresh`, which only fetches and then calls `store_refreshed`.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::catalog::{fit_label, FitLabel};
use crate::{Error, Result};

/// The dataset shipped with this build.
pub const BUNDLED_JSON: &str = include_str!("../../../../data/specialized.json");
/// Where `refresh` fetches the latest dataset from (the same file on `main`).
pub const REMOTE_URL: &str = "https://raw.githubusercontent.com/LucianoAdonis/anvil/main/data/specialized.json";
/// Highest `schema` this build understands.
pub const SCHEMA: u32 = 1;
/// Valid `license.commercial` values.
pub const COMMERCIAL: [&str; 3] = ["yes", "restricted", "no"];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SpecializedData {
    pub schema: u32,
    pub version: String,
    pub updated: String,
    pub categories: Vec<Category>,
    pub models: Vec<SpecializedModel>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Category {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct License {
    pub id: String,
    /// "yes", "restricted" or "no".
    pub commercial: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Vram {
    /// GB needed on a GPU at `precision`; `None` when unknown.
    pub gb: Option<f64>,
    #[serde(default)]
    pub precision: Option<String>,
    /// Runs at a usable speed on the CPU alone.
    #[serde(default)]
    pub cpu_ok: bool,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RunStep {
    pub runtime: String,
    #[serde(default)]
    pub url: Option<String>,
    pub steps: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DownloadFile {
    pub path: String,
    pub bytes: u64,
    /// model, mmproj, text_encoder, vae, lora, config, tokenizer, voices or other.
    #[serde(default)]
    pub role: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DownloadOption {
    pub label: String,
    pub repo: String,
    #[serde(default)]
    pub gated: bool,
    /// Sum of `files`.
    pub bytes: u64,
    pub files: Vec<DownloadFile>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Popularity {
    pub hf_downloads_30d: Option<u64>,
    #[serde(default)]
    pub likes: Option<u64>,
    pub source_url: String,
    pub as_of: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Link {
    pub label: String,
    pub url: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SpecializedModel {
    pub id: String,
    pub name: String,
    pub publisher: String,
    pub category: String,
    pub tasks: Vec<String>,
    pub summary: String,
    #[serde(default)]
    pub good_at: Vec<String>,
    #[serde(default)]
    pub limits: Vec<String>,
    pub params_b: Option<f64>,
    #[serde(default)]
    pub released: Option<String>,
    pub license: License,
    pub vram: Vram,
    pub run: Vec<RunStep>,
    pub downloads: Vec<DownloadOption>,
    pub popularity: Popularity,
    #[serde(default)]
    pub links: Vec<Link>,
    #[serde(default)]
    pub notes: String,
}

/// Parse and check a dataset: known schema, unique category and model ids, every model in a known
/// category, a known commercial value with a note when it is not "yes", and download sums.
pub fn parse(body: &str) -> Result<SpecializedData> {
    let data: SpecializedData = serde_json::from_str(body)?;
    let bad = |m: String| Err(Error::Parse(m));
    if data.schema == 0 || data.schema > SCHEMA {
        return bad(format!("unsupported specialized schema {}", data.schema));
    }
    if data.models.is_empty() || data.categories.is_empty() {
        return bad("specialized list has no models or categories".into());
    }
    let mut cats: Vec<&str> = data.categories.iter().map(|c| c.id.as_str()).collect();
    cats.sort_unstable();
    let mut ids: Vec<&str> = data.models.iter().map(|m| m.id.as_str()).collect();
    ids.sort_unstable();
    if cats.windows(2).any(|w| w[0] == w[1]) || ids.windows(2).any(|w| w[0] == w[1]) {
        return bad("duplicate id in the specialized list".into());
    }
    for m in &data.models {
        if !cats.contains(&m.category.as_str()) {
            return bad(format!("{}: unknown category {}", m.id, m.category));
        }
        if !COMMERCIAL.contains(&m.license.commercial.as_str()) {
            return bad(format!("{}: license.commercial must be yes, restricted or no", m.id));
        }
        if m.license.commercial != "yes" && m.license.note.as_deref().unwrap_or("").trim().is_empty() {
            return bad(format!("{}: a license that is not plainly commercial needs a note", m.id));
        }
        for d in &m.downloads {
            if d.files.is_empty() || d.bytes != d.files.iter().map(|f| f.bytes).sum::<u64>() {
                return bad(format!("{} [{}]: bytes must be the sum of a non-empty file list", m.id, d.label));
            }
        }
    }
    Ok(data)
}

/// The dataset compiled into this build.
pub fn bundled() -> SpecializedData {
    parse(BUNDLED_JSON).expect("bundled data/specialized.json is valid")
}

pub fn cache_path(home: &Path) -> PathBuf {
    home.join("hub").join("specialized.json")
}

/// The newer of the cached copy (if it exists and parses) and the bundled dataset, by `updated`.
pub fn load(home: &Path) -> SpecializedData {
    let bundled = bundled();
    match std::fs::read_to_string(cache_path(home)).ok().and_then(|s| parse(&s).ok()) {
        Some(cached) if cached.updated > bundled.updated => cached,
        _ => bundled,
    }
}

/// Validate a downloaded dataset and write it to the cache. Returns the parsed data.
pub fn store_refreshed(home: &Path, body: &str) -> Result<SpecializedData> {
    let data = parse(body)?;
    let path = cache_path(home);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(&path, body)?;
    Ok(data)
}

/// Fetch `url` (normally `REMOTE_URL`) and cache it. The cache is only replaced by a valid file.
pub async fn refresh(home: &Path, url: &str) -> Result<SpecializedData> {
    let resp = reqwest::Client::builder()
        .user_agent(concat!("anvil/", env!("CARGO_PKG_VERSION")))
        .build()?
        .get(url)
        .send()
        .await?;
    if !resp.status().is_success() {
        return Err(Error::Http(format!("{} returned {}", url, resp.status())));
    }
    let body = resp.text().await?;
    store_refreshed(home, &body)
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct SpecializedFilter {
    /// A category id; empty or `None` for all.
    pub category: Option<String>,
    /// Keep models whose fit is not `TooBig`.
    pub fits_only: bool,
    /// Keep models whose license allows commercial use without conditions.
    pub commercial_only: bool,
    /// Case-insensitive match on name, publisher, id or a task.
    pub query: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct OptionFit {
    pub label: String,
    pub bytes: u64,
    pub fit: FitLabel,
    /// Anvil can fetch it with the download queue: not gated, and no two files share a name
    /// (the queue stores files as `<owner>/<repo>/<file name>`).
    pub downloadable: bool,
    /// Filled in by the caller: every file is already at its download destination.
    pub downloaded: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SpecializedEntry {
    pub model: SpecializedModel,
    /// The model's own label: from `vram.gb` when known, else the best download option.
    pub fit: FitLabel,
    pub options: Vec<OptionFit>,
}

/// Fit for a stated memory need: within VRAM is Fits, within VRAM plus 20% is Tight, a model that
/// runs on the CPU or fits in VRAM plus 70% of RAM is Offload, otherwise TooBig.
pub fn need_fit(need_bytes: u64, cpu_ok: bool, vram_bytes: u64, ram_bytes: u64) -> FitLabel {
    let (n, v, r) = (need_bytes as f64, vram_bytes as f64, ram_bytes as f64);
    if v > 0.0 && n <= v {
        FitLabel::Fits
    } else if v > 0.0 && n <= v * 1.2 {
        FitLabel::Tight
    } else if (cpu_ok && n <= 0.7 * r) || n <= v + 0.7 * r {
        FitLabel::Offload
    } else {
        FitLabel::TooBig
    }
}

fn fit_rank(f: FitLabel) -> u8 {
    match f {
        FitLabel::Fits => 0,
        FitLabel::Tight => 1,
        FitLabel::Offload => 2,
        FitLabel::TooBig => 3,
    }
}

/// Whether the download queue can fetch every file of `d` as is.
pub fn downloadable(d: &DownloadOption) -> bool {
    let mut names: Vec<String> =
        d.files.iter().map(|f| f.path.rsplit('/').next().unwrap_or(&f.path).to_ascii_lowercase()).collect();
    names.sort_unstable();
    let unique = names.windows(2).all(|w| w[0] != w[1]);
    !d.gated && unique
}

pub fn is_commercial(m: &SpecializedModel) -> bool {
    m.license.commercial == "yes"
}

fn matches(m: &SpecializedModel, fit: FitLabel, f: &SpecializedFilter) -> bool {
    if let Some(c) = f.category.as_deref().filter(|s| !s.is_empty()) {
        if !m.category.eq_ignore_ascii_case(c) {
            return false;
        }
    }
    if f.fits_only && fit == FitLabel::TooBig {
        return false;
    }
    if f.commercial_only && !is_commercial(m) {
        return false;
    }
    if let Some(q) = f.query.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let q = q.to_lowercase();
        let hit = [&m.name, &m.publisher, &m.id].iter().any(|h| h.to_lowercase().contains(&q))
            || m.tasks.iter().any(|t| t.to_lowercase().contains(&q));
        if !hit {
            return false;
        }
    }
    true
}

/// Fit every model against this machine, filter, and order by category, then 30-day downloads.
pub fn entries(data: &SpecializedData, vram_bytes: u64, ram_bytes: u64, filter: &SpecializedFilter) -> Vec<SpecializedEntry> {
    let cat_rank = |id: &str| data.categories.iter().position(|c| c.id == id).unwrap_or(usize::MAX);
    let mut out: Vec<SpecializedEntry> = data
        .models
        .iter()
        .filter_map(|m| {
            let options: Vec<OptionFit> = m
                .downloads
                .iter()
                .map(|d| OptionFit {
                    label: d.label.clone(),
                    bytes: d.bytes,
                    fit: fit_label(d.bytes, vram_bytes, ram_bytes),
                    downloadable: downloadable(d),
                    downloaded: false,
                })
                .collect();
            let fit = match m.vram.gb {
                Some(gb) => need_fit((gb * 1e9) as u64, m.vram.cpu_ok, vram_bytes, ram_bytes),
                None => options.iter().map(|o| o.fit).min_by_key(|f| fit_rank(*f)).unwrap_or(FitLabel::TooBig),
            };
            matches(m, fit, filter).then(|| SpecializedEntry { model: m.clone(), fit, options })
        })
        .collect();
    out.sort_by(|a, b| {
        cat_rank(&a.model.category)
            .cmp(&cat_rank(&b.model.category))
            .then_with(|| b.model.popularity.hf_downloads_30d.unwrap_or(0).cmp(&a.model.popularity.hf_downloads_30d.unwrap_or(0)))
            .then_with(|| a.model.name.cmp(&b.model.name))
    });
    out
}

/// Look up a model and one of its download options by label.
pub fn find_option<'a>(data: &'a SpecializedData, model_id: &str, label: &str) -> Option<(&'a SpecializedModel, &'a DownloadOption)> {
    let m = data.models.iter().find(|m| m.id == model_id)?;
    let d = m.downloads.iter().find(|d| d.label == label)?;
    Some((m, d))
}

/// How many models each category holds, in category order.
pub fn counts(data: &SpecializedData) -> Vec<(String, usize)> {
    data.categories.iter().map(|c| (c.id.clone(), data.models.iter().filter(|m| m.category == c.id).count())).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const GB: u64 = 1_000_000_000;

    fn fixture() -> SpecializedData {
        parse(include_str!("../../tests/fixtures/specialized.json")).unwrap()
    }

    fn ids(e: &[SpecializedEntry]) -> Vec<&str> {
        e.iter().map(|x| x.model.id.as_str()).collect()
    }

    #[test]
    fn bundled_dataset_is_valid_and_cited() {
        let d = bundled();
        assert_eq!(d.schema, SCHEMA);
        assert!((25..=50).contains(&d.models.len()), "expected 25 to 50 models, got {}", d.models.len());
        let want = ["images", "documents", "speech", "embeddings", "vision", "code", "other"];
        assert_eq!(d.categories.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), want);
        for (cat, n) in counts(&d) {
            assert!(n >= 3, "category {cat} has only {n} models");
        }
        for m in &d.models {
            assert!(m.popularity.source_url.starts_with("https://"), "{}", m.id);
            assert!(!m.popularity.as_of.is_empty(), "{}", m.id);
            assert!(!m.run.is_empty() && m.run.iter().all(|r| !r.steps.is_empty()), "{}", m.id);
            assert!(!m.summary.is_empty() && !m.tasks.is_empty(), "{}", m.id);
            if let Some(gb) = m.vram.gb {
                assert!(gb > 0.0 && gb < 200.0, "{}", m.id);
                assert!(m.vram.source.as_deref().is_some_and(|s| !s.is_empty()), "{}: vram.gb needs a source", m.id);
            }
            for d in &m.downloads {
                assert!(d.repo.contains('/'), "{}", m.id);
                assert!(d.files.iter().all(|f| f.bytes > 0 && !f.path.contains('\\')), "{}", m.id);
            }
        }
        // At least one non-commercial license is flagged, so the warning has something to show.
        assert!(d.models.iter().any(|m| m.license.commercial == "no"));
        assert!(!BUNDLED_JSON.contains('\u{2014}'), "no em dashes in the dataset");
    }

    #[test]
    fn parse_rejects_bad_files() {
        assert!(parse("not json").is_err());
        let base = fixture();
        let check = |f: &dyn Fn(&mut SpecializedData)| {
            let mut d = base.clone();
            f(&mut d);
            parse(&serde_json::to_string(&d).unwrap()).is_err()
        };
        assert!(check(&|d| d.schema = SCHEMA + 1));
        assert!(check(&|d| d.models.clear()));
        assert!(check(&|d| {
            let dup = d.models[0].clone();
            d.models.push(dup)
        }));
        assert!(check(&|d| d.models[0].category = "nope".into()));
        assert!(check(&|d| d.models[0].license.commercial = "maybe".into()));
        assert!(check(&|d| {
            let m = d.models.iter_mut().find(|m| m.license.commercial == "no").unwrap();
            m.license.note = None;
        }));
        assert!(check(&|d| {
            let m = d.models.iter_mut().find(|m| !m.downloads.is_empty()).unwrap();
            m.downloads[0].bytes += 1;
        }));
    }

    #[test]
    fn need_fit_labels() {
        // 16 GB GPU, 32 GB RAM.
        assert_eq!(need_fit(10 * GB, false, 16 * GB, 32 * GB), FitLabel::Fits);
        assert_eq!(need_fit(18 * GB, false, 16 * GB, 32 * GB), FitLabel::Tight);
        assert_eq!(need_fit(30 * GB, false, 16 * GB, 32 * GB), FitLabel::Offload);
        assert_eq!(need_fit(50 * GB, false, 16 * GB, 32 * GB), FitLabel::TooBig);
        // No GPU: a CPU model still runs, a GPU-only model offloads within RAM or is too big.
        assert_eq!(need_fit(2 * GB, true, 0, 16 * GB), FitLabel::Offload);
        assert_eq!(need_fit(20 * GB, false, 0, 16 * GB), FitLabel::TooBig);
    }

    #[test]
    fn fits_filters_and_order() {
        let d = fixture();
        let all = entries(&d, 12 * GB, 32 * GB, &SpecializedFilter::default());
        // Category order first (images, documents, speech), then downloads.
        assert_eq!(ids(&all), vec!["big-image", "small-image", "ocr", "tts"]);
        let big = &all[0];
        assert_eq!(big.fit, FitLabel::TooBig);
        let ocr = all.iter().find(|e| e.model.id == "ocr").unwrap();
        assert_eq!(ocr.fit, FitLabel::Fits);
        // No vram.gb: the best download option decides.
        let tts = all.iter().find(|e| e.model.id == "tts").unwrap();
        assert_eq!(tts.fit, FitLabel::Fits);
        assert_eq!(tts.options[0].fit, FitLabel::Fits);

        let fits = entries(&d, 12 * GB, 32 * GB, &SpecializedFilter { fits_only: true, ..Default::default() });
        assert!(!ids(&fits).contains(&"big-image"));
        let images = entries(&d, 0, 0, &SpecializedFilter { category: Some("images".into()), ..Default::default() });
        assert_eq!(ids(&images), vec!["big-image", "small-image"]);
        let commercial = entries(&d, 0, 0, &SpecializedFilter { commercial_only: true, ..Default::default() });
        assert!(!ids(&commercial).contains(&"small-image"));
        assert!(!ids(&commercial).contains(&"big-image"));
        let q = entries(&d, 0, 0, &SpecializedFilter { query: Some("tables".into()), ..Default::default() });
        assert_eq!(ids(&q), vec!["ocr"]);
    }

    #[test]
    fn downloadable_options() {
        let d = fixture();
        let e = entries(&d, 0, 0, &SpecializedFilter::default());
        let big = e.iter().find(|x| x.model.id == "big-image").unwrap();
        assert!(!big.options[0].downloadable, "gated");
        let small = e.iter().find(|x| x.model.id == "small-image").unwrap();
        assert!(small.options[0].downloadable);
        let tts = e.iter().find(|x| x.model.id == "tts").unwrap();
        assert!(!tts.options[1].downloadable, "two files named config.json");
        let (m, o) = find_option(&d, "ocr", "Q8_0").unwrap();
        assert_eq!(m.id, "ocr");
        assert_eq!(o.files.len(), 2);
        assert!(find_option(&d, "ocr", "nope").is_none());
    }

    #[test]
    fn cache_prefers_newer_valid_copy() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load(dir.path()).version, bundled().version);
        let mut old = fixture();
        old.updated = "2000-01-01".into();
        store_refreshed(dir.path(), &serde_json::to_string(&old).unwrap()).unwrap();
        assert_eq!(load(dir.path()).version, bundled().version);
        let mut new = fixture();
        new.updated = "2999-01-01".into();
        new.version = "from-cache".into();
        store_refreshed(dir.path(), &serde_json::to_string(&new).unwrap()).unwrap();
        assert_eq!(load(dir.path()).version, "from-cache");
        assert!(store_refreshed(dir.path(), "{broken").is_err());
        assert_eq!(load(dir.path()).version, "from-cache");
        std::fs::write(cache_path(dir.path()), "garbage").unwrap();
        assert_eq!(load(dir.path()).version, bundled().version);
    }
}
