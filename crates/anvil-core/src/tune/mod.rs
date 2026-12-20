//! The tuner: measured search over llama.cpp settings on this PC (docs/TUNER.md).
//!
//! The Optimizer (`crate::optimize`) picks settings from rules and estimates. The tuner starts
//! from that pick (the baseline) and checks it: it starts llama-server with one candidate at a
//! time, runs a short probe (`probe_suite`), stops the server, and keeps a change only when it
//! wins clearly. Settings are tried in order of how much they moved speed on the author's RTX
//! 5090 PC (2026-12-19): speculative decoding first (2x faster on a dense model that fits, 2.5x
//! slower with experts in RAM), then its draft length, then the MoE expert split or GPU layers,
//! batch sizes, the KV cache type and CPU threads. At the end the baseline and the winner run
//! once more each, so heat or a busy PC cannot fake a win.
//!
//! This module is pure: [`Planner`] decides what to try next from what was measured. The loop
//! that starts engines and runs probes is [`driver`]; the process it starts is [`host`].

pub mod driver;
pub mod host;

use std::collections::VecDeque;

use serde::{Deserialize, Serialize};

use crate::bench::BenchResult;
use crate::bench::suite::{Scenario, Suite};
use crate::optimize::Goal;
use crate::profiles::{CpuMoe, GpuLayers, Profile};

/// A change counts as a win only when it beats the leader by at least this share.
pub const MIN_GAIN: f64 = 0.03;
/// The win bar never rises above this, however noisy the runs.
pub const MAX_GAIN_BAR: f64 = 0.15;
/// A trial whose GPU memory peak comes this close to the card's total is not trusted: on Windows
/// the driver starts paging GPU memory to system RAM there, and prompt reading collapsed (Mistral
/// 5 Nano at --n-cpu-moe 19 and 20 peaked at 31.95 of 32.6 GB and read prompts 1.4 to 2.7 times
/// slower; author's RTX 5090 PC, 2026-12-20).
pub const NEAR_FULL_MB: u64 = 700;
/// Trials a tune runs at most unless asked otherwise (the confirm runs come on top).
pub const DEFAULT_MAX_TRIALS: u32 = 16;
/// Step for the expert split and GPU layer walks.
const LAYER_STEP: u32 = 2;
/// llama.cpp's default draft length (`--spec-draft-n-max`, common/common.h).
const DEFAULT_DRAFT_MAX: u32 = 3;
const MAX_DRAFT: u32 = 8;

/// How the tuner drafts.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Spec {
    Off,
    /// The model's own multi-token-prediction layers (`--spec-type draft-mtp`).
    Mtp { n_max: Option<u32> },
    /// The profile's draft model.
    Draft { n_max: Option<u32> },
}

impl Spec {
    fn n_max(&self) -> Option<u32> {
        match self {
            Spec::Off => None,
            Spec::Mtp { n_max } | Spec::Draft { n_max } => *n_max,
        }
    }
    fn with_n_max(&self, n: u32) -> Spec {
        match self {
            Spec::Off => Spec::Off,
            Spec::Mtp { .. } => Spec::Mtp { n_max: Some(n) },
            Spec::Draft { .. } => Spec::Draft { n_max: Some(n) },
        }
    }
    fn same_kind(&self, other: &Spec) -> bool {
        std::mem::discriminant(self) == std::mem::discriminant(other)
    }
}

/// The settings the tuner changes; everything else stays as the base profile has it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Settings {
    pub spec: Spec,
    /// `--n-cpu-moe N` (MoE models split between GPU and RAM).
    pub cpu_moe: Option<u32>,
    /// `-ngl N` (dense models that do not fit).
    pub gpu_layers: Option<u32>,
    /// `-b` and `-ub`; `None` keeps the engine default (2048 / 512).
    pub batch: Option<(u32, u32)>,
    /// `-ctk`/`-ctv`; `None` keeps f16.
    pub kv: Option<String>,
    /// `--threads`; `None` keeps the engine default.
    pub threads: Option<u32>,
}

impl Settings {
    /// The settings a profile already has.
    pub fn from_profile(p: &Profile) -> Settings {
        let spec = if p.spec_type.as_deref().is_some_and(|t| t.split(',').any(|x| x.trim() == "draft-mtp")) {
            Spec::Mtp { n_max: p.draft_max }
        } else if p.draft().is_some() {
            Spec::Draft { n_max: p.draft_max }
        } else {
            Spec::Off
        };
        Settings {
            spec,
            cpu_moe: match p.cpu_moe {
                Some(CpuMoe::Layers(k)) => Some(k),
                _ => None,
            },
            gpu_layers: match p.gpu_layers {
                GpuLayers::Count(n) => Some(n),
                _ => None,
            },
            batch: match (p.batch, p.ubatch) {
                (Some(b), Some(u)) => Some((b, u)),
                (Some(b), None) => Some((b, 512.min(b))),
                (None, Some(u)) => Some((2048.max(u), u)),
                (None, None) => None,
            },
            kv: p.kv_cache.clone().filter(|k| !k.eq_ignore_ascii_case("f16")),
            threads: p.threads,
        }
    }

    /// `base` with these settings. `draft_model` is the draft file a `Spec::Draft` uses.
    pub fn apply(&self, base: &Profile, draft_model: Option<&str>) -> Profile {
        let mut p = base.clone();
        p.own_server = true;
        p.spec_type = None;
        p.draft_model = None;
        p.draft_max = None;
        p.draft_min = None;
        match &self.spec {
            Spec::Off => {}
            Spec::Mtp { n_max } => {
                p.spec_type = Some("draft-mtp".into());
                p.draft_max = *n_max;
            }
            Spec::Draft { n_max } => {
                p.draft_model = draft_model.map(str::to_string);
                p.draft_max = *n_max;
            }
        }
        if let Some(k) = self.cpu_moe {
            p.cpu_moe = Some(CpuMoe::Layers(k));
        }
        if let Some(n) = self.gpu_layers {
            p.gpu_layers = GpuLayers::Count(n);
        }
        match self.batch {
            Some((b, u)) => {
                p.batch = Some(b);
                p.ubatch = Some(u);
            }
            None => {
                p.batch = None;
                p.ubatch = None;
            }
        }
        match &self.kv {
            Some(k) => {
                p.kv_cache = Some(k.clone());
                p.kv_cache_v = None;
                // A quantized V cache needs flash attention in llama.cpp.
                if crate::profiles::kv_is_quantized(k) && p.flash_attention.is_none() {
                    p.flash_attention = Some(true);
                }
            }
            None => {
                p.kv_cache = None;
                p.kv_cache_v = None;
            }
        }
        p.threads = self.threads;
        p
    }

    /// A short description, as the trial table shows it.
    pub fn describe(&self) -> String {
        let mut parts = Vec::new();
        parts.push(match &self.spec {
            Spec::Off => "drafting off".to_string(),
            Spec::Mtp { n_max } => format!("MTP drafting, {} ahead", n_max.unwrap_or(DEFAULT_DRAFT_MAX)),
            Spec::Draft { n_max } => format!("draft model, {} ahead", n_max.unwrap_or(DEFAULT_DRAFT_MAX)),
        });
        if let Some(k) = self.cpu_moe {
            parts.push(format!("--n-cpu-moe {k}"));
        }
        if let Some(n) = self.gpu_layers {
            parts.push(format!("-ngl {n}"));
        }
        parts.push(match self.batch {
            Some((b, u)) => format!("-b {b} -ub {u}"),
            None => "default batch".into(),
        });
        parts.push(format!("KV {}", self.kv.as_deref().unwrap_or("f16")));
        if let Some(t) = self.threads {
            parts.push(format!("{t} threads"));
        }
        parts.join(", ")
    }
}

/// What the tuner knows about the model and the machine.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct TuneFacts {
    pub is_moe: bool,
    /// Layers (blocks) in the model, for the expert split and GPU layer walks.
    pub blocks: u32,
    /// The file carries MTP layers.
    pub has_mtp: bool,
    /// A draft model file the person gave.
    #[serde(default)]
    pub draft_model: Option<String>,
    /// The installed llama-server takes `--spec-type` (MTP drafting).
    pub spec_type_supported: bool,
    /// Physical CPU cores (the threads candidates).
    pub cpu_cores: u32,
}

impl TuneFacts {
    /// Facts from the GGUF header, the machine and the installed llama-server's `--help`.
    pub fn read(info: &crate::library::gguf::GgufInfo, draft_model: Option<String>, help: Option<&crate::engines::flags::HelpFlags>, cpu_cores: usize) -> TuneFacts {
        TuneFacts {
            is_moe: crate::optimize::is_moe(info),
            blocks: info.block_count.unwrap_or(0).min(u32::MAX as u64) as u32,
            has_mtp: crate::optimize::has_mtp(info),
            draft_model: draft_model.filter(|d| !d.trim().is_empty()),
            // Without the help text, assume a current build.
            spec_type_supported: help.is_none_or(|h| h.is_empty() || h.accepts("--spec-type")),
            cpu_cores: cpu_cores.min(u32::MAX as usize) as u32,
        }
    }
}

/// What a tune optimizes for: weights over decode speed, prompt reading and total throughput
/// with 4 requests at once. Rule of thumb, from what each goal spends its time on.
pub fn weights(goal: Goal) -> [(Metric, f64); 3] {
    match goal {
        Goal::Chat => [(Metric::Decode, 0.8), (Metric::Prompt, 0.2), (Metric::Parallel, 0.0)],
        Goal::CodingAgent => [(Metric::Decode, 0.5), (Metric::Prompt, 0.5), (Metric::Parallel, 0.0)],
        Goal::LongDocuments => [(Metric::Decode, 0.4), (Metric::Prompt, 0.6), (Metric::Parallel, 0.0)],
        Goal::Subagents => [(Metric::Decode, 0.15), (Metric::Prompt, 0.15), (Metric::Parallel, 0.7)],
        Goal::Extraction => [(Metric::Decode, 0.0), (Metric::Prompt, 0.5), (Metric::Parallel, 0.5)],
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Metric {
    Decode,
    Prompt,
    Parallel,
}

/// The probe a trial runs: short chat (decode), one long prompt (prompt reading), and four
/// requests at once for the agent goals. About 20 to 40 seconds on a model that fits.
///
/// With drafting on, decode speed swings with how many drafts each reply accepts (10 to 12% per
/// request on Qwen3.8-27B with MTP, against 0.2% without), so the chat part runs 6 replies of up
/// to 512 tokens instead of 3 of 256.
pub fn probe_suite(goal: Goal, drafting: bool) -> Suite {
    let sc = |id: &str, description: &str, prompt_tokens: u32, max_tokens: u32, concurrency: u32, repeats: u32| Scenario {
        id: id.into(),
        description: description.into(),
        prompt_tokens,
        max_tokens,
        concurrency,
        repeats,
        fixed_output: false,
    };
    let mut scenarios = vec![if drafting { sc("chat", "Short prompt, up to 512 tokens out", 64, 512, 1, 6) } else { sc("chat", "Short prompt, up to 256 tokens out", 64, 256, 1, 3) }];
    if goal == Goal::LongDocuments {
        scenarios.push(sc("prefill-16k", "16K-token prompt, up to 16 tokens out", 16_384, 16, 1, 2));
    } else {
        scenarios.push(sc("prefill-4k", "4K-token prompt, up to 16 tokens out", 4096, 16, 1, 2));
    }
    if weights(goal).iter().any(|(m, w)| *m == Metric::Parallel && *w > 0.0) {
        scenarios.push(sc("parallel-4", "Four short requests at once, up to 256 tokens each", 64, 256, 4, 2));
    }
    Suite { id: "tune-probe".into(), name: "Tuner probe".into(), description: "Short chat, one long prompt and, for agent goals, four requests at once.".into(), scenarios }
}

/// What one trial measured.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Measures {
    /// Median decode speed of the short chat requests, tok/s.
    pub decode_tps: f64,
    /// Spread of those (coefficient of variation).
    pub decode_cv: f64,
    /// How many chat replies the median and spread come from.
    #[serde(default)]
    pub decode_n: usize,
    /// Median prompt reading speed of the long prompt, tok/s.
    pub prompt_tps: f64,
    /// Median time to first token of the long prompt, seconds.
    pub prompt_wait_s: f64,
    /// Total tok/s with four requests at once, when the probe ran them.
    #[serde(default)]
    pub parallel_tps: Option<f64>,
    #[serde(default)]
    pub vram_peak_mb: Option<u64>,
    #[serde(default)]
    pub vram_total_mb: Option<u64>,
    /// The engine process's memory after the probe.
    #[serde(default)]
    pub ram_mb: Option<u64>,
    /// Seconds from start until the server answered ready.
    pub load_s: f64,
    /// Accepted share of drafted tokens, when the server drafted.
    #[serde(default)]
    pub draft_acceptance: Option<f64>,
}

impl Measures {
    /// The probe's numbers from a finished run (`load_s` and `ram_mb` come from the host).
    pub fn from_result(r: &BenchResult) -> Measures {
        let find = |pred: &dyn Fn(&str) -> bool| r.scenarios.iter().find(|s| pred(&s.id));
        let mut m = Measures::default();
        if let Some(chat) = find(&|id| id == "chat") {
            m.decode_tps = chat.decode_tps.median;
            m.decode_cv = chat.decode_tps.cv;
            m.decode_n = chat.decode_tps.n;
            let drafted: u64 = chat.requests.iter().filter_map(|q| q.draft_tokens).sum();
            let accepted: u64 = chat.requests.iter().filter_map(|q| q.draft_accepted).sum();
            if drafted > 0 {
                m.draft_acceptance = Some(accepted as f64 / drafted as f64);
            }
        }
        if let Some(pre) = find(&|id| id.starts_with("prefill")) {
            m.prompt_tps = pre.prefill_tps.median;
            m.prompt_wait_s = pre.ttft_s.median;
        }
        if let Some(par) = find(&|id| id.starts_with("parallel")) {
            m.parallel_tps = Some(par.round_tps.median.max(par.aggregate_tps));
        }
        m.vram_peak_mb = r.gpu.as_ref().map(|g| g.vram_peak_mb).filter(|v| *v > 0);
        m.vram_total_mb = r.gpu.as_ref().map(|g| g.vram_total_mb).filter(|v| *v > 0);
        m
    }

    /// The GPU memory peak came within [`NEAR_FULL_MB`] of the card's total.
    pub fn near_full(&self) -> bool {
        matches!((self.vram_peak_mb, self.vram_total_mb), (Some(p), Some(t)) if p + NEAR_FULL_MB >= t)
    }

    /// How uncertain the decode median is: its spread over the square root of the replies.
    pub fn noise(&self) -> f64 {
        self.decode_cv / (self.decode_n.max(1) as f64).sqrt()
    }

    fn metric(&self, m: Metric) -> f64 {
        match m {
            Metric::Decode => self.decode_tps,
            Metric::Prompt => self.prompt_tps,
            Metric::Parallel => self.parallel_tps.unwrap_or(0.0),
        }
    }
}

/// One number to compare trials by: the weighted geometric mean of the goal's measures
/// ([`weights`]). 0 when a measure the goal needs is missing.
pub fn score(goal: Goal, m: &Measures) -> f64 {
    let mut log_sum = 0.0;
    for (metric, w) in weights(goal) {
        if w <= 0.0 {
            continue;
        }
        let v = m.metric(metric);
        if v <= 0.0 || !v.is_finite() {
            return 0.0;
        }
        log_sum += w * v.ln();
    }
    log_sum.exp()
}

/// The share a challenger must gain over the leader: [`MIN_GAIN`], or twice the larger noise of
/// the two ([`Measures::noise`], or the spread between runs of the same settings) when that is
/// more, capped at [`MAX_GAIN_BAR`].
pub fn win_bar(leader_noise: f64, challenger_noise: f64) -> f64 {
    (2.0 * leader_noise.max(challenger_noise)).clamp(MIN_GAIN, MAX_GAIN_BAR)
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Axis {
    Baseline,
    Speculative,
    DraftLength,
    Offload,
    Batch,
    KvCache,
    Threads,
    Confirm,
}

impl Axis {
    pub fn label(self) -> &'static str {
        match self {
            Axis::Baseline => "Optimizer's pick",
            Axis::Speculative => "Speculative decoding",
            Axis::DraftLength => "Draft length",
            Axis::Offload => "GPU / RAM split",
            Axis::Batch => "Batch sizes",
            Axis::KvCache => "KV cache",
            Axis::Threads => "CPU threads",
            Axis::Confirm => "Confirm run",
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum TrialStatus {
    Ok,
    /// Ran out of memory while loading or serving.
    DoesNotFit,
    Failed,
    Cancelled,
}

/// One candidate as the planner hands it out.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Candidate {
    pub index: u32,
    pub axis: Axis,
    pub settings: Settings,
    pub description: String,
}

/// One trial as recorded.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Trial {
    pub index: u32,
    pub axis: Axis,
    pub settings: Settings,
    pub description: String,
    pub status: TrialStatus,
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default)]
    pub measures: Option<Measures>,
    /// [`score`] of the measures; 0 for a trial that did not run.
    pub score: f64,
    /// This trial became the leader when it finished.
    pub kept: bool,
}

/// What the planner works through, in order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Stage {
    Baseline,
    Speculative,
    DraftLength,
    Offload,
    OffloadFine,
    Batch,
    KvCache,
    Threads,
    Confirm,
    Done,
}

/// Decides what to try next from what was measured. Feed it with [`Planner::record`] after
/// each [`Planner::next`]; it ends with [`Planner::finish`].
#[derive(Clone, Debug)]
pub struct Planner {
    goal: Goal,
    facts: TuneFacts,
    max_trials: u32,
    baseline: Settings,
    stage: Stage,
    queue: VecDeque<(Axis, Settings)>,
    /// The leader's draft length or layer value when the current walk step was queued: a
    /// leader that moved away from it won the step, so the walk goes on that way.
    walk_from: Option<i64>,
    leader: Option<(Settings, f64, f64)>,
    trials: Vec<Trial>,
    pending: Option<Candidate>,
    stopped_early: Option<String>,
    confirm_queued: bool,
}

impl Planner {
    pub fn new(goal: Goal, base: &Profile, facts: TuneFacts, max_trials: u32) -> Planner {
        let baseline = Settings::from_profile(base);
        let mut queue = VecDeque::new();
        queue.push_back((Axis::Baseline, baseline.clone()));
        Planner {
            goal,
            facts,
            max_trials: max_trials.max(1),
            baseline,
            stage: Stage::Baseline,
            queue,
            walk_from: None,
            leader: None,
            trials: Vec::new(),
            pending: None,
            stopped_early: None,
            confirm_queued: false,
        }
    }

    pub fn trials(&self) -> &[Trial] {
        &self.trials
    }

    pub fn baseline(&self) -> &Settings {
        &self.baseline
    }

    /// The current leader's settings and score.
    pub fn leader(&self) -> Option<(&Settings, f64)> {
        self.leader.as_ref().map(|(s, sc, _)| (s, *sc))
    }

    fn search_trials(&self) -> u32 {
        self.trials.iter().filter(|t| t.axis != Axis::Confirm).count() as u32
    }

    fn tried(&self, s: &Settings) -> bool {
        self.trials.iter().any(|t| t.axis != Axis::Confirm && &t.settings == s) || self.queue.iter().any(|(_, q)| q == s)
    }

    /// Stop searching (time budget spent, or the person asked): go straight to the confirm runs.
    pub fn stop_search(&mut self, why: impl Into<String>) {
        if !matches!(self.stage, Stage::Confirm | Stage::Done) {
            self.stopped_early = Some(why.into());
            self.queue.clear();
            self.stage = Stage::Confirm;
        }
    }

    /// End the tune now (the person pressed Stop): no confirm runs.
    pub fn cancel(&mut self) {
        self.stopped_early = Some("stopped before the end".into());
        self.queue.clear();
        self.pending = None;
        self.stage = Stage::Done;
    }

    /// The next candidate to run, or `None` when the tune is over.
    pub fn next(&mut self) -> Option<Candidate> {
        assert!(self.pending.is_none(), "record the last candidate before asking for the next");
        loop {
            if self.stage == Stage::Done {
                return None;
            }
            if self.stage != Stage::Confirm && self.stage != Stage::Baseline && self.search_trials() >= self.max_trials {
                self.stop_search(format!("stopped after {} trials", self.max_trials));
            }
            if let Some((axis, settings)) = self.queue.pop_front() {
                let c = Candidate { index: self.trials.len() as u32 + 1, axis, description: settings.describe(), settings };
                self.pending = Some(c.clone());
                return Some(c);
            }
            self.advance();
        }
    }

    /// Record what the last candidate from [`Planner::next`] measured (`None` when it did not
    /// run: see `status`).
    pub fn record(&mut self, status: TrialStatus, measures: Option<Measures>, message: Option<String>) {
        let c = self.pending.take().expect("record follows next");
        let sc = match (&status, &measures) {
            (TrialStatus::Ok, Some(m)) => score(self.goal, m),
            _ => 0.0,
        };
        let cv = measures.as_ref().map(|m| m.noise()).unwrap_or(0.0);
        let near_full = measures.as_ref().is_some_and(|m| m.near_full());
        let message = match (&measures, near_full) {
            (Some(m), true) => {
                let gb = |mb: u64| mb as f64 / 1024.0;
                let note = format!(
                    "GPU memory nearly full ({:.1} of {:.1} GB): the driver may page it to system RAM, so this run cannot take the lead",
                    gb(m.vram_peak_mb.unwrap_or(0)),
                    gb(m.vram_total_mb.unwrap_or(0))
                );
                Some(match message {
                    Some(x) => format!("{note}; {x}"),
                    None => note,
                })
            }
            _ => message,
        };
        let mut kept = false;
        if c.axis == Axis::Baseline {
            if sc > 0.0 {
                self.leader = Some((c.settings.clone(), sc, cv));
                kept = true;
            }
        } else if c.axis != Axis::Confirm && sc > 0.0 && !near_full {
            if let Some((_, lead, lead_cv)) = &self.leader {
                if sc > lead * (1.0 + win_bar(*lead_cv, cv)) {
                    self.leader = Some((c.settings.clone(), sc, cv));
                    kept = true;
                }
            }
        }
        if c.axis == Axis::Baseline && sc <= 0.0 {
            // Nothing to compare against: the baseline itself must run.
            self.stopped_early = Some(match &message {
                Some(m) => format!("the starting settings did not run: {m}"),
                None => "the starting settings did not run".into(),
            });
            self.queue.clear();
            self.stage = Stage::Done;
        }
        self.trials.push(Trial { index: c.index, axis: c.axis, settings: c.settings, description: c.description, status, message, measures, score: sc, kept });
    }

    /// The leader's position on the layer walk: (value, a step up puts more on the CPU).
    fn layer_value(&self, s: &Settings) -> Option<(i64, bool)> {
        match (s.cpu_moe.filter(|_| self.facts.is_moe), s.gpu_layers) {
            (Some(k), _) => Some((k as i64, true)),
            (None, Some(g)) => Some((g as i64, false)),
            _ => None,
        }
    }

    /// Move to the next stage and queue its candidates.
    fn advance(&mut self) {
        let Some((lead, _, _)) = self.leader.clone() else {
            self.stage = Stage::Done;
            return;
        };
        let f = &self.facts;
        let offloaded = lead.cpu_moe.is_some_and(|k| k > 0) || lead.gpu_layers.is_some();
        let single_stream = !matches!(self.goal, Goal::Subagents | Goal::Extraction);
        let mut cands: Vec<(Axis, Settings)> = Vec::new();
        let next_stage = match self.stage {
            Stage::Baseline => {
                if single_stream && f.spec_type_supported && (f.has_mtp || f.draft_model.is_some()) {
                    let mut options = vec![Spec::Off];
                    if f.has_mtp {
                        options.push(Spec::Mtp { n_max: None });
                    }
                    if f.draft_model.is_some() {
                        options.push(Spec::Draft { n_max: None });
                    }
                    for spec in options.into_iter().filter(|s| !s.same_kind(&lead.spec)) {
                        cands.push((Axis::Speculative, Settings { spec, ..lead.clone() }));
                    }
                }
                Stage::Speculative
            }
            Stage::Speculative => {
                self.walk_from = lead.spec.n_max().or(Some(DEFAULT_DRAFT_MAX)).map(i64::from);
                if lead.spec != Spec::Off {
                    let n = lead.spec.n_max().unwrap_or(DEFAULT_DRAFT_MAX);
                    for m in [n.saturating_sub(1), n + 1] {
                        if (1..=MAX_DRAFT).contains(&m) {
                            cands.push((Axis::DraftLength, Settings { spec: lead.spec.with_n_max(m), ..lead.clone() }));
                        }
                    }
                }
                Stage::DraftLength
            }
            Stage::DraftLength => {
                // Walk the draft length while it keeps winning.
                if lead.spec != Spec::Off {
                    let n = lead.spec.n_max().unwrap_or(DEFAULT_DRAFT_MAX) as i64;
                    if let Some(from) = self.walk_from.filter(|f| *f != n) {
                        let m = n + (n - from).signum();
                        self.walk_from = Some(n);
                        let step = Settings { spec: lead.spec.with_n_max(m.max(0) as u32), ..lead.clone() };
                        if (1..=MAX_DRAFT as i64).contains(&m) && !self.tried(&step) {
                            self.queue.push_back((Axis::DraftLength, step));
                            return;
                        }
                    }
                }
                self.walk_from = self.layer_value(&lead).map(|(v, _)| v);
                cands.extend(self.layer_steps(&lead, &[-(LAYER_STEP as i64), LAYER_STEP as i64]));
                Stage::Offload
            }
            Stage::Offload => {
                if let (Some((v, cpu_up)), Some(from)) = (self.layer_value(&lead), self.walk_from) {
                    if v != from {
                        let moved = (v - from).signum();
                        let toward_cpu = if cpu_up { moved } else { -moved };
                        self.walk_from = Some(v);
                        let more: Vec<_> = self.layer_steps(&lead, &[toward_cpu * LAYER_STEP as i64]).into_iter().filter(|(_, s)| !self.tried(s)).collect();
                        if !more.is_empty() {
                            self.queue_new(more);
                            return;
                        }
                    }
                }
                cands.extend(self.layer_steps(&lead, &[-1, 1]));
                Stage::OffloadFine
            }
            Stage::OffloadFine => {
                let prompt_matters = weights(self.goal).iter().any(|(m, w)| *m == Metric::Prompt && *w >= 0.5);
                if offloaded || prompt_matters {
                    for b in [(2048, 512), (4096, 1024), (4096, 4096)] {
                        let batch = if b == (2048, 512) { None } else { Some(b) };
                        cands.push((Axis::Batch, Settings { batch, ..lead.clone() }));
                    }
                }
                Stage::Batch
            }
            Stage::Batch => {
                if offloaded && lead.kv.is_none() {
                    let q8 = Settings { kv: Some("q8_0".into()), ..lead.clone() };
                    cands.push((Axis::KvCache, q8.clone()));
                    // The memory q8_0 frees can hold more experts or layers on the GPU.
                    cands.extend(self.layer_steps(&q8, &[-(LAYER_STEP as i64)]).into_iter().map(|(_, s)| (Axis::KvCache, s)));
                }
                Stage::KvCache
            }
            Stage::KvCache => {
                if offloaded && f.cpu_cores >= 4 {
                    for t in [f.cpu_cores / 2, f.cpu_cores - f.cpu_cores / 4] {
                        cands.push((Axis::Threads, Settings { threads: Some(t), ..lead.clone() }));
                    }
                }
                Stage::Threads
            }
            Stage::Threads | Stage::Confirm => {
                if !self.confirm_queued {
                    self.confirm_queued = true;
                    if lead != self.baseline {
                        self.stage = Stage::Confirm;
                        self.queue.push_back((Axis::Confirm, self.baseline.clone()));
                        self.queue.push_back((Axis::Confirm, lead));
                        return;
                    }
                }
                Stage::Done
            }
            Stage::Done => Stage::Done,
        };
        self.stage = next_stage;
        self.queue_new(cands);
    }

    fn queue_new(&mut self, cands: Vec<(Axis, Settings)>) {
        for (axis, s) in cands {
            if !self.tried(&s) {
                self.queue.push_back((axis, s));
            }
        }
    }

    /// The leader with its expert split or GPU layers moved by each of `deltas` (positive puts
    /// more on the CPU), within the model's layers.
    fn layer_steps(&self, lead: &Settings, deltas: &[i64]) -> Vec<(Axis, Settings)> {
        let blocks = self.facts.blocks.max(1) as i64;
        let mut out = Vec::new();
        for d in deltas {
            if let Some(k) = lead.cpu_moe.filter(|_| self.facts.is_moe) {
                let n = k as i64 + d;
                if (0..=blocks).contains(&n) {
                    out.push((Axis::Offload, Settings { cpu_moe: Some(n as u32), ..lead.clone() }));
                }
            } else if let Some(g) = lead.gpu_layers {
                // For GPU layers a positive delta means fewer layers on the GPU.
                let n = g as i64 - d;
                if (0..=blocks + 1).contains(&n) {
                    out.push((Axis::Offload, Settings { gpu_layers: Some(n as u32), ..lead.clone() }));
                }
            }
        }
        out
    }

    /// The outcome once [`Planner::next`] returned `None`.
    pub fn finish(&self) -> Outcome {
        let base_runs: Vec<f64> = self.trials.iter().filter(|t| t.settings == self.baseline && t.score > 0.0).map(|t| t.score).collect();
        let Some((lead, _, _)) = &self.leader else {
            return Outcome { best: self.baseline.clone(), improved: false, speedup: None, baseline_score: None, best_score: None, note: self.stopped_early.clone() };
        };
        let lead_runs: Vec<f64> = self.trials.iter().filter(|t| &t.settings == lead && t.score > 0.0).map(|t| t.score).collect();
        let mean = |v: &[f64]| (!v.is_empty()).then(|| v.iter().sum::<f64>() / v.len() as f64);
        let (b, l) = (mean(&base_runs), mean(&lead_runs));
        // How much the same settings moved between their runs: the final bar rises with it.
        let spread = |v: &[f64]| if v.len() < 2 { 0.0 } else { crate::bench::metrics::summarize(v).cv };
        let confirm_ran = self.trials.iter().filter(|t| t.axis == Axis::Confirm && t.score > 0.0).count() == 2;
        let mut note = self.stopped_early.clone();
        let improved = match (b, l) {
            (Some(b), Some(l)) if lead != &self.baseline => {
                if !confirm_ran {
                    note = Some(format!(
                        "{}; the best change found ({}) was not confirmed, so the Optimizer's pick stays",
                        self.stopped_early.clone().unwrap_or_else(|| "the confirm runs did not finish".into()),
                        lead.describe()
                    ));
                    false
                } else if l > b * (1.0 + win_bar(spread(&base_runs), spread(&lead_runs))) {
                    true
                } else {
                    note = Some(format!(
                        "the best change ({}) did not hold up in the confirm runs: {:.0}% against a bar of {:.0}% from run-to-run spread, so the starting settings stay",
                        lead.describe(),
                        (l / b - 1.0) * 100.0,
                        win_bar(spread(&base_runs), spread(&lead_runs)) * 100.0
                    ));
                    false
                }
            }
            _ => false,
        };
        if !improved && lead == &self.baseline {
            let nothing = format!("nothing beat the starting settings by more than the noise bar ({:.0}% or more)", MIN_GAIN * 100.0);
            note = Some(match note {
                Some(n) => format!("{n}; {nothing}"),
                None => nothing,
            });
        }
        let best = if improved { lead.clone() } else { self.baseline.clone() };
        let best_score = if improved { l } else { b };
        Outcome { speedup: match (b, best_score) { (Some(b), Some(x)) if b > 0.0 => Some(x / b), _ => None }, best, improved, baseline_score: b, best_score, note }
    }
}

/// How a tune ended.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Outcome {
    pub best: Settings,
    /// The best differs from the baseline and held up in the confirm runs.
    pub improved: bool,
    /// Best score over the baseline's (both averaged over their runs).
    pub speedup: Option<f64>,
    pub baseline_score: Option<f64>,
    pub best_score: Option<f64>,
    #[serde(default)]
    pub note: Option<String>,
}

/// A finished tune, as saved in `~/Anvil/tuning/<id>.json`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TuneReport {
    pub id: String,
    pub created_at: String,
    pub anvil_version: String,
    pub goal: Goal,
    /// The model file name (never the full path).
    pub model: String,
    #[serde(default)]
    pub engine_version: Option<String>,
    #[serde(default)]
    pub hardware: Option<crate::hardware::HardwareSummary>,
    pub facts: TuneFacts,
    pub trials: Vec<Trial>,
    pub outcome: Outcome,
    /// The winning settings as a profile, ready to save (model path kept: it is the user's own
    /// file on this PC and never shared).
    pub profile: Profile,
    pub minutes: f64,
}

/// What a person asks for when they start a tune.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TuneRequest {
    pub goal: Goal,
    /// The GGUF file.
    pub model_path: String,
    /// Start from this profile instead of the Optimizer's pick.
    #[serde(default)]
    pub profile: Option<Profile>,
    #[serde(default)]
    pub draft_model: Option<String>,
    /// Context per slot; `None` = the goal's default.
    #[serde(default)]
    pub context: Option<u64>,
    #[serde(default)]
    pub agents: Option<u32>,
    #[serde(default)]
    pub max_trials: Option<u32>,
    /// Time budget for the search, in minutes (the confirm runs come on top).
    #[serde(default)]
    pub minutes: Option<u32>,
}

/// The starting profile and facts for a tune: the request's profile, or the Optimizer's
/// recommendation for the goal on this machine, always on a server of its own.
pub fn prepare(req: &TuneRequest, budget: crate::library::fit::MemoryBudget, help: Option<&crate::engines::flags::HelpFlags>, cpu_cores: usize) -> crate::Result<(Profile, TuneFacts)> {
    let path = std::path::Path::new(req.model_path.trim());
    let info = crate::library::gguf::read_gguf_header(path)?;
    let weights_bytes = crate::library::scan::model_bytes(path)?;
    let base = match &req.profile {
        Some(p) => {
            if p.engine != crate::engines::EngineKind::LlamaCpp {
                return Err(crate::Error::Invalid("the tuner runs llama.cpp profiles only".into()));
            }
            let mut p = p.clone();
            p.model = req.model_path.trim().to_string();
            p
        }
        None => {
            let rec = crate::optimize::recommend(&crate::optimize::OptimizeInput {
                goal: req.goal,
                engine: crate::engines::EngineKind::LlamaCpp,
                model: path.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default(),
                model_path: Some(req.model_path.trim().to_string()),
                agents: req.agents,
                context: req.context,
                budget,
                model_facts: Some(crate::optimize::ModelFacts { info: info.clone(), weights_bytes }),
                draft_model: req.draft_model.clone(),
                base_url: None,
            });
            let mut p = rec.profile;
            p.model = req.model_path.trim().to_string();
            p
        }
    };
    let draft = req.draft_model.clone().or_else(|| base.draft_model.clone());
    Ok((base, TuneFacts::read(&info, draft, help, cpu_cores)))
}

#[cfg(test)]
mod tests;
