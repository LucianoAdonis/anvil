//! Companion models: open models for character chat and roleplay between adults, matched to this
//! machine. A person says how they want replies written and how long the chats get; the match ranks
//! the curated list by memory fit and published evidence, and says where every point came from.
//!
//! The dataset (`data/companions.json`) is bundled and can be refreshed from GitHub like the hub.
//! It is a plain file so other apps (Ember) can read the same list. Schema and rule:
//! `docs/COMPANIONS.md`. Everything here is pure except `refresh`.

use std::cmp::Ordering;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::catalog::{fit_label, FitLabel};
use super::specialized::{License, COMMERCIAL};
use crate::{Error, Result};

/// The dataset shipped with this build.
pub const BUNDLED_JSON: &str = include_str!("../../../../data/companions.json");
/// Highest `schema` this build understands.
pub const SCHEMA: u32 = 1;
/// Context the file-size estimate already allows for (`fit_label` keeps 20% free).
pub const BASE_CONTEXT: u32 = 8192;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum Style {
    /// Short replies, like messages.
    Texting,
    #[default]
    Balanced,
    /// Long narration.
    Prose,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Evidence {
    /// "measured", "author_claim" or "opinion".
    pub kind: String,
    pub text: String,
    pub url: String,
    #[serde(default)]
    pub as_of: Option<String>,
}

/// Settings the publisher recommends.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Sampler {
    #[serde(default)]
    pub temperature: Option<f64>,
    #[serde(default)]
    pub top_p: Option<f64>,
    #[serde(default)]
    pub top_k: Option<u32>,
    #[serde(default)]
    pub min_p: Option<f64>,
}

/// One single-file GGUF download.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CompanionQuant {
    pub label: String,
    pub path: String,
    pub bytes: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CompanionGguf {
    pub repo: String,
    pub quants: Vec<CompanionQuant>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CompanionModel {
    pub id: String,
    pub name: String,
    pub publisher: String,
    /// "mainstream" or "roleplay" (a fine-tune for roleplay).
    pub kind: String,
    pub base_repo: String,
    pub params_b: Option<f64>,
    /// Mixture of experts: keeps a usable speed when part of it runs from RAM.
    #[serde(default)]
    pub moe: bool,
    /// Small enough for a recent phone.
    #[serde(default)]
    pub phone: bool,
    pub license: License,
    /// Context window in tokens; `None` when it was not confirmed.
    pub context: Option<u32>,
    #[serde(default)]
    pub released: Option<String>,
    pub styles: Vec<Style>,
    #[serde(default)]
    pub good_at: Vec<String>,
    #[serde(default)]
    pub limits: Vec<String>,
    /// rp-benchmark round 4 tier, "A" to "E".
    pub rp_tier: Option<String>,
    /// EQ-Bench Creative Writing v3 Elo of this exact model.
    pub eqbench_elo: Option<f64>,
    #[serde(default)]
    pub evidence: Vec<Evidence>,
    #[serde(default)]
    pub sampler: Option<Sampler>,
    pub gguf: CompanionGguf,
    /// Day the file sizes were read from Hugging Face.
    pub checked: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CompanionData {
    pub schema: u32,
    pub version: String,
    pub updated: String,
    pub models: Vec<CompanionModel>,
}

/// What the person asked for.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct MatchRequest {
    pub style: Style,
    pub context_tokens: u32,
    /// Keep only licenses that allow commercial use without conditions.
    pub commercial_only: bool,
}

impl Default for MatchRequest {
    fn default() -> Self {
        MatchRequest { style: Style::Balanced, context_tokens: BASE_CONTEXT, commercial_only: false }
    }
}

/// One line of the score.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Reason {
    pub text: String,
    pub points: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CompanionMatch {
    pub model: CompanionModel,
    pub quant: CompanionQuant,
    pub fit: FitLabel,
    /// Estimated memory at the requested context.
    pub need_bytes: u64,
    /// Sum of `reasons`.
    pub score: u32,
    pub reasons: Vec<Reason>,
    /// Filled in by the caller: the file is already in the library.
    pub downloaded: bool,
}

/// Parse and check a dataset: known schema, unique ids, a known commercial value with a note when
/// it is not "yes", a known tier, at least one style, and real single-file downloads.
pub fn parse(body: &str) -> Result<CompanionData> {
    let data: CompanionData = serde_json::from_str(body)?;
    let bad = |m: String| Err(Error::Parse(m));
    if data.schema == 0 || data.schema > SCHEMA {
        return bad(format!("unsupported companion schema {}", data.schema));
    }
    if data.models.is_empty() {
        return bad("companion list has no models".into());
    }
    let mut ids: Vec<&str> = data.models.iter().map(|m| m.id.as_str()).collect();
    ids.sort_unstable();
    if ids.windows(2).any(|w| w[0] == w[1]) {
        return bad("duplicate id in the companion list".into());
    }
    for m in &data.models {
        if !COMMERCIAL.contains(&m.license.commercial.as_str()) {
            return bad(format!("{}: license.commercial must be yes, restricted or no", m.id));
        }
        if m.license.commercial != "yes" && m.license.note.as_deref().unwrap_or("").trim().is_empty() {
            return bad(format!("{}: a license that is not plainly commercial needs a note", m.id));
        }
        if m.rp_tier.as_deref().is_some_and(|t| !["A", "B", "C", "D", "E"].contains(&t)) {
            return bad(format!("{}: rp_tier must be A to E", m.id));
        }
        if m.styles.is_empty() || m.gguf.quants.is_empty() || !m.gguf.repo.contains('/') {
            return bad(format!("{}: needs a style, a repo and a download", m.id));
        }
        if m.gguf.quants.iter().any(|q| q.bytes == 0 || !q.path.to_ascii_lowercase().ends_with(".gguf")) {
            return bad(format!("{}: every download needs a GGUF path and a size", m.id));
        }
    }
    Ok(data)
}

/// The dataset compiled into this build.
pub fn bundled() -> CompanionData {
    parse(BUNDLED_JSON).expect("bundled data/companions.json is valid")
}

pub fn cache_path(home: &Path) -> PathBuf {
    home.join("hub").join("companions.json")
}

/// The newer of the cached copy (if it exists and parses) and the bundled dataset, by `updated`.
pub fn load(home: &Path) -> CompanionData {
    let bundled = bundled();
    match std::fs::read_to_string(cache_path(home)).ok().and_then(|s| parse(&s).ok()) {
        Some(cached) if cached.updated > bundled.updated => cached,
        _ => bundled,
    }
}

/// Validate a downloaded dataset and write it to the cache. Returns the parsed data.
pub fn store_refreshed(home: &Path, body: &str) -> Result<CompanionData> {
    let data = parse(body)?;
    let path = cache_path(home);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(&path, body)?;
    Ok(data)
}

/// Fetch `url` (normally `hub::release_data_url("companions.json")`) and cache it. The cache is
/// only replaced by a valid file.
pub async fn refresh(home: &Path, url: &str) -> Result<CompanionData> {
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

/// Memory estimate at `context` tokens: the file, plus 1/16 of it per 4K tokens above 8K.
pub fn need_bytes(file_bytes: u64, context: u32) -> u64 {
    let extra = context.saturating_sub(BASE_CONTEXT) as f64 / 4096.0 / 16.0;
    (file_bytes as f64 * (1.0 + extra)).round() as u64
}

/// Bits in a quant label ("UD-Q3_K_XL" is 3). `None` when the label has none.
pub fn quant_bits(label: &str) -> Option<u32> {
    let up = label.to_ascii_uppercase();
    up.split(['-', '_']).find_map(|p| p.trim_start_matches('I').strip_prefix('Q')?.parse().ok())
}

fn four_bits(q: &CompanionQuant) -> bool {
    quant_bits(&q.label).is_some_and(|b| b >= 4)
}

fn fit_rank(f: FitLabel) -> u8 {
    match f {
        FitLabel::Fits => 0,
        FitLabel::Tight => 1,
        FitLabel::Offload => 2,
        FitLabel::TooBig => 3,
    }
}

/// The download to suggest: the best fit, then the largest file with that fit. A model that spills
/// to RAM gets its smallest file at 4 bits or more instead, since every extra gigabyte slows it.
fn pick_quant(m: &CompanionModel, context: u32, vram: u64, ram: u64) -> Option<(CompanionQuant, FitLabel, u64)> {
    let fits: Vec<(&CompanionQuant, FitLabel, u64)> = m
        .gguf
        .quants
        .iter()
        .map(|q| {
            let need = need_bytes(q.bytes, context);
            (q, fit_label(need, vram, ram), need)
        })
        .collect();
    let best = fits.iter().map(|x| x.1).min_by_key(|f| fit_rank(*f))?;
    let same = fits.into_iter().filter(|x| x.1 == best);
    let pick = match best {
        FitLabel::TooBig => None,
        FitLabel::Offload => same.filter(|x| four_bits(x.0)).min_by_key(|x| x.0.bytes),
        _ => same.max_by_key(|x| x.0.bytes),
    }?;
    Some((pick.0.clone(), pick.1, pick.2))
}

fn evidence_reason(m: &CompanionModel) -> Reason {
    if let Some(t) = m.rp_tier.as_deref() {
        let points = match t {
            "A" => 35,
            "B" => 30,
            "C" => 15,
            "D" => 5,
            _ => 0,
        };
        return Reason { text: format!("Tier {t} on a roleplay benchmark"), points };
    }
    match m.eqbench_elo {
        Some(e) => {
            let points = if e >= 1250.0 {
                24
            } else if e >= 1000.0 {
                16
            } else {
                8
            };
            Reason { text: format!("Creative writing score {e:.0} Elo, no roleplay score"), points }
        }
        None => Reason { text: "No published roleplay or writing score".into(), points: 10 },
    }
}

fn reasons(m: &CompanionModel, q: &CompanionQuant, fit: FitLabel, req: &MatchRequest) -> Vec<Reason> {
    let (text, points) = match fit {
        FitLabel::Fits => ("Fits in GPU memory", 40),
        FitLabel::Tight => ("Tight fit in GPU memory", 25),
        FitLabel::Offload if m.moe => ("Runs partly from RAM, which this design tolerates", 20),
        FitLabel::Offload => ("Runs partly or fully from RAM, so slower", 10),
        FitLabel::TooBig => ("Too large", 0),
    };
    let mut out = vec![Reason { text: text.into(), points }, evidence_reason(m)];
    if m.styles.contains(&req.style) {
        out.push(Reason { text: "Suits the reply style you picked".into(), points: 10 });
    }
    if four_bits(q) {
        out.push(Reason { text: "4-bit or better file".into(), points: 5 });
    } else {
        out.push(Reason { text: "Below 4 bits: may write worse than the version that was tested".into(), points: 0 });
    }
    if m.context.is_none() && req.context_tokens > BASE_CONTEXT {
        out.push(Reason { text: "Context window not confirmed: check it before long chats".into(), points: 0 });
    }
    out
}

/// Rank the list for this machine. Models in GPU memory come before those that need RAM; within
/// each group the score decides, then the writing score, then the smaller file.
pub fn matches(data: &CompanionData, vram_bytes: u64, ram_bytes: u64, req: &MatchRequest) -> Vec<CompanionMatch> {
    let mut out: Vec<CompanionMatch> = data
        .models
        .iter()
        .filter(|m| !req.commercial_only || m.license.commercial == "yes")
        .filter(|m| m.context.is_none_or(|c| c >= req.context_tokens))
        .filter_map(|m| {
            let (quant, fit, need_bytes) = pick_quant(m, req.context_tokens, vram_bytes, ram_bytes)?;
            let reasons = reasons(m, &quant, fit, req);
            Some(CompanionMatch {
                score: reasons.iter().map(|r| r.points).sum(),
                model: m.clone(),
                quant,
                fit,
                need_bytes,
                reasons,
                downloaded: false,
            })
        })
        .collect();
    out.sort_by(|a, b| {
        let spills = |m: &CompanionMatch| m.fit == FitLabel::Offload;
        let elo = |m: &CompanionMatch| m.model.eqbench_elo.unwrap_or(0.0);
        spills(a)
            .cmp(&spills(b))
            .then(b.score.cmp(&a.score))
            .then(elo(b).partial_cmp(&elo(a)).unwrap_or(Ordering::Equal))
            .then(a.quant.bytes.cmp(&b.quant.bytes))
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIB: u64 = 1 << 30;

    fn top(vram: u64, ctx: u32) -> (String, String) {
        let m = matches(&bundled(), vram * GIB, 32 * GIB, &MatchRequest { context_tokens: ctx, ..Default::default() });
        (m[0].model.id.clone(), m[0].quant.label.clone())
    }

    #[test]
    fn bundled_list_is_sane() {
        let d = bundled();
        assert!(!BUNDLED_JSON.contains('\u{2014}'), "no em dashes");
        let hub = super::super::hub::bundled();
        for m in &d.models {
            for q in &m.gguf.quants {
                assert!(quant_bits(&q.label).is_some(), "{}: {}", m.id, q.label);
                // The two lists must agree on any file they share.
                for f in hub.models.iter().filter(|h| h.gguf.repo == m.gguf.repo).flat_map(|h| &h.gguf.quants).flat_map(|x| &x.files) {
                    assert!(f.path != q.path || f.bytes == q.bytes, "{} differs from models.json", q.path);
                }
            }
        }
    }

    #[test]
    fn first_pick_per_memory_size() {
        let want = [
            (6, "gemma-4-e4b", "Q4_K_M"),
            (8, "gemma-4-12b", "Q4_K_M"),
            (12, "gemma-4-12b", "Q6_K"),
            (16, "gemma-4-26b-a4b", "UD-Q3_K_XL"),
            (24, "gemma-4-31b", "Q4_K_M"),
            (32, "gemma-4-31b", "Q6_K"),
        ];
        for (gb, id, quant) in want {
            assert_eq!(top(gb, 8192), (id.into(), quant.into()), "{gb} GB");
        }
        // A longer chat needs memory, so a smaller model or file wins.
        assert_eq!(top(8, 16384).0, "gemma-4-e4b");
        assert_eq!(top(16, 16384), ("gemma-4-12b".into(), "Q8_0".into()));
    }

    #[test]
    fn every_score_is_the_sum_of_its_reasons_and_nothing_too_big_is_listed() {
        for vram in [0, 4, 8, 16, 48] {
            let all = matches(&bundled(), vram * GIB, 16 * GIB, &MatchRequest::default());
            for m in &all {
                assert_ne!(m.fit, FitLabel::TooBig);
                assert_eq!(m.score, m.reasons.iter().map(|r| r.points).sum::<u32>());
            }
            let first_spill = all.iter().position(|m| m.fit == FitLabel::Offload).unwrap_or(all.len());
            assert!(all[first_spill..].iter().all(|m| m.fit == FitLabel::Offload), "GPU fits come first");
        }
    }

    #[test]
    fn without_a_gpu_it_offers_the_smallest_good_file() {
        let all = matches(&bundled(), 0, 16 * GIB, &MatchRequest::default());
        assert!(!all.is_empty());
        for m in &all {
            assert_eq!(m.fit, FitLabel::Offload);
            let smallest = m.model.gguf.quants.iter().filter(|q| four_bits(q)).map(|q| q.bytes).min();
            assert_eq!(Some(m.quant.bytes), smallest);
        }
        assert!(matches(&bundled(), 0, 2 * GIB, &MatchRequest::default()).is_empty());
    }

    #[test]
    fn request_filters_and_style() {
        let base = MatchRequest::default();
        let all = matches(&bundled(), 48 * GIB, 64 * GIB, &base);
        assert!(all.iter().any(|m| m.model.license.commercial != "yes"));
        let com = matches(&bundled(), 48 * GIB, 64 * GIB, &MatchRequest { commercial_only: true, ..base.clone() });
        assert!(!com.is_empty() && com.iter().all(|m| m.model.license.commercial == "yes"));

        let prose = MatchRequest { style: Style::Prose, ..base.clone() };
        let score = |r: &MatchRequest, id: &str| matches(&bundled(), 48 * GIB, 64 * GIB, r).into_iter().find(|m| m.model.id == id).unwrap().score;
        assert_eq!(score(&prose, "qwen3.8-27b"), score(&base, "qwen3.8-27b") + 10);

        // Longer than a known window drops the model; an unknown window stays, with a warning.
        let long = matches(&bundled(), 512 * GIB, 64 * GIB, &MatchRequest { context_tokens: 200_000, ..base });
        assert!(long.iter().all(|m| m.model.context.is_none_or(|c| c >= 200_000)));
        let unknown = long.iter().find(|m| m.model.context.is_none()).unwrap();
        assert!(unknown.reasons.iter().any(|r| r.text.contains("not confirmed")));
    }

    #[test]
    fn need_grows_with_context_and_bits_parse() {
        assert_eq!(need_bytes(16_000, 4096), 16_000);
        assert_eq!(need_bytes(16_000, 8192), 16_000);
        assert_eq!(need_bytes(16_000, 16384), 18_000);
        for (l, b) in [("Q4_K_M", Some(4)), ("UD-Q3_K_XL", Some(3)), ("Q8_0", Some(8)), ("IQ2_M", Some(2)), ("BF16", None)] {
            assert_eq!(quant_bits(l), b, "{l}");
        }
    }

    #[test]
    fn parse_rejects_bad_files() {
        let check = |f: &dyn Fn(&mut CompanionData)| {
            let mut d = bundled();
            f(&mut d);
            parse(&serde_json::to_string(&d).unwrap()).is_err()
        };
        assert!(!check(&|_| {}));
        assert!(check(&|d| d.schema = SCHEMA + 1));
        assert!(check(&|d| d.models.clear()));
        assert!(check(&|d| d.models[1].id = d.models[0].id.clone()));
        assert!(check(&|d| d.models[0].license.commercial = "maybe".into()));
        assert!(check(&|d| { d.models[0].license.commercial = "no".into(); d.models[0].license.note = None }));
        assert!(check(&|d| d.models[0].rp_tier = Some("S".into())));
        assert!(check(&|d| d.models[0].gguf.quants[0].bytes = 0));
        assert!(check(&|d| d.models[0].gguf.quants[0].path = "model.bin".into()));
    }

    #[test]
    fn cache_prefers_newer_valid_copy() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load(dir.path()), bundled());
        let mut newer = bundled();
        newer.updated = "2999-01-01".into();
        store_refreshed(dir.path(), &serde_json::to_string(&newer).unwrap()).unwrap();
        assert_eq!(load(dir.path()).updated, "2999-01-01");
        assert!(store_refreshed(dir.path(), "{}").is_err());
        assert_eq!(load(dir.path()).updated, "2999-01-01", "a bad file never replaces the cache");
    }

    /// The UI tests and browser preview use this file, so its shape must stay what Rust sends.
    /// Rewrite it with `UPDATE_FIXTURES=1 cargo test -p anvil-core library::companion`.
    #[test]
    fn ui_fixture_is_current() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/test/companion-fixture.json");
        let now = serde_json::to_value(matches(&bundled(), 32607 << 20, 137_000_000_000, &MatchRequest::default())).unwrap();
        if std::env::var_os("UPDATE_FIXTURES").is_some() {
            std::fs::write(&path, serde_json::to_string_pretty(&now).unwrap() + "\n").unwrap();
        }
        let saved: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(saved, now, "run with UPDATE_FIXTURES=1");
    }
}
