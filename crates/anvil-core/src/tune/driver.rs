//! The tune loop: ask the [`Planner`] for a candidate, run it on a [`TrialRunner`], record what
//! it measured, until the planner is done, the time budget is spent or the person stops it.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;

use super::{Candidate, Measures, Planner, Trial, TrialStatus, TuneFacts, TuneReport};
use crate::optimize::Goal;
use crate::profiles::Profile;

/// What running one candidate gave.
#[derive(Clone, Debug, PartialEq)]
pub struct TrialRun {
    pub status: TrialStatus,
    pub measures: Option<Measures>,
    pub message: Option<String>,
}

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Runs one candidate profile end to end: start the engine, probe, stop. [`super::host`] does
/// it with a real llama-server; tests use a fake.
pub trait TrialRunner: Send + Sync {
    fn run<'a>(&'a self, profile: &'a Profile, cancel: Arc<AtomicBool>) -> BoxFuture<'a, TrialRun>;
}

/// Progress as the tune goes, for the CLI's lines and the app's live table.
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum TuneProgress {
    Starting { candidate: Candidate },
    Finished { trial: Trial, leader: Option<String> },
}

/// Inputs for one tune.
#[derive(Clone, Debug)]
pub struct TuneJob {
    pub goal: Goal,
    /// The starting settings (usually the Optimizer's recommendation), with the model path.
    pub base: Profile,
    pub facts: TuneFacts,
    pub max_trials: u32,
    /// Stop searching after this long and go to the confirm runs.
    pub budget: Duration,
    pub engine_version: Option<String>,
    pub hardware: Option<crate::hardware::HardwareSummary>,
}

pub async fn run(job: TuneJob, runner: &dyn TrialRunner, cancel: Arc<AtomicBool>, on_progress: Arc<dyn Fn(TuneProgress) + Send + Sync>) -> TuneReport {
    let started = Instant::now();
    let mut planner = Planner::new(job.goal, &job.base, job.facts.clone(), job.max_trials);
    let draft = job.facts.draft_model.as_deref();
    while let Some(c) = planner.next() {
        if cancel.load(Ordering::Relaxed) {
            planner.record(TrialStatus::Cancelled, None, None);
            planner.cancel();
            break;
        }
        on_progress(TuneProgress::Starting { candidate: c.clone() });
        let profile = c.settings.apply(&job.base, draft);
        let r = runner.run(&profile, cancel.clone()).await;
        let cancelled = r.status == TrialStatus::Cancelled || cancel.load(Ordering::Relaxed);
        planner.record(if cancelled { TrialStatus::Cancelled } else { r.status }, r.measures, r.message);
        let trial = planner.trials().last().cloned().expect("just recorded");
        on_progress(TuneProgress::Finished { trial, leader: planner.leader().map(|(s, _)| s.describe()) });
        if cancelled {
            planner.cancel();
            break;
        }
        if started.elapsed() >= job.budget {
            planner.stop_search(format!("the {}-minute budget ran out", (job.budget.as_secs_f64() / 60.0).round()));
        }
    }
    let outcome = planner.finish();
    let mut profile = outcome.best.apply(&job.base, draft);
    profile.own_server = job.base.own_server;
    TuneReport {
        id: crate::bench::runner::new_result_id(&job.base.model, "tune"),
        created_at: chrono::Utc::now().to_rfc3339(),
        anvil_version: env!("CARGO_PKG_VERSION").into(),
        goal: job.goal,
        model: crate::bench::runner::public_model_id(&job.base.model),
        engine_version: job.engine_version,
        hardware: job.hardware,
        facts: job.facts,
        trials: planner.trials().to_vec(),
        outcome,
        profile,
        minutes: started.elapsed().as_secs_f64() / 60.0,
    }
}
