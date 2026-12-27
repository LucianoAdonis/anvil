//! CLI presentation and execution for the desktop repeat and comparison contract.
use super::{Cmd, invalid, print_json};
use anvil_core::{
    Result,
    bench::{
        BenchResult,
        decision::{self, Decision},
        modes, repeat, report, snapshot,
    },
    engines::detect,
    hardware,
    store::Store,
};
use serde_json::{Value, json};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

fn result_id(c: &Cmd) -> Result<&str> {
    match c.positional.as_slice() {
        [id] if !id.is_empty() => Ok(id),
        _ => Err(invalid(format!("{} needs exactly one result id", c.name))),
    }
}

pub fn report(store: &Store, c: &Cmd) -> Result<()> {
    let id = result_id(c)?;
    let vs = c.get("vs");
    let flags = [vs.is_some(), c.has("baseline"), c.has("series")];
    if flags.into_iter().filter(|v| *v).count() > 1 {
        return Err(invalid("Use just one of --vs, --baseline or --series."));
    }
    if c.has("gate") && !c.has("baseline") {
        return Err(invalid("--gate requires --baseline on a saved repeat."));
    }
    let all = store.results()?;
    let find = |id: &str| all.iter().find(|r| r.id == id).ok_or_else(|| invalid(format!("no result {id}")));
    let r = find(id)?;
    if c.has("series") {
        let children = decision::series(r, &all);
        if c.has("json") {
            return print_json(&children.iter().map(|child| decision::observation(r, child)).collect::<Vec<_>>());
        }
        if children.is_empty() {
            println!("No direct repeats of {id} yet.");
        }
        for child in children {
            println!("{}", report::compare_markdown(r, child));
        }
        return Ok(());
    }
    if c.has("baseline") {
        let base = decision::original(r, &all)?;
        let observation = decision::observation(base, r);
        if c.has("json") {
            print_json(&observation)?
        } else {
            println!("{}", report::compare_markdown(base, r));
        }
        if c.has("gate") {
            match observation.decision {
                Decision::Regression => return Err(invalid("A measured regression needs investigation.")),
                Decision::Inconclusive => {
                    return Err(invalid("The comparison is inconclusive. Check settings, warnings and sample sizes."));
                }
                Decision::NoRegressionDetected => {}
            }
        }
        return Ok(());
    }
    if let Some(other) = vs {
        let b = find(&other)?;
        if c.has("json") {
            return print_json(&report::compare(r, b));
        }
        println!("{}", report::compare_markdown(r, b));
    } else if c.has("json") {
        return Err(invalid("Use --json with --vs, --baseline or --series. For individual metadata use results --json."));
    } else {
        println!("{}", report::to_markdown(r));
    }
    Ok(())
}

fn port(c: &Cmd) -> Result<Option<u16>> {
    if c.get("expect-slots").is_some_and(|s| !matches!(s.parse::<u32>(), Ok(1..))) {
        return Err(invalid("--expect-slots must be a positive integer."));
    }
    if let Some(value) = c.get("port") {
        return value
            .parse::<u16>()
            .ok()
            .filter(|n| *n > 0)
            .map(Some)
            .ok_or_else(|| invalid("--port must be a number from 1 to 65535."));
    }
    if c.has("yes") || c.get("expect-build").is_some() || c.get("expect-slots").is_some() {
        return Err(invalid("Select the local server explicitly with --port before checking or running a repeat."));
    }
    Ok(None)
}

async fn inspect(b: &BenchResult, port: u16) -> Result<repeat::Target> {
    let engines = detect::detect_local(&[port], None).await;
    let mut matches = repeat::targets(b, &engines);
    let mut target = match matches.len() {
        0 => return Err(invalid("No matching loaded local chat model. Check the model, engine and port.")),
        1 => matches.pop().unwrap(),
        _ => return Err(invalid("Several models share this ID. Choose the instance in the desktop app.")),
    };
    let client = detect::loopback_client(Duration::from_secs(3));
    if let Some(s) = snapshot::read(&client, &target.base_url, target.engine, &target.model, None).await {
        target.observe(s);
    }
    Ok(target)
}

fn guard(c: &Cmd, t: &repeat::Target) -> Result<()> {
    if c.get("expect-build").is_some_and(|build| t.version.as_ref() != Some(&build)) {
        return Err(invalid("The server did not confirm the expected build."));
    }
    if let Some(value) = c.get("expect-slots") {
        let slots =
            value.parse::<u32>().ok().filter(|n| *n > 0).ok_or_else(|| invalid("--expect-slots must be a positive integer."))?;
        if t.slots != Some(slots) {
            return Err(invalid("The server did not confirm the expected number of parallel slots."));
        }
    }
    Ok(())
}

/// Explicit projection keeps a private live model path and base URL out of build logs.
fn preview(b: &BenchResult, recipe: &repeat::Recipe, target: Option<&repeat::Target>) -> Value {
    let e = b.engine_state.as_ref();
    json!({
        "baseline": b.id, "engine": b.engine, "model": b.model, "recipe": recipe,
        "thinking_requested": b.thinking, "thinking_observed": b.thinking_observed.as_ref().map(|o| &o.state),
        "baseline_setup": {"build": b.engine_version, "slots": e.and_then(|s|s.reported_parallel()), "context": e.and_then(|s|s.reported_context())},
        "loaded": target.map(|t|json!({"build": t.version, "slots": t.slots, "context":t.context,
            "quant": t.quant, "kv_type":t.kv_type, "flash_attention": t.flash_attention})),
    })
}

pub async fn repeat(store: &Store, c: &Cmd) -> Result<()> {
    let id = result_id(c)?;
    let port = port(c)?;
    let saved = store.result(id)?;
    if anvil_core::bench::runner::public_model_id(&saved.model) != saved.model {
        return Err(invalid("The saved result does not have a public model ID. Create a new local baseline."));
    }
    let recipe = repeat::recipe(&saved)?;
    let target = if let Some(port) = port {
        let t = inspect(&saved, port).await?;
        guard(c, &t)?;
        repeat::request(&saved, &t, std::slice::from_ref(&t))?;
        Some(t)
    } else {
        None
    };
    let plan = preview(&saved, &recipe, target.as_ref());
    if !c.has("yes") {
        if c.has("json") {
            return print_json(&plan);
        }
        println!(
            "{} · {} · {} · thinking requested {} · observed {}",
            recipe.workload,
            saved.engine.display_name(),
            saved.model,
            saved.thinking,
            saved.thinking_observed.as_ref().map_or("unknown", |o| o.state.as_str())
        );
        for (name, setup) in [("Baseline", &plan["baseline_setup"]), ("Loaded", &plan["loaded"])] {
            if setup.is_null() {
                continue;
            }
            let show = |k: &str| match &setup[k] {
                Value::Null => "unknown".to_string(),
                Value::String(s) => s.clone(),
                val => val.to_string(),
            };
            println!("{name} · build {} · slots {} · context {}", show("build"), show("slots"), show("context"));
        }
        if target.is_some() {
            println!("Preview only. Verify the weights and add --yes to run.");
        } else {
            println!("Offline plan. Add --port to review a running local model.");
        }
        return Ok(());
    }
    let (Some(port), Some(selected)) = (port, target) else {
        return Err(invalid("Missing local target."));
    };
    let hw = tokio::task::spawn_blocking(hardware::detect).await.ok().map(|h| h.summary());
    let current = inspect(&saved, port).await?;
    let req = repeat::request(&saved, &selected, &[current])?;
    let cancel = Arc::new(AtomicBool::new(false));
    let stop = cancel.clone();
    let listener = tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            stop.store(true, Ordering::Relaxed);
        }
    });
    let result = modes::run_typed(req, hw, cancel.clone(), Arc::new(|_| {})).await;
    listener.abort();
    let mut results = result?;
    repeat::link(&saved, &mut results);
    for r in &results {
        store.save_result(r)?;
    }
    if cancel.load(Ordering::Relaxed) {
        return Err(invalid("Cancelled. Any partial results were saved for review."));
    }
    let child =
        results.iter().find(|r| r.repeat_of.as_deref() == Some(id)).ok_or_else(|| invalid("No matching repeat was saved."))?;
    if c.has("json") {
        return print_json(
            &json!({"saved":results.iter().map(|r|&r.id).collect::<Vec<_>>(), "review":decision::observation(&saved,child)}),
        );
    }
    for r in &results {
        println!("Saved {}", r.id);
    }
    println!("{}", report::compare_markdown(&saved, child));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use anvil_core::engines::EngineKind;
    fn cmd(s: &str) -> Cmd {
        crate::args::parse(&s.split_whitespace().map(str::to_string).collect::<Vec<_>>()).unwrap()
    }
    #[test]
    fn a_port_is_explicit_and_local() {
        assert_eq!(port(&cmd("repeat id")).unwrap(), None);
        assert_eq!(port(&cmd("repeat id --port 1234 --yes")).unwrap(), Some(1234));
        for args in [
            "repeat id --yes",
            "repeat id --expect-build b1234",
            "repeat id --port 0",
            "repeat id --port 65536",
            "repeat id --port 1234 --expect-slots 0",
            "repeat id --port remote:80",
        ] {
            assert!(port(&cmd(args)).is_err(), "{args}");
        }
    }
    #[test]
    fn expectations_fail_closed_and_plan_omits_private_target_fields() {
        let mut target = repeat::Target {
            base_url: "http://127.0.0.1:8000".into(),
            model: "/private/file.gguf".into(),
            endpoint: "loopback:8000".into(),
            engine: EngineKind::LlamaCpp,
            version: None,
            slots: None,
            context: Some(8192),
            quant: None,
            kv_type: None,
            flash_attention: None,
        };
        let c = cmd("repeat id --port 8000 --expect-build b2 --expect-slots 2");
        assert!(guard(&c, &target).is_err());
        target.version = Some("b2".into());
        assert!(guard(&c, &target).is_err());
        target.slots = Some(1);
        assert!(guard(&c, &target).is_err());
        target.slots = Some(2);
        guard(&c, &target).unwrap();
        let recipe =
            repeat::Recipe { workload: "Quick".into(), context_needed: Some(4646), levels: None, agent_turns: None, passes: None };
        let data = preview(&BenchResult::default(), &recipe, Some(&target));
        assert_eq!(data["loaded"]["slots"], 2);
        assert!(!data.to_string().contains("/private") && !data.to_string().contains("127.0.0.1"));
    }
}
