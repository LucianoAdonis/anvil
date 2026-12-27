use super::*;
use crate::library::{builds, hub};

fn data() -> (BuildsData, Tier, Plan) {
    let mut data = builds::bundled();
    let mut current = data
        .tiers
        .iter()
        .find(|t| t.id == "gpu-32gb")
        .unwrap()
        .clone();
    let plan = builds::plan_for_tier(
        &hub::bundled(),
        &data,
        &current,
        builds::tier_budget(&current),
    );
    let p = plan.full_gpu.as_ref().unwrap();
    let mut row = current.reports[0].clone();
    row.hub_id = Some(p.model_id.clone());
    row.quant = Some(p.quant.clone());
    row.moe = Some(p.active_params_b.is_some());
    row.active_b = p.active_params_b.or(p.params_b);
    row.placement = Placement::Gpu;
    row.in_ranges = true;
    row.verified = true;
    row.source_url = "https://example.invalid/one".into();
    row.decode_tps = 42.;
    row.prefill_tps = Some(456.);
    row.context = Some(8192);
    current.reports = vec![row.clone()];
    let mut other = current.clone();
    other.id = "other".into();
    data.tiers = vec![current.clone(), other];
    (data, current, plan)
}

#[test]
fn every_bundled_pick_traces_to_exactly_its_displayed_range_and_sources() {
    let data = builds::bundled();
    let hub = hub::bundled();
    for t in &data.tiers {
        let plan = builds::plan_for_tier(&hub, &data, t, builds::tier_budget(t));
        let book = prepare(&data, t, &plan);
        for (pick, support) in [(plan.full_gpu, book.full_gpu), (plan.offload, book.offload)] {
            let Some(pick) = pick else {
                assert!(support.is_none());
                continue;
            };
            let detail = support.unwrap();
            assert_eq!(detail.model_id, pick.model_id);
            assert_eq!(detail.quant, pick.quant);
            assert_eq!(pick.file_bytes.iter().sum::<u64>(), pick.bytes);
            assert_eq!(pick.file_bytes.len(), pick.files.len());
            assert_eq!(detail.basis, pick.expected.as_ref().map(|s| s.basis));
            let used: Vec<_> = book
                .rows
                .iter()
                .zip(&detail.assessments)
                .filter_map(|(r, a)| a.used.then_some(r))
                .collect();
            let Some(expected) = pick.expected else {
                assert!(used.is_empty() && detail.withheld.is_empty());
                continue;
            };
            assert_eq!(expected.reports.len(), used.len());
            for (reference, entry) in expected.reports.iter().zip(&used) {
                assert_eq!(reference.source_url, entry.report.source_url);
                assert_eq!(reference.tier_id, entry.tier);
                assert_eq!(reference.decode_tps, entry.report.decode_tps);
            }
            assert_eq!(
                range(used.iter().map(|r| r.report.decode_tps)),
                Some((expected.decode_low, expected.decode_high))
            );
            assert_eq!(
                range(used.iter().filter_map(|r| r.report.prefill_tps)),
                expected.prefill_low.zip(expected.prefill_high)
            );
        }
    }
}

#[test]
fn one_url_can_cover_several_rows_and_removing_it_never_pulls_in_other_tiers() {
    let (data, mut tier, plan) = data();
    let mut same = tier.reports[0].clone();
    same.decode_tps = 18.;
    tier.reports.push(same.clone());
    let one = prepare(&data, &tier, &plan).full_gpu.unwrap();
    assert_eq!(one.withheld.len(), 1);
    assert_eq!(one.withheld[0].removed, 2);
    assert_eq!(one.withheld[0].remaining, 0);
    assert_eq!(one.withheld[0].decode, None);
    same.source_url = "https://example.invalid/two".into();
    same.decode_tps = 37.;
    same.prefill_tps = None;
    tier.reports.push(same);
    let two = prepare(&data, &tier, &plan).full_gpu.unwrap();
    assert_eq!(two.withheld.len(), 2);
    assert_eq!(two.withheld[0].decode, Some((37., 37.)));
    assert_eq!(two.withheld[0].prefill, None);
    assert_eq!(two.withheld[1].decode, Some((18., 42.)));
    assert_eq!(two.withheld[1].prefill, Some((456., 456.)));
}

#[test]
fn unexplained_speed_reports_and_proxy_choices_are_separate() {
    let (mut data, mut tier, plan) = data();
    let mut proxy = tier.reports[0].clone();
    proxy.hub_id = None;
    let mut snippet = proxy.clone();
    snippet.verified = false;
    let mut atypical = proxy.clone();
    atypical.in_ranges = false;
    let mut wrong = proxy.clone();
    wrong.placement = Placement::Cpu;
    let mut wrong_size = proxy.clone();
    wrong_size.active_b = Some(5_000.);
    let mut wrong_arch = proxy.clone();
    wrong_arch.moe = wrong_arch.moe.map(|v| !v);
    tier.reports = vec![proxy, snippet, atypical, wrong, wrong_size, wrong_arch];
    let a = prepare(&data, &tier, &plan).full_gpu.unwrap();
    assert_eq!(a.basis, Some(Basis::SameModelOtherTier));
    assert!(!a.assessments[0].used);
    assert_eq!(
        a.assessments.iter().map(|x| x.reason).collect::<Vec<_>>(),
        [
            Reason::Proxy,
            Reason::Snippet,
            Reason::Atypical,
            Reason::Placement,
            Reason::ActiveSize,
            Reason::Architecture,
            Reason::OtherTier
        ]
    );
    data.tiers.pop();
    let b = prepare(&data, &tier, &plan).full_gpu.unwrap();
    assert_eq!(b.basis, Some(Basis::TierSimilarPlacement));
    assert!(b.assessments[0].used);
    tier.reports.remove(0);
    let none = prepare(&data, &tier, &plan).full_gpu.unwrap();
    assert_eq!(none.basis, None);
    assert!(none.assessments.iter().all(|a| !a.used));
}

#[test]
fn unknown_quant_or_zero_context_cannot_establish_support_and_raw_flags_are_absent() {
    let (data, mut tier, plan) = data();
    let first = &mut tier.reports[0];
    first.quant = Some(" ".into());
    first.flags = "private".into();
    first.context = Some(0);
    first.prefill_tps = Some(0.);
    let book = prepare(&data, &tier, &plan);
    let info = &book.full_gpu.as_ref().unwrap().assessments[0];
    assert!(info.used);
    assert_eq!(info.quant_match, None);
    assert!(book.rows[0].matching.is_empty());
    assert_eq!(book.rows[0].report.context, None);
    assert_eq!(book.rows[0].report.prefill_tps, None);
    assert!(book.rows[0].report.flags.is_empty());
}

#[test]
fn related_tier_rows_require_the_same_labels_and_eligible_data() {
    let (data, tier, plan) = data();
    let r = tier.reports[0].clone();
    let book = prepare(&data, &tier, &plan);
    assert_eq!(book.rows[0].matching, [1]);
    assert_eq!(book.rows[1].matching, [0]);
    for i in 0..7 {
        let mut changed = r.clone();
        match i {
            0 => changed.quant = Some("other".into()),
            1 => changed.test.push('x'),
            2 => changed.engine.push('x'),
            3 => changed.hub_id = None,
            4 => changed.placement = Placement::Unified,
            5 => changed.verified = false,
            _ => changed.in_ranges = false,
        }
        assert!(!aligns(&r, &changed));
    }
    let mut unknown_context = r.clone();
    unknown_context.context = None;
    assert!(aligns(&r, &unknown_context));
}
