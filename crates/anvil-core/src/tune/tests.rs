use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use super::driver::{BoxFuture, TrialRun, TrialRunner, TuneJob};
use super::*;
use crate::engines::EngineKind;

fn measures(decode: f64, prompt: f64) -> Measures {
    Measures { decode_tps: decode, decode_cv: 0.01, prompt_tps: prompt, prompt_wait_s: 4096.0 / prompt, parallel_tps: Some(decode * 2.5), load_s: 10.0, ..Default::default() }
}

fn ok(decode: f64, prompt: f64) -> (TrialStatus, Option<Measures>) {
    (TrialStatus::Ok, Some(measures(decode, prompt)))
}

/// Run the planner to the end against a model of the machine; returns the trials.
fn drive(p: &mut Planner, sim: impl Fn(&Settings, usize) -> (TrialStatus, Option<Measures>)) -> Vec<Trial> {
    let mut seen = 0;
    while let Some(c) = p.next() {
        let (st, m) = sim(&c.settings, seen);
        seen += 1;
        p.record(st, m, None);
        assert!(seen < 60, "the planner does not end");
    }
    p.trials().to_vec()
}

fn base_dense() -> Profile {
    Profile { name: "t".into(), engine: EngineKind::LlamaCpp, model: "/m/Qwen3.8-27B-Q4_K_M.gguf".into(), context: Some(32_768), parallel: Some(1), ..Default::default() }
}

fn dense_facts() -> TuneFacts {
    TuneFacts { is_moe: false, blocks: 64, has_mtp: true, draft_model: None, spec_type_supported: true, cpu_cores: 16 }
}

#[test]
fn drafting_that_doubles_speed_is_found_and_its_length_tuned() {
    let mut p = Planner::new(Goal::Chat, &base_dense(), dense_facts(), 16);
    let trials = drive(&mut p, |s, _| match &s.spec {
        Spec::Off => ok(74.0, 3300.0),
        Spec::Mtp { n_max } => match n_max.unwrap_or(3) {
            2 => ok(125.0, 3200.0),
            3 => ok(139.0, 3150.0),
            4 => ok(150.0, 3100.0),
            5 => ok(151.0, 3100.0),
            _ => ok(120.0, 3000.0),
        },
        Spec::Draft { .. } => unreachable!("no draft model given"),
    });
    let axes: Vec<Axis> = trials.iter().map(|t| t.axis).collect();
    assert_eq!(axes[0], Axis::Baseline);
    assert_eq!(axes[1], Axis::Speculative);
    // 2 and 4 around the default 3, then 5 because 4 won; 5 gains under 3% and stops the walk.
    let lengths: Vec<Option<u32>> = trials.iter().filter(|t| t.axis == Axis::DraftLength).map(|t| t.settings.spec.n_max()).collect();
    assert_eq!(lengths, [Some(2), Some(4), Some(5)]);
    // A dense model that fits: no layer walk, no KV or thread trials; chat does not tune batches.
    assert!(!axes.iter().any(|a| matches!(a, Axis::Offload | Axis::KvCache | Axis::Threads | Axis::Batch)));
    assert_eq!(axes.iter().filter(|a| **a == Axis::Confirm).count(), 2);
    let o = p.finish();
    assert!(o.improved);
    assert_eq!(o.best.spec, Spec::Mtp { n_max: Some(4) });
    assert!(o.speedup.unwrap() > 1.6, "{:?}", o.speedup);
}

fn base_moe() -> Profile {
    Profile { cpu_moe: Some(CpuMoe::Layers(19)), model: "/m/Mistral-5-Nano-Q4_K_M-00001-of-00003.gguf".into(), ..base_dense() }
}

fn moe_facts() -> TuneFacts {
    TuneFacts { is_moe: true, blocks: 48, has_mtp: true, draft_model: None, spec_type_supported: true, cpu_cores: 16 }
}

/// Mistral-like: MTP hurts with experts in RAM; fewer layers on the CPU help until VRAM runs out
/// below 15; -ub 4096 reads prompts much faster.
fn moe_machine(s: &Settings) -> (TrialStatus, Option<Measures>) {
    let k = s.cpu_moe.unwrap();
    let freed = if s.kv.is_some() { 2 } else { 0 };
    if k + freed < 15 {
        return (TrialStatus::DoesNotFit, None);
    }
    let mut decode = 63.0 + (19.0 - k as f64) * 2.5;
    if matches!(s.spec, Spec::Mtp { .. }) {
        decode /= 2.5;
    }
    let prompt = match s.batch {
        Some((_, 4096)) => 3000.0,
        Some((_, 1024)) => 1200.0,
        _ => 580.0,
    };
    ok(decode, prompt)
}

#[test]
fn a_split_moe_model_walks_its_experts_and_keeps_drafting_off() {
    let mut p = Planner::new(Goal::CodingAgent, &base_moe(), moe_facts(), 30);
    let trials = drive(&mut p, |s, _| moe_machine(s));
    let mtp = trials.iter().find(|t| t.axis == Axis::Speculative).unwrap();
    assert!(!mtp.kept, "MTP is 2.5x slower here");
    let ks: Vec<u32> = trials.iter().filter(|t| t.axis == Axis::Offload).map(|t| t.settings.cpu_moe.unwrap()).collect();
    // 17 and 21, then on toward the GPU: 15 wins, 13 does not fit, then 14 and 16 around 15.
    assert_eq!(ks, [17, 21, 15, 13, 14, 16]);
    assert!(trials.iter().any(|t| t.status == TrialStatus::DoesNotFit && t.settings.cpu_moe == Some(13)));
    assert!(trials.iter().any(|t| t.axis == Axis::Batch && t.kept));
    assert!(trials.iter().any(|t| t.axis == Axis::KvCache), "memory-bound: q8_0 is tried");
    assert!(trials.iter().any(|t| t.axis == Axis::Threads), "experts in RAM: threads are tried");
    let o = p.finish();
    assert!(o.improved);
    assert_eq!(o.best.spec, Spec::Off);
    // q8_0 frees enough memory for two more layers of experts on the GPU.
    assert_eq!(o.best.kv.as_deref(), Some("q8_0"));
    assert_eq!(o.best.cpu_moe, Some(13));
    assert_eq!(o.best.batch, Some((4096, 4096)));
}

#[test]
fn a_gain_inside_the_noise_is_not_kept() {
    let mut p = Planner::new(Goal::Chat, &base_dense(), dense_facts(), 16);
    let trials = drive(&mut p, |s, _| if s.spec == Spec::Off { ok(100.0, 3000.0) } else { ok(102.0, 3000.0) });
    assert!(trials.iter().all(|t| t.axis == Axis::Baseline || !t.kept));
    assert!(trials.iter().all(|t| t.axis != Axis::Confirm), "nothing to confirm when the baseline leads");
    let o = p.finish();
    assert!(!o.improved);
    assert_eq!(&o.best, p.baseline());
    assert_eq!(o.speedup, Some(1.0));
}

#[test]
fn a_small_win_on_a_noisy_machine_is_not_trusted() {
    // The same settings ran 498 and 598 tok/s; a 4% gain over that is noise.
    let mut p = Planner::new(Goal::Chat, &base_dense(), dense_facts(), 16);
    let base_runs = std::cell::RefCell::new(vec![598.0, 498.0]);
    drive(&mut p, |s, _| match &s.spec {
        Spec::Off => ok(base_runs.borrow_mut().pop().unwrap_or(550.0), 3000.0),
        Spec::Mtp { n_max: None } => ok(570.0, 3000.0),
        _ => ok(400.0, 3000.0),
    });
    let o = p.finish();
    assert!(!o.improved);
    assert!(o.note.unwrap().contains("spread"));
}

#[test]
fn a_run_at_the_edge_of_vram_cannot_take_the_lead() {
    // Mistral on exia: --n-cpu-moe 19 decoded faster but peaked at 31.95 of 32.6 GB.
    let mut p = Planner::new(Goal::CodingAgent, &base_moe(), TuneFacts { has_mtp: false, ..moe_facts() }, 30);
    let trials = drive(&mut p, |s, _| {
        let k = s.cpu_moe.unwrap();
        let (decode, peak) = if k < 19 { (66.0, 32_720) } else { (60.0, 30_000) };
        (TrialStatus::Ok, Some(Measures { vram_peak_mb: Some(peak), vram_total_mb: Some(32_607), ..measures(decode, 1480.0) }))
    });
    let full = trials.iter().find(|t| t.settings.cpu_moe == Some(17)).unwrap();
    assert!(!full.kept);
    assert!(full.message.as_deref().unwrap().contains("nearly full"));
    let o = p.finish();
    assert!(!o.improved);
    assert!(o.note.unwrap().contains("noise bar"));
}

#[test]
fn more_replies_lower_the_bar_for_a_noisy_setting() {
    // MTP on Qwen3.8-27B: 11% spread per reply. Over 3 replies the bar is 12.7%, over 6 about 9%.
    let three = Measures { decode_cv: 0.11, decode_n: 3, ..Default::default() };
    let six = Measures { decode_cv: 0.11, decode_n: 6, ..Default::default() };
    assert!(win_bar(three.noise(), 0.0) > 0.12);
    assert!(win_bar(six.noise(), 0.0) < 0.10);
    let drafting = probe_suite(Goal::Chat, true);
    assert_eq!((drafting.scenarios[0].repeats, drafting.scenarios[0].max_tokens), (6, 512));
}

#[test]
fn noisy_runs_raise_the_bar() {
    assert_eq!(win_bar(0.0, 0.01), MIN_GAIN);
    assert!((win_bar(0.05, 0.02) - 0.10).abs() < 1e-9);
    assert_eq!(win_bar(0.5, 0.0), MAX_GAIN_BAR);
}

#[test]
fn a_baseline_that_does_not_run_ends_the_tune() {
    let mut p = Planner::new(Goal::Chat, &base_dense(), dense_facts(), 16);
    let trials = drive(&mut p, |_, _| (TrialStatus::DoesNotFit, None));
    assert_eq!(trials.len(), 1);
    let o = p.finish();
    assert!(!o.improved);
    assert!(o.note.unwrap().contains("did not run"));
}

#[test]
fn the_trial_cap_goes_straight_to_the_confirm_runs() {
    let mut p = Planner::new(Goal::CodingAgent, &base_moe(), moe_facts(), 4);
    let trials = drive(&mut p, |s, _| moe_machine(s));
    assert_eq!(trials.iter().filter(|t| t.axis != Axis::Confirm).count(), 4);
    assert_eq!(trials.iter().filter(|t| t.axis == Axis::Confirm).count(), 2);
    assert!(p.finish().note.unwrap().contains("after 4 trials"));
}

#[test]
fn a_win_that_does_not_hold_up_in_the_confirm_runs_is_dropped() {
    let mut p = Planner::new(Goal::Chat, &base_dense(), dense_facts(), 16);
    // MTP looks 20% faster once, then the confirm run of it comes in at the baseline's speed.
    let trials = drive(&mut p, |s, i| match (&s.spec, i) {
        (Spec::Off, _) => ok(100.0, 3000.0),
        (Spec::Mtp { .. }, i) if i < 4 => ok(if s.spec.n_max().is_none() { 120.0 } else { 90.0 }, 3000.0),
        _ => ok(80.0, 3000.0),
    });
    assert_eq!(trials.iter().filter(|t| t.axis == Axis::Confirm).count(), 2);
    let o = p.finish();
    assert!(!o.improved);
    assert_eq!(o.best.spec, Spec::Off);
    assert!(o.note.unwrap().contains("did not hold up"));
}

#[test]
fn agent_goals_skip_drafting_and_score_total_throughput() {
    let mut p = Planner::new(Goal::Subagents, &Profile { parallel: Some(4), ..base_dense() }, dense_facts(), 16);
    let trials = drive(&mut p, |_, _| ok(50.0, 3000.0));
    assert!(trials.iter().all(|t| t.axis != Axis::Speculative));
    assert!(probe_suite(Goal::Subagents, false).scenarios.iter().any(|s| s.concurrency == 4));
    assert!(!probe_suite(Goal::Chat, false).scenarios.iter().any(|s| s.concurrency > 1));
    assert!(probe_suite(Goal::LongDocuments, false).scenarios.iter().any(|s| s.prompt_tokens == 16_384));
}

#[test]
fn the_score_follows_the_goal() {
    let fast_decode = measures(150.0, 1000.0);
    let fast_prompt = measures(100.0, 4000.0);
    assert!(score(Goal::Chat, &fast_decode) > score(Goal::Chat, &fast_prompt));
    assert!(score(Goal::LongDocuments, &fast_prompt) > score(Goal::LongDocuments, &fast_decode));
    assert_eq!(score(Goal::Chat, &Measures::default()), 0.0);
}

#[test]
fn settings_round_trip_through_a_profile_and_mtp_reaches_the_command_line() {
    let s = Settings { spec: Spec::Mtp { n_max: Some(4) }, cpu_moe: Some(17), gpu_layers: None, batch: Some((4096, 4096)), kv: Some("q8_0".into()), threads: Some(12) };
    let p = s.apply(&base_moe(), None);
    assert_eq!(Settings::from_profile(&p), s);
    assert!(p.own_server);
    assert_eq!(p.flash_attention, Some(true), "a quantized V cache needs flash attention");
    let args = p.llama_server_args("/m/x.gguf").join(" ");
    assert!(args.contains("--spec-type draft-mtp"), "{args}");
    assert!(args.contains("--spec-draft-n-max 4"), "{args}");
    assert!(args.contains("--n-cpu-moe 17"), "{args}");
    assert!(args.contains("--batch-size 4096 --ubatch-size 4096"), "{args}");
    // Back to off clears every drafting flag.
    let off = Settings { spec: Spec::Off, ..s }.apply(&p, None);
    let args = off.llama_server_args("/m/x.gguf").join(" ");
    assert!(!args.contains("spec") && !args.contains("draft"), "{args}");
}

#[test]
fn measures_come_from_the_probe_result() {
    use crate::bench::metrics::{RequestMetrics, summarize};
    use crate::bench::{BenchResult, ScenarioResult};
    let sc = |id: &str, conc: u32, decode: &[f64], prefill: &[f64]| ScenarioResult {
        id: id.into(),
        concurrency: conc,
        decode_tps: summarize(decode),
        prefill_tps: summarize(prefill),
        ttft_s: summarize(&[1.5]),
        round_tps: summarize(&[200.0]),
        requests: vec![RequestMetrics { draft_tokens: Some(40), draft_accepted: Some(30), ..Default::default() }],
        ..Default::default()
    };
    let r = BenchResult { scenarios: vec![sc("chat", 1, &[100.0, 110.0, 105.0], &[]), sc("prefill-4k", 1, &[], &[3000.0, 3200.0]), sc("parallel-4", 4, &[], &[])], ..Default::default() };
    let m = Measures::from_result(&r);
    assert_eq!(m.decode_tps, 105.0);
    assert_eq!(m.prompt_tps, 3100.0);
    assert_eq!(m.prompt_wait_s, 1.5);
    assert_eq!(m.parallel_tps, Some(200.0));
    assert_eq!(m.draft_acceptance, Some(0.75));
}

struct Fake {
    stop_after: Option<(usize, Arc<AtomicBool>)>,
    calls: std::sync::Mutex<usize>,
}

impl TrialRunner for Fake {
    fn run<'a>(&'a self, profile: &'a Profile, _cancel: Arc<AtomicBool>) -> BoxFuture<'a, TrialRun> {
        let s = Settings::from_profile(profile);
        let mut n = self.calls.lock().unwrap();
        *n += 1;
        if let Some((at, flag)) = &self.stop_after {
            if *n >= *at {
                flag.store(true, std::sync::atomic::Ordering::Relaxed);
            }
        }
        let (status, measures) = moe_machine(&s);
        Box::pin(async move { TrialRun { status, measures, message: None } })
    }
}

fn job(max_trials: u32) -> TuneJob {
    TuneJob { goal: Goal::CodingAgent, base: base_moe(), facts: moe_facts(), max_trials, budget: std::time::Duration::from_secs(3600), engine_version: Some("b13525".into()), hardware: None }
}

#[tokio::test]
async fn the_driver_runs_a_tune_and_reports_a_profile() {
    let fake = Fake { stop_after: None, calls: Default::default() };
    let events = Arc::new(std::sync::Mutex::new(0usize));
    let e2 = events.clone();
    let r = driver::run(job(30), &fake, Arc::new(AtomicBool::new(false)), Arc::new(move |_| *e2.lock().unwrap() += 1)).await;
    assert!(r.outcome.improved);
    assert_eq!(r.profile.cpu_moe, Some(CpuMoe::Layers(13)));
    assert!(!r.profile.own_server, "the saved profile keeps the base's router choice");
    assert_eq!(r.model, "Mistral-5-Nano-Q4_K_M.gguf", "file name only, without the shard");
    assert_eq!(*events.lock().unwrap(), r.trials.len() * 2);
}

#[tokio::test]
async fn stop_ends_the_tune_without_confirm_runs() {
    let flag = Arc::new(AtomicBool::new(false));
    let fake = Fake { stop_after: Some((3, flag.clone())), calls: Default::default() };
    let r = driver::run(job(30), &fake, flag, Arc::new(|_| {})).await;
    assert_eq!(r.trials.len(), 3);
    assert_eq!(r.trials.last().unwrap().status, TrialStatus::Cancelled);
    assert!(r.trials.iter().all(|t| t.axis != Axis::Confirm));
    assert!(!r.outcome.improved);
    assert_eq!(r.profile.cpu_moe, Some(CpuMoe::Layers(19)), "an unconfirmed tune keeps the starting settings");
}
