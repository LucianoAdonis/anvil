//! "Your build: what to expect": hardware tiers with community-reported speeds (`data/builds.json`),
//! matching this machine to the nearest tier, and a "push your limits" planner that picks the most
//! capable Model Hub model that runs fully on the GPU and the most capable one that needs part of
//! it in system RAM, with the speeds other people reported for similar setups.
//!
//! Every speed here is a community report read from a cited source, never an Anvil measurement or
//! a promise. Pure: no I/O apart from parsing the bundled file. Schema and sources: `docs/BUILDS.md`.

use serde::{Deserialize, Serialize};

use super::catalog::{fit_label, FitLabel};
use super::fit::GIB;
use super::hub::{HubData, HubModel, Quant};
use crate::engines::install::GpuVendor;
use crate::hardware::HardwareInfo;
use crate::{Error, Result};

/// The dataset shipped with this build.
pub const BUNDLED_JSON: &str = include_str!("../../../../data/builds.json");
/// Highest `schema` this build understands.
pub const SCHEMA: u32 = 1;
/// What every community speed in this module is.
pub const LABEL: &str = "community report";
/// Label for ranges built only from runs on Anvil's reference PC.
pub const LABEL_REFERENCE: &str = "measured on Anvil's reference PC";
/// Label for ranges that mix both.
pub const LABEL_MIXED: &str = "community report and reference PC";

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TierKind {
    /// One discrete GPU (the largest one counts).
    Gpu,
    /// Several discrete GPUs whose VRAM adds up.
    MultiGpu,
    /// No usable GPU.
    Cpu,
    /// Apple Silicon unified memory.
    Apple,
    /// An APU with a large shared memory pool (AMD Strix Halo).
    Apu,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Placement {
    /// Whole model in VRAM.
    Gpu,
    /// Mixture-of-experts expert weights in system RAM (`--n-cpu-moe`, `-ot exps=CPU`).
    MoeOffload,
    /// Whole layers in system RAM (`-ngl N` below the layer count).
    LayerOffload,
    /// No GPU at all.
    Cpu,
    /// Unified memory (Apple Silicon, Strix Halo).
    Unified,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Typical {
    /// GPU memory of a typical machine in this tier, in GiB (the GPU's share on unified memory).
    pub vram_gb: f64,
    pub ram_gb: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Report {
    /// The model as the reporter named it.
    pub model: String,
    /// Mixture of experts; `None` when unknown. Fallback ranges only mix like with like.
    #[serde(default)]
    pub moe: Option<bool>,
    /// Billions of parameters each token reads: active parameters for a mixture of experts, all
    /// of them for a dense model. Fallback ranges only use reports within a factor of two.
    #[serde(default)]
    pub active_b: Option<f64>,
    /// False for reference points that are not typical of the tier (a server among desktops):
    /// shown in the table, left out of the speed ranges.
    #[serde(default = "yes")]
    pub in_ranges: bool,
    /// The Model Hub id when the hub lists this model.
    pub hub_id: Option<String>,
    pub quant: Option<String>,
    pub context: Option<u64>,
    pub engine: String,
    #[serde(default)]
    pub flags: String,
    pub placement: Placement,
    /// The reporter's own setup, as they described it.
    pub setup: String,
    pub decode_tps: f64,
    pub prefill_tps: Option<f64>,
    /// What was measured, e.g. "pp2048 / tg128".
    pub test: String,
    pub source_url: String,
    pub date: String,
    /// The figure was read on the page itself (false: only from a search snippet).
    pub verified: bool,
    #[serde(default)]
    pub note: String,
    /// "community" (default) or "reference_pc" (the owner's own runs, docs/RESULTS-exia.md).
    #[serde(default = "community")]
    pub origin: String,
}

fn yes() -> bool {
    true
}

fn community() -> String {
    "community".into()
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Caveat {
    pub text: String,
    pub source_url: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Tier {
    pub id: String,
    pub name: String,
    pub kind: TierKind,
    /// VRAM (gpu, multi_gpu) or total memory (cpu, apple, apu) in GB that defines the tier.
    pub memory_gb: f64,
    pub typical: Typical,
    pub examples: Vec<String>,
    pub summary: String,
    /// The tier an upgrade leads to.
    pub next: Option<String>,
    pub reports: Vec<Report>,
    pub caveats: Vec<Caveat>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct BuildsData {
    pub schema: u32,
    pub version: String,
    pub updated: String,
    pub label: String,
    pub note: String,
    pub tiers: Vec<Tier>,
}

/// Parse and check the dataset: known schema, unique tier ids, valid `next` links, and every
/// report cites an https source with a date and a positive decode speed.
pub fn parse(body: &str) -> Result<BuildsData> {
    let data: BuildsData = serde_json::from_str(body)?;
    if data.schema == 0 || data.schema > SCHEMA {
        return Err(Error::Parse(format!("unsupported builds schema {}", data.schema)));
    }
    if data.tiers.is_empty() {
        return Err(Error::Parse("builds data has no tiers".into()));
    }
    let mut ids: Vec<&str> = data.tiers.iter().map(|t| t.id.as_str()).collect();
    ids.sort_unstable();
    if ids.windows(2).any(|w| w[0] == w[1]) {
        return Err(Error::Parse("duplicate tier id in builds data".into()));
    }
    for t in &data.tiers {
        if let Some(n) = &t.next {
            if !ids.contains(&n.as_str()) {
                return Err(Error::Parse(format!("tier {} points to unknown next tier {n}", t.id)));
            }
        }
        for r in &t.reports {
            if !matches!(r.origin.as_str(), "community" | "reference_pc") {
                return Err(Error::Parse(format!("report for {} in {} has unknown origin {}", r.model, t.id, r.origin)));
            }
            if !r.source_url.starts_with("https://") || r.date.is_empty() || !(r.decode_tps > 0.0) {
                return Err(Error::Parse(format!("report for {} in {} lacks a source, date or speed", r.model, t.id)));
            }
        }
        if t.caveats.iter().any(|c| !c.source_url.starts_with("https://")) {
            return Err(Error::Parse(format!("a caveat in {} has no source", t.id)));
        }
    }
    Ok(data)
}

/// The dataset compiled into this build.
pub fn bundled() -> BuildsData {
    parse(BUNDLED_JSON).expect("bundled data/builds.json is valid")
}

/// The hardware facts the tier matcher reads.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MachineProfile {
    pub kind: TierKind,
    /// The figure compared with `Tier::memory_gb`, in GiB.
    pub memory_gb: f64,
    /// Discrete GPUs with at least 4 GiB.
    pub gpu_count: usize,
    pub largest_gpu_gb: f64,
    pub ram_gb: f64,
}

fn gib(bytes: u64) -> f64 {
    bytes as f64 / GIB as f64
}

/// Classify a machine. Apple GPU: `apple` by total RAM. A Ryzen AI Max CPU (or a Radeon 8050S /
/// 8060S iGPU): `apu` by total RAM. No discrete GPU with 4 GiB or more: `cpu` by RAM. Two or more
/// such GPUs adding up to 40 GiB or more: `multi_gpu` by their sum. Otherwise `gpu` by the largest.
pub fn profile(hw: &HardwareInfo) -> MachineProfile {
    let ram_gb = gib(hw.ram_total_bytes);
    let cpu = hw.cpu_brand.to_lowercase();
    let discrete: Vec<f64> = hw
        .gpus
        .iter()
        .filter(|g| g.vendor != GpuVendor::Apple && g.vram_total_mb >= 4096)
        .map(|g| g.vram_total_mb as f64 / 1024.0)
        .collect();
    let largest = discrete.iter().cloned().fold(0.0, f64::max);
    let base = MachineProfile { kind: TierKind::Gpu, memory_gb: largest, gpu_count: discrete.len(), largest_gpu_gb: largest, ram_gb };
    if hw.gpus.iter().any(|g| g.vendor == GpuVendor::Apple) {
        return MachineProfile { kind: TierKind::Apple, memory_gb: ram_gb, ..base };
    }
    let strix = cpu.contains("ai max")
        || hw.gpus.iter().any(|g| {
            let n = g.name.to_lowercase();
            n.contains("8060s") || n.contains("8050s")
        });
    if strix {
        return MachineProfile { kind: TierKind::Apu, memory_gb: ram_gb, ..base };
    }
    if discrete.is_empty() {
        return MachineProfile { kind: TierKind::Cpu, memory_gb: ram_gb, ..base };
    }
    let total: f64 = discrete.iter().sum();
    if discrete.len() >= 2 && total >= 40.0 {
        return MachineProfile { kind: TierKind::MultiGpu, memory_gb: total, ..base };
    }
    base
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TierMatch {
    pub tier_id: String,
    /// Within 10% of the tier's memory.
    pub exact: bool,
    pub reason: String,
}

/// The nearest tier at or below this machine: the tier of the same kind with the largest
/// `memory_gb` not above the machine's (with 5% slack, since a "32 GB" card reports 31.8 GiB).
/// Below the smallest tier of its kind, the smallest. Two GPUs under every multi-GPU tier fall
/// back to the single-GPU tiers by the largest card. `None` only when no tier fits the kind.
pub fn match_tier(data: &BuildsData, m: &MachineProfile) -> Option<TierMatch> {
    let pick = |kind: TierKind, mem: f64| -> Option<(&Tier, bool)> {
        let mut same: Vec<&Tier> = data.tiers.iter().filter(|t| t.kind == kind).collect();
        same.sort_by(|a, b| a.memory_gb.total_cmp(&b.memory_gb));
        let below = same.iter().rev().find(|t| t.memory_gb * 0.95 <= mem).copied();
        match below {
            Some(t) => Some((t, true)),
            None => same.first().map(|t| (*t, false)),
        }
    };
    let (tier, at_or_below, mem) = match m.kind {
        TierKind::MultiGpu => match pick(TierKind::MultiGpu, m.memory_gb).filter(|(_, ok)| *ok) {
            Some((t, ok)) => (t, ok, m.memory_gb),
            None => {
                let (t, ok) = pick(TierKind::Gpu, m.largest_gpu_gb)?;
                (t, ok, m.largest_gpu_gb)
            }
        },
        kind => {
            let (t, ok) = pick(kind, m.memory_gb)?;
            (t, ok, m.memory_gb)
        }
    };
    let exact = at_or_below && (mem - tier.memory_gb).abs() <= tier.memory_gb * 0.1;
    let reason = if !at_or_below {
        format!("{:.0} GB is below the smallest {} tier; expect less than these reports.", mem, tier.name)
    } else if exact {
        format!("{:.0} GB matches the {} tier.", mem, tier.name)
    } else {
        format!("{:.0} GB: the nearest tier below is {}; you have more headroom than these reports.", mem, tier.name)
    };
    Some(TierMatch { tier_id: tier.id.clone(), exact, reason })
}

/// Memory to plan with, in bytes: GPU memory and RAM left for offloaded weights.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct PlanBudget {
    pub vram_bytes: u64,
    pub ram_bytes: u64,
}

/// The budget of a typical machine in a tier. On unified memory (apple, apu) the GPU share is
/// carved out of RAM, so only the rest counts as offload room.
pub fn tier_budget(t: &Tier) -> PlanBudget {
    let vram = (t.typical.vram_gb * GIB as f64) as u64;
    let ram = (t.typical.ram_gb * GIB as f64) as u64;
    let ram = if matches!(t.kind, TierKind::Apple | TierKind::Apu) { ram.saturating_sub(vram) } else { ram };
    PlanBudget { vram_bytes: vram, ram_bytes: ram }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Basis {
    /// Reports of this model on this tier.
    SameModelThisTier,
    /// Reports of this model on other builds.
    SameModelOtherTier,
    /// Other models placed the same way on this tier: a rough guide only.
    TierSimilarPlacement,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ReportRef {
    pub tier_id: String,
    pub model: String,
    pub setup: String,
    pub decode_tps: f64,
    pub prefill_tps: Option<f64>,
    pub test: String,
    pub source_url: String,
    pub date: String,
    pub origin: String,
}

/// A decode (and, when reported, prefill) speed range taken from community reports.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SpeedExpectation {
    pub decode_low: f64,
    pub decode_high: f64,
    pub prefill_low: Option<f64>,
    pub prefill_high: Option<f64>,
    pub basis: Basis,
    /// "community report", "measured on Anvil's reference PC", or both.
    pub label: String,
    pub reports: Vec<ReportRef>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Pick {
    pub model_id: String,
    pub name: String,
    pub repo: String,
    pub quant: String,
    pub bytes: u64,
    /// Shards of the quant, in order (for the download action).
    pub files: Vec<String>,
    pub fit: FitLabel,
    /// Share of the file that fits in GPU memory, 0.0..=1.0.
    pub gpu_share: f64,
    pub score: Option<f64>,
    pub params_b: Option<f64>,
    pub active_params_b: Option<f64>,
    pub expected: Option<SpeedExpectation>,
    pub notes: Vec<String>,
    /// The first file is already in the library (filled in by the caller).
    #[serde(default)]
    pub downloaded: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Plan {
    /// The most capable model with a quant that fits entirely in GPU memory.
    pub full_gpu: Option<Pick>,
    /// The most capable model that only runs with part of it in system RAM.
    pub offload: Option<Pick>,
    /// The offload pick scores higher on the index than the full-GPU pick (or is unscored and larger).
    pub offload_is_step_up: bool,
}

/// Ranking key for "most capable": scored models first by index score, then unscored ones by
/// total parameters. The index is the only capability measure the hub holds; size stands in only
/// where no score exists.
fn capability(m: &HubModel) -> (u8, f64, f64) {
    match m.scores.aa_intelligence.as_ref() {
        Some(s) => (1, s.value, m.params_b.unwrap_or(0.0)),
        None => (0, 0.0, m.params_b.unwrap_or(0.0)),
    }
}

fn better(a: &HubModel, b: &HubModel) -> bool {
    let (x, y) = (capability(a), capability(b));
    (x.0, x.1, x.2).partial_cmp(&(y.0, y.1, y.2)) == Some(std::cmp::Ordering::Greater)
}

fn make_pick(m: &HubModel, q: &Quant, fit: FitLabel, budget: PlanBudget) -> Pick {
    let gpu_share = if q.memory_bytes() == 0 { 1.0 } else { (budget.vram_bytes as f64 / q.memory_bytes() as f64).min(1.0) };
    Pick {
        model_id: m.id.clone(),
        name: m.name.clone(),
        repo: m.gguf.repo.clone(),
        quant: q.label.clone(),
        bytes: q.bytes,
        files: q.files.iter().map(|f| f.path.clone()).collect(),
        fit,
        gpu_share,
        score: m.scores.aa_intelligence.as_ref().map(|s| s.value),
        params_b: m.params_b,
        active_params_b: m.active_params_b,
        expected: None,
        notes: Vec::new(),
        downloaded: false,
    }
}

/// Plan for `budget` over the hub models.
///
/// Full GPU: models with a quant labelled Fits or Tight (`catalog::fit_label`); per model the
/// largest Fits quant, else the largest Tight one; the most capable model wins.
/// Offload: models with no Fits or Tight quant but an Offload one; per model the largest quant
/// within VRAM plus 60% of RAM (headroom for the system and context), else the smallest Offload
/// quant; the most capable mixture-of-experts model wins, and a dense model only when no
/// mixture-of-experts model qualifies.
pub fn plan(hub: &HubData, budget: PlanBudget) -> Plan {
    let (vram, ram) = (budget.vram_bytes, budget.ram_bytes);
    let mut full: Option<(&HubModel, &Quant, FitLabel)> = None;
    let mut off: Option<(&HubModel, &Quant)> = None;
    for m in &hub.models {
        let labelled: Vec<(&Quant, FitLabel)> = m.gguf.quants.iter().map(|q| (q, fit_label(q.memory_bytes(), vram, ram))).collect();
        let largest = |want: FitLabel| labelled.iter().filter(|(_, f)| *f == want).max_by_key(|(q, _)| q.bytes).map(|(q, f)| (*q, *f));
        if let Some((q, f)) = largest(FitLabel::Fits).or_else(|| largest(FitLabel::Tight)) {
            if full.is_none_or(|(b, _, _)| better(m, b)) {
                full = Some((m, q, f));
            }
            continue;
        }
        let offloadable: Vec<&Quant> = labelled.iter().filter(|(_, f)| *f == FitLabel::Offload).map(|(q, _)| *q).collect();
        let roomy = offloadable.iter().filter(|q| q.memory_bytes() as f64 <= vram as f64 + 0.6 * ram as f64).max_by_key(|q| q.bytes);
        let q = roomy.or_else(|| offloadable.iter().min_by_key(|q| q.bytes));
        if let Some(q) = q {
            // Mixture-of-experts models first: an offloaded dense model reads its RAM part for every
            // token, which community reports put at 2 to 4 tok/s (docs/BUILDS.md).
            let moe = |x: &HubModel| x.active_params_b.is_some();
            if off.is_none_or(|(b, _)| (moe(m) && !moe(b)) || (moe(m) == moe(b) && better(m, b))) {
                off = Some((m, q));
            }
        }
    }
    let full_pick = full.map(|(m, q, f)| make_pick(m, q, f, budget));
    let off_pick = off.map(|(m, q)| {
        let mut p = make_pick(m, q, FitLabel::Offload, budget);
        if m.active_params_b.is_some() {
            p.notes.push(format!(
                "Mixture of experts: keep attention and as many expert layers on the GPU as fit, the rest in RAM (llama.cpp --n-cpu-moe N, raise N until it loads; LM Studio: force expert weights onto the CPU). About {:.0}% of the file fits in GPU memory.",
                p.gpu_share * 100.0
            ));
        } else {
            p.notes.push(
                "Dense model: every token reads the part in RAM, so expect low single-digit speeds once much of it is offloaded."
                    .into(),
            );
        }
        p
    });
    let offload_is_step_up = match (&off, &full) {
        (Some((o, _)), Some((f, _, _))) => better(o, f),
        (Some(_), None) => true,
        _ => false,
    };
    Plan { full_gpu: full_pick, offload: off_pick, offload_is_step_up }
}

fn placements(kind: TierKind, offload: bool, moe: bool) -> Vec<Placement> {
    match kind {
        TierKind::Cpu => vec![Placement::Cpu],
        // Past the GPU's share of unified memory nobody reports speeds: no range rather than a wrong one.
        TierKind::Apple | TierKind::Apu if offload => vec![],
        TierKind::Apple | TierKind::Apu => vec![Placement::Unified],
        _ if !offload => vec![Placement::Gpu],
        _ if moe => vec![Placement::MoeOffload],
        _ => vec![Placement::LayerOffload, Placement::MoeOffload],
    }
}

fn reference(tier: &Tier, r: &Report) -> ReportRef {
    ReportRef {
        tier_id: tier.id.clone(),
        model: r.model.clone(),
        setup: r.setup.clone(),
        decode_tps: r.decode_tps,
        prefill_tps: r.prefill_tps,
        test: r.test.clone(),
        source_url: r.source_url.clone(),
        date: r.date.clone(),
        origin: r.origin.clone(),
    }
}

/// What people reported for a pick: the same model on this tier, else the same model on any
/// tier placed the same way, else other models placed the same way on this tier and of the same
/// type (mixture of experts or dense; a dense 33B is not as fast as a 3B-active MoE). Only reports
/// read on the page (`verified`) count. `None` when nothing matches.
/// `per_token_b` is the pick's active parameters (or all of them for a dense model).
pub fn expectation(data: &BuildsData, tier: &Tier, model_id: &str, offload: bool, moe: bool, per_token_b: Option<f64>) -> Option<SpeedExpectation> {
    let want = placements(tier.kind, offload, moe);
    let usable = |r: &&Report| r.verified && r.in_ranges && want.contains(&r.placement);
    let alike = |r: &&Report| match (r.active_b, per_token_b) {
        (Some(a), Some(b)) if b > 0.0 => (0.5..=2.0).contains(&(a / b)),
        _ => true,
    };
    let same = |r: &&Report| r.hub_id.as_deref() == Some(model_id);
    let here: Vec<ReportRef> = tier.reports.iter().filter(usable).filter(same).map(|r| reference(tier, r)).collect();
    let (refs, basis) = if !here.is_empty() {
        (here, Basis::SameModelThisTier)
    } else {
        let other: Vec<ReportRef> = data
            .tiers
            .iter()
            .flat_map(|t| t.reports.iter().filter(usable).filter(same).map(move |r| reference(t, r)))
            .collect();
        if !other.is_empty() {
            (other, Basis::SameModelOtherTier)
        } else {
            let similar: Vec<ReportRef> =
                tier.reports.iter().filter(usable).filter(|r| r.moe.is_none_or(|x| x == moe)).filter(alike).map(|r| reference(tier, r)).collect();
            if similar.is_empty() {
                return None;
            }
            (similar, Basis::TierSimilarPlacement)
        }
    };
    let decode = refs.iter().map(|r| r.decode_tps);
    let prefill: Vec<f64> = refs.iter().filter_map(|r| r.prefill_tps).collect();
    let ours = refs.iter().filter(|r| r.origin == "reference_pc").count();
    let label = if ours == 0 { LABEL } else if ours == refs.len() { LABEL_REFERENCE } else { LABEL_MIXED };
    Some(SpeedExpectation {
        decode_low: decode.clone().fold(f64::INFINITY, f64::min),
        decode_high: decode.fold(0.0, f64::max),
        prefill_low: prefill.iter().cloned().reduce(f64::min),
        prefill_high: prefill.iter().cloned().reduce(f64::max),
        basis,
        label: label.into(),
        reports: refs,
    })
}

/// `plan` plus the community speed ranges for each pick on `tier`.
pub fn plan_for_tier(hub: &HubData, data: &BuildsData, tier: &Tier, budget: PlanBudget) -> Plan {
    let mut p = plan(hub, budget);
    for (pick, offload) in [(p.full_gpu.as_mut(), false), (p.offload.as_mut(), true)] {
        if let Some(x) = pick {
            let moe = x.active_params_b.is_some();
            x.expected = expectation(data, tier, &x.model_id, offload, moe, x.active_params_b.or(x.params_b));
        }
    }
    p
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TierBrief {
    pub id: String,
    pub name: String,
    pub kind: TierKind,
    pub memory_gb: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Upgrade {
    pub tier: Tier,
    pub plan: Plan,
    /// Plain-language differences from the current plan.
    pub unlocks: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct BuildView {
    pub version: String,
    pub updated: String,
    pub label: String,
    pub note: String,
    pub machine: MachineProfile,
    pub matched: TierMatch,
    /// The tier shown (the matched one, or the one the user picked).
    pub tier: Tier,
    /// True when `tier` was picked by the user rather than matched to this PC.
    pub browsing: bool,
    pub budget: PlanBudget,
    pub plan: Plan,
    pub upgrade: Option<Upgrade>,
    pub tiers: Vec<TierBrief>,
}

fn unlocks(now: &Plan, next: &Plan) -> Vec<String> {
    let mut out = Vec::new();
    let line = |label: &str, a: &Option<Pick>, b: &Option<Pick>, out: &mut Vec<String>| match (a, b) {
        (_, None) => {}
        (Some(a), Some(b)) if a.model_id == b.model_id => {
            if b.bytes > a.bytes {
                out.push(format!("{label}: {} at {} instead of {}.", b.name, b.quant, a.quant));
            }
        }
        (_, Some(b)) => out.push(format!("{label}: {} ({}).", b.name, b.quant)),
    };
    if let (Some(o), Some(f)) = (&now.offload, &next.full_gpu) {
        if o.model_id == f.model_id {
            out.push(format!("{} moves fully onto the GPU ({}): no more RAM offload.", f.name, f.quant));
        }
    }
    if out.is_empty() {
        line("Fully on the GPU", &now.full_gpu, &next.full_gpu, &mut out);
    }
    line("With RAM offload", &now.offload, &next.offload, &mut out);
    if out.is_empty() {
        out.push("The same picks, with more room for context and parallel requests.".into());
    }
    out
}

/// The whole "Your build" view for this machine. `tier_id` shows another tier (browsing) with
/// that tier's typical memory instead of this machine's. `None` when the data has no tier for
/// this kind of machine or `tier_id` is unknown.
pub fn view(hub: &HubData, data: &BuildsData, hw: &HardwareInfo, tier_id: Option<&str>) -> Option<BuildView> {
    let machine = profile(hw);
    let matched = match_tier(data, &machine)?;
    let browsing = tier_id.is_some_and(|id| id != matched.tier_id);
    let tier = data.tiers.iter().find(|t| t.id == tier_id.unwrap_or(&matched.tier_id))?.clone();
    let budget = if browsing {
        tier_budget(&tier)
    } else {
        let b = super::fit::memory_budget(hw, None);
        PlanBudget { vram_bytes: b.vram_bytes, ram_bytes: b.ram_bytes }
    };
    let p = plan_for_tier(hub, data, &tier, budget);
    let upgrade = tier.next.as_deref().and_then(|n| data.tiers.iter().find(|t| t.id == n)).map(|next| {
        // A GPU upgrade keeps this machine's RAM; unified-memory tiers bring their own.
        let mut nb = tier_budget(next);
        let discrete = |k: TierKind| matches!(k, TierKind::Gpu | TierKind::MultiGpu | TierKind::Cpu);
        if discrete(tier.kind) && discrete(next.kind) {
            nb.ram_bytes = nb.ram_bytes.max(budget.ram_bytes);
        }
        let np = plan_for_tier(hub, data, next, nb);
        Upgrade { unlocks: unlocks(&p, &np), tier: next.clone(), plan: np }
    });
    Some(BuildView {
        version: data.version.clone(),
        updated: data.updated.clone(),
        label: data.label.clone(),
        note: data.note.clone(),
        machine,
        matched,
        tier,
        browsing,
        budget,
        plan: p,
        upgrade,
        tiers: data.tiers.iter().map(|t| TierBrief { id: t.id.clone(), name: t.name.clone(), kind: t.kind, memory_gb: t.memory_gb }).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hardware::Gpu;
    use crate::library::hub;

    fn gpu(name: &str, vendor: GpuVendor, mb: u64) -> Gpu {
        Gpu { name: name.into(), vendor, vram_total_mb: mb, vram_used_mb: None, driver: None, utilization_pct: None, temperature_c: None, unified: false }
    }

    fn machine(cpu: &str, ram_gib: u64, gpus: Vec<Gpu>) -> HardwareInfo {
        HardwareInfo {
            os: "Windows".into(),
            os_version: None,
            cpu_brand: cpu.into(),
            cpu_cores: 16,
            cpu_threads: 32,
            ram_total_bytes: ram_gib * GIB,
            ram_available_bytes: 0,
            gpus,
            disks: vec![],
        }
    }

    /// The reference PC: RTX 5090 (nvidia-smi reports 32607 MiB), 128 GB RAM.
    fn exia() -> HardwareInfo {
        machine("AMD Ryzen 9 9950X3D 16-Core Processor", 128, vec![gpu("NVIDIA GeForce RTX 5090", GpuVendor::Nvidia, 32607)])
    }

    fn tier_of(hw: &HardwareInfo) -> TierMatch {
        match_tier(&bundled(), &profile(hw)).unwrap()
    }

    #[test]
    fn bundled_data_is_valid_and_cited() {
        let d = bundled();
        assert_eq!(d.label, LABEL);
        assert!(d.tiers.iter().flat_map(|t| &t.reports).all(|r| r.moe.is_some() && r.active_b.is_some()), "every report says MoE or dense and its size");
        assert!(d.tiers.len() >= 12);
        for t in &d.tiers {
            assert!(!t.reports.is_empty(), "{} has no reports", t.id);
            assert!(!t.caveats.is_empty(), "{} has no caveats", t.id);
            for r in &t.reports {
                assert!(r.date.starts_with("20"), "{}: {}", t.id, r.date);
                assert!(!r.setup.is_empty());
            }
        }
        assert!(!BUNDLED_JSON.contains('\u{2014}'), "no em dashes in data/builds.json");
        let hub = hub::bundled();
        for t in &d.tiers {
            for r in &t.reports {
                if let Some(id) = &r.hub_id {
                    assert!(hub.models.iter().any(|m| &m.id == id), "unknown hub id {id}");
                }
            }
        }
    }

    #[test]
    fn parse_rejects_bad_data() {
        let mut d: serde_json::Value = serde_json::from_str(BUNDLED_JSON).unwrap();
        d["tiers"][0]["next"] = "nowhere".into();
        assert!(parse(&d.to_string()).is_err());
        let mut d: serde_json::Value = serde_json::from_str(BUNDLED_JSON).unwrap();
        d["tiers"][0]["reports"][0]["source_url"] = "http://example.com".into();
        assert!(parse(&d.to_string()).is_err());
        let mut d: serde_json::Value = serde_json::from_str(BUNDLED_JSON).unwrap();
        d["schema"] = 99.into();
        assert!(parse(&d.to_string()).is_err());
        let mut d: serde_json::Value = serde_json::from_str(BUNDLED_JSON).unwrap();
        let first = d["tiers"][0].clone();
        d["tiers"].as_array_mut().unwrap().push(first);
        assert!(parse(&d.to_string()).is_err());
    }

    #[test]
    fn matches_single_gpus() {
        let m = tier_of(&exia());
        assert_eq!(m.tier_id, "gpu-32gb");
        assert!(m.exact);
        let nv = |mb| machine("Intel Core i7", 32, vec![gpu("NVIDIA GeForce RTX", GpuVendor::Nvidia, mb)]);
        assert_eq!(tier_of(&nv(8188)).tier_id, "gpu-8gb");
        assert_eq!(tier_of(&nv(12288)).tier_id, "gpu-12gb");
        assert_eq!(tier_of(&nv(16376)).tier_id, "gpu-16gb");
        assert_eq!(tier_of(&nv(24564)).tier_id, "gpu-24gb");
        let small = tier_of(&nv(6144));
        assert_eq!(small.tier_id, "gpu-8gb");
        assert!(!small.exact);
        assert!(small.reason.contains("below"), "{}", small.reason);
        let big = tier_of(&nv(49152));
        assert_eq!(big.tier_id, "gpu-32gb");
        assert!(!big.exact, "a 48 GB card is above the 32 GB tier");
    }

    #[test]
    fn matches_other_kinds() {
        let two = machine("Intel Xeon", 64, vec![gpu("RTX 3090", GpuVendor::Nvidia, 24576), gpu("RTX 3090", GpuVendor::Nvidia, 24576)]);
        assert_eq!(profile(&two).kind, TierKind::MultiGpu);
        assert_eq!(tier_of(&two).tier_id, "dual-48gb");
        // Two small cards fall back to the single-GPU tiers by the larger one.
        let pair = machine("Intel", 32, vec![gpu("RTX 3060", GpuVendor::Nvidia, 12288), gpu("RTX 3060", GpuVendor::Nvidia, 12288)]);
        assert_eq!(tier_of(&pair).tier_id, "gpu-12gb");
        let cpu = machine("Intel Core i7", 64, vec![gpu("Intel UHD Graphics", GpuVendor::Intel, 128)]);
        assert_eq!(profile(&cpu).kind, TierKind::Cpu);
        assert_eq!(tier_of(&cpu).tier_id, "cpu-64gb");
        assert_eq!(tier_of(&machine("AMD Ryzen 9", 128, vec![])).tier_id, "cpu-128gb");
        let mac = |gb: u64| machine("Apple M4 Max", gb, vec![gpu("Apple GPU", GpuVendor::Apple, crate::hardware::apple_gpu_budget_mb(gb * 1024))]);
        assert_eq!(tier_of(&mac(16)).tier_id, "apple-16gb");
        assert_eq!(tier_of(&mac(24)).tier_id, "apple-16gb");
        assert_eq!(tier_of(&mac(36)).tier_id, "apple-36gb");
        assert_eq!(tier_of(&mac(48)).tier_id, "apple-36gb");
        assert_eq!(tier_of(&mac(64)).tier_id, "apple-64gb");
        assert_eq!(tier_of(&mac(128)).tier_id, "apple-128gb");
        let strix = machine("AMD RYZEN AI MAX+ 395 w/ Radeon 8060S", 128, vec![gpu("AMD Radeon(TM) 8060S Graphics", GpuVendor::Amd, 98304)]);
        assert_eq!(profile(&strix).kind, TierKind::Apu);
        assert_eq!(tier_of(&strix).tier_id, "strix-halo-128gb");
    }

    #[test]
    fn plans_the_reference_pc() {
        let hub = hub::bundled();
        let data = bundled();
        let v = view(&hub, &data, &exia(), None).unwrap();
        assert!(!v.browsing);
        let full = v.plan.full_gpu.as_ref().unwrap();
        // Highest index score with a quant inside 32 GB: Nanbeige4.3 33B (20.4); Q4_K_M fits with headroom.
        assert_eq!(full.model_id, "nanbeige4.3-33b");
        assert!(matches!(full.fit, FitLabel::Fits | FitLabel::Tight));
        assert_eq!(full.gpu_share, 1.0);
        let off = v.plan.offload.as_ref().unwrap();
        // Qwen3.8 Flash Next (28.5) beats GLM-5.3 Flash (27.7); DeepSeek V4.1 Flash 1214 has no score on this index version.
        assert_eq!(off.model_id, "qwen3.8-flash-next");
        assert_eq!(off.quant, "UD-Q4_K_XL", "largest quant within VRAM + 60% of RAM (111 GB)");
        assert!(off.gpu_share < 0.5);
        assert!(off.notes[0].contains("--n-cpu-moe"));
        assert!(v.plan.offload_is_step_up);
        // The owner's own Flash Next run is the only report of that model.
        let e = off.expected.as_ref().unwrap();
        assert_eq!(e.basis, Basis::SameModelThisTier);
        assert_eq!(e.label, LABEL_REFERENCE);
        assert_eq!(e.decode_low, 32.1);
        // Nanbeige is dense and unreported: the range comes from dense full-GPU runs on the tier only,
        // never from the 3B-active MoE figures (194 to 282 tok/s).
        let e = full.expected.as_ref().unwrap();
        assert_eq!(e.basis, Basis::TierSimilarPlacement);
        assert!(e.decode_high < 150.0, "{e:?}");
        assert!(e.reports.iter().all(|r| r.source_url.starts_with("https://")));
        let up = v.upgrade.as_ref().unwrap();
        assert_eq!(up.tier.id, "dual-48gb");
        assert!(!up.unlocks.is_empty());
    }

    #[test]
    fn same_model_reports_win() {
        let hub = hub::bundled();
        let data = bundled();
        let tier = data.tiers.iter().find(|t| t.id == "gpu-24gb").unwrap();
        let e = expectation(&data, tier, "gpt-oss-120b", true, true, Some(5.1)).unwrap();
        assert_eq!(e.basis, Basis::SameModelThisTier);
        assert_eq!(e.decode_low, 21.96);
        assert_eq!(e.decode_high, 21.96, "the layer-offload counter-example is not an expert-offload report");
        assert_eq!(e.label, LABEL);
        let e = expectation(&data, tier, "qwen3-coder-next", true, true, Some(3.0)).unwrap();
        assert_eq!(e.basis, Basis::SameModelOtherTier);
        assert!(e.reports.iter().all(|r| r.tier_id != "gpu-24gb"));
        // Unverified reports never count.
        let cpu = data.tiers.iter().find(|t| t.id == "cpu-64gb").unwrap();
        let e = expectation(&data, cpu, "nothing", false, true, None).unwrap();
        assert!(expectation(&data, cpu, "nothing", false, false, None).is_none(), "no dense CPU report on this tier");
        assert!(e.reports.iter().all(|r| r.decode_tps != 12.0));
        // The 12-channel EPYC server is shown but never sets the CPU tier's range.
        let big = data.tiers.iter().find(|t| t.id == "cpu-128gb").unwrap();
        let e = expectation(&data, big, "nothing", false, true, Some(6.0)).unwrap();
        assert!(e.decode_high < 20.0, "{e:?}");
        // Unified memory past the GPU share: no range at all.
        let mac = data.tiers.iter().find(|t| t.id == "apple-64gb").unwrap();
        assert!(expectation(&data, mac, "gpt-oss-120b", true, true, Some(5.1)).is_none());
        let _ = hub;
    }

    #[test]
    fn browsing_another_tier_uses_its_typical_memory() {
        let hub = hub::bundled();
        let data = bundled();
        let v = view(&hub, &data, &exia(), Some("gpu-8gb")).unwrap();
        assert!(v.browsing);
        assert_eq!(v.matched.tier_id, "gpu-32gb");
        assert_eq!(v.budget.vram_bytes, 8 * GIB);
        let full = v.plan.full_gpu.as_ref().unwrap();
        assert!(full.bytes as f64 <= 8.0 * GIB as f64);
        let off = v.plan.offload.as_ref().unwrap();
        assert!(off.active_params_b.is_some(), "an 8 GB card's offload pick is a mixture of experts: {}", off.model_id);
        assert!(view(&hub, &data, &exia(), Some("nope")).is_none());
        // A Mac's offload room is what is left after the GPU share.
        let mac = data.tiers.iter().find(|t| t.id == "apple-64gb").unwrap();
        let b = tier_budget(mac);
        assert_eq!((b.vram_bytes, b.ram_bytes), (48 * GIB, 16 * GIB));
    }

    #[test]
    fn dense_offload_gets_a_warning() {
        let hub = hub::bundled();
        // 24 GiB and little RAM: Llama 3.3 70B is the only big dense option in some budgets; check
        // the note on whatever dense pick comes out of a plan that forces one.
        let only_dense = HubData { models: hub.models.iter().filter(|m| m.id == "llama-3.3-70b").cloned().collect(), ..hub.clone() };
        let p = plan(&only_dense, PlanBudget { vram_bytes: 24 * GIB, ram_bytes: 64 * GIB });
        assert!(p.full_gpu.is_none());
        let off = p.offload.unwrap();
        assert!(off.notes[0].starts_with("Dense model"));
        assert!(p.offload_is_step_up);
    }
}
