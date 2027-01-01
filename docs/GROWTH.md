# A 90-day plan for Anvil

**Start with a decision a user already needs to make.** After a llama.cpp update, should I keep this build or go back? People can get a tokens-per-second number from many tools. Anvil can replay their own test, show where the wait changed, and flag a comparison they should distrust. The original project can earn repeat visits by maintaining the method, publishing corrections and fixing problems people can reproduce. [Product rationale](POSITIONING.md) · [Field guide in English and Spanish](REPEAT-FIELD-GUIDE.md)

## Where we start

On 29 December 2026 [Anvil](https://github.com/LucianoAdonis/anvil) had one star, no forks and [17 stable releases](https://github.com/LucianoAdonis/anvil/releases). The owner opened all [19 issues](https://github.com/LucianoAdonis/anvil/issues?q=is%3Aissue). The [87 pull requests](https://github.com/LucianoAdonis/anvil/pulls?q=is%3Apr) came from the owner (72) and Dependabot (15). [Release testing](releases/0.11.3-verification.md) shows that people can install and upgrade. Download counters include CI and repeated downloads. The number of actual users is unknown.

**Primary measure** Count people outside the project who publicly document a second decision on a later change. A second run to complete the first comparison is part of the first decision. Record the practical outcome, including “couldn't tell.” Keep the app usable privately and keep community sharing optional.

The following goals are experiments for one maintainer. [SignPath Foundation](https://signpath.org/terms) assesses reputation, control and other eligibility conditions at its discretion. It publishes no numeric adoption target.

## v0.13.0 outreach

On 31 December 2026 the [English announcement](https://anvil.neorgon.org/blog/anvil-0-13-0/) and [Spanish announcement](https://anvil.neorgon.org/es/blog/anvil-0-13-0/) paired the [app feed](https://anvil.neorgon.org/feed/v1.json) with a worksheet, [pilot](https://anvil.neorgon.org/blog/llama-cpp-update/) and [first contribution](../CONTRIBUTING.md#first-contribution-without-an-installation). At the pre-announcement check there were no public pilot issues or submitted benchmark issues. Private use is unknown.

At the January 28, 2027 pilot close, review [pilot threads](https://github.com/LucianoAdonis/anvil/issues?q=is%3Aissue+%22%5BPilot%5D%22+in%3Atitle), [benchmark submissions](https://github.com/LucianoAdonis/local-llm-benchmarks/issues?q=is%3Aissue+label%3Abenchmark-result) and [candidate contributions](https://github.com/LucianoAdonis/anvil/pulls?q=is%3Apr+is%3Amerged+-author%3ALucianoAdonis+-author%3Aapp%2Fdependabot). Check authorship and relevance to Anvil before adding a source to the [weekly record](#weekly-record). An invitation, a signup and a completed comparison are different stages. Count each outcome once. A public download, a Zenodo deposit or an automatic ORCID entry cannot establish independent use.

## Run the pilot

Start the clock when the guide is public. Budget three hours each week. Spend 45 minutes helping testers, 60 reviewing evidence or reproducing a problem, 45 reviewing one small contribution, and 30 updating the record or writing a correction. Pause recruitment when two reports are waiting for review.

| When | Owner's work | Cumulative target and decision |
| --- | --- | --- |
| Days 1–7 | Post one owner-labeled example with both scenarios, all warnings and the decision. Use a real planned update. Link the guide from the README and announce it in the [English and Spanish news feed](FEED.md). Invite five volunteers who already have a running model. | Two people reach the saved baseline. If neither gets there, capture the first blocked step and fix the guide before expanding. |
| Days 8–30 | Ask for a comparison around the next relevant llama.cpp release. Start with Windows NVIDIA and Apple Silicon users. Offer a no-install review of a sample report if a security policy blocks installation. | Five independent users document a real attempt, three publish complete comparisons and at least one describes a decision. Count a guide review separately. If fewer than half of baseline owners finish, look first at target selection and missing build information. |
| Days 31–60 | Ask one author for permission to link their write-up, invite another person to repeat the same build pair, and turn the most common friction into a small issue with a fixture. Ask the original reporter to verify the fix. | Eight users, five complete comparisons, two returning users and one outside contribution merged. If people finish but never return, ask what they change next and when. Try a context or offload change as a separate study. |
| Days 61–90 | Publish a short methods and corrections page. Credit original links with consent. Show where setups disagreed. Invite a community organizer to run the guide independently and keep editorial control. | Twelve users, eight complete comparisons across two hardware families, four returning users, two distinct outside contributors with merged work and one independently authored walkthrough. If the sample stays small, publish the limits and keep working with the most active group. |

A useful negative outcome is a person who found a regression or decided the measured change was too small to act on. A Mac and a PC can each supply a before-and-after comparison. Never combine their speeds into a hardware ranking.

## Find the first five people

1. **Existing users.** Publish one bilingual news item through the [feed process](FEED.md) and link the guide in the next release notes. Ask people to save a baseline *before* updating their engine. At the next update, post one follow-up with a corrected finding or a problem still needing reproduction.
2. **Local inference communities.** Find one current discussion about a real engine regression where first-token wait and generation rate diverge. Offer the measurement steps directly in the discussion, disclose maintainership and link the project only where permitted. Check current community rules before posting, especially on r/LocalLLaMA. Keep upstream issue trackers for reproducible upstream problems.
3. **Chile and Spanish-speaking groups.** Offer a short paired session to one university computing group, local AI meetup or open-source community through an organizer. Participants run their own computers and decide what, if anything, to publish. Give the organizer the Spanish guide and an example with warnings. Ask for a critique of the method.
4. **Independent authors.** Invite a writer who already publishes local inference measurements to compare Anvil with their existing timing method. Ask them to explain any disagreement, choose their own workload and publish on their own channel. Report any relationship. No preview approval, scripted conclusion, paid praise, star swaps, mass messages or duplicate posts.

### Draft invitations

**English**

> I maintain Anvil. If you're about to update llama.cpp, would you check whether the first token takes longer even if generation speed stays the same? Save a Quick result before the update, then repeat it with the same weights and settings. I'm interested in regressions, unchanged results and tests that were hard to interpret. You can keep everything local. If you publish, please include the two builds and any warnings. [Steps and report template](https://github.com/LucianoAdonis/anvil/blob/main/docs/REPEAT-FIELD-GUIDE.md)

**Español**

> Mantengo Anvil desde Chile. Si vas a actualizar llama.cpp, ¿te animas a medir cuánto demora en llegar el primer token antes y después del cambio? Guarda una prueba Quick y repítela con el mismo modelo y los mismos ajustes. Me sirven los resultados sin cambios, las regresiones y los pasos que te resulten confusos. Puedes guardar todo en tu equipo. Si decides publicar, incluye ambas versiones y las advertencias. [Guía en español](https://github.com/LucianoAdonis/anvil/blob/main/docs/REPEAT-FIELD-GUIDE.md#en-español)

Use these links after the guide lands on main. Include [current Windows signing status](../CODE_SIGNING_POLICY.md) wherever the invitation links directly to a download. Never suggest bypassing security controls.

### Pilot intake

[English launch](https://anvil.neorgon.org/blog/llama-cpp-update/) · [Convocatoria en español](https://anvil.neorgon.org/es/blog/llama-cpp-update/) · [Public signup form](https://github.com/LucianoAdonis/anvil/issues/new?template=benchmark-pilot.yml)

Recruit from 29 December 2026 through 28 January 2027 UTC. Confirm the first five volunteers who run llama.cpp on Windows or macOS and can compare two builds. Reply in the public thread in the volunteer’s language. Never ask for private contact details. Count a signup separately from a saved baseline or completed test. If someone cannot finish, retain their feedback and offer the place to the next eligible person.

At five confirmations or the deadline, close intake. Remove the form, replace both calls to volunteer with links to the reusable field guide, remove the temporary landing links and news item, update their feed test and regenerate both posts. The dated news item and landing links expire on 29 January UTC. The article remains useful for self-directed tests. Record results only when real reports arrive.

## Review a submission

- **Route once.** Accept the author's original public URL or a [benchmark issue](https://github.com/LucianoAdonis/local-llm-benchmarks/issues/new?template=benchmark-submission.yml). Use [Anvil issues](https://github.com/LucianoAdonis/anvil/issues/new?template=bug_report.yml) for application problems. Link related threads. Follow the companion repository's [protocol](https://github.com/LucianoAdonis/local-llm-benchmarks/blob/main/CONTRIBUTING.md) for data pull requests.
- **Check completeness.** Use the [field guide](REPEAT-FIELD-GUIDE.md). Check both builds, identical weights, machine, workload version, slots, requested and observed thinking, timing source, settings, actual token counts, sample sizes, spread and cache warnings. Ask once for missing public details. Leave unmatched settings, missing observations or unsupported comparisons inconclusive. Preserve noisy, failed and null attempts alongside the usable ones.
- **Distinguish evidence.** A complete report lets someone follow the method. A reproduction requires a second person to test the same change independently and document differences. A maintainer retest can verify a fix but cannot supply that second independent source. Mark disagreement explicitly. Do not compare incompatible metrics or silently replace a failed result.
- **Close the loop.** Respond in the next weekly review with one concrete question, next test or fix link. For a correction, record date, original link, changed assumption and revised conclusion. Let the author correct their own work. Ask before featuring their name or reusing an image. Link to the source and remove attribution on request.

## Make a first contribution small

| Starting point | Proposed task | Done when |
| --- | --- | --- |
| First-time user | Walk the [Spanish guide](REPEAT-FIELD-GUIDE.md#en-español) against the visible controls. Report the first mismatch or suggest a wording change. | Another person can locate the control in the named version. |
| Tester | Reproduce a report with a missing engine build or unverified slots. Describe what the review showed and what decision was blocked. | An [Anvil bug](https://github.com/LucianoAdonis/anvil/issues/new?template=bug_report.yml) includes version, steps, expected and actual behavior and safe setup details. |
| Frontend contributor | Turn a confirmed confusing warning into one fixture case in [RepeatTest](../src/pages/RepeatTest.test.tsx) or [RepeatSummary](../src/components/bench/RepeatSummary.test.tsx). | The test demonstrates the reported state and passes with the correction. Run the targeted Vitest file. |
| Rust contributor | Reduce a confirmed comparison bug to synthetic baseline and repeat records in [repeat.rs](../crates/anvil-core/src/bench/repeat.rs). | A regression test covers both the disputed pair and a valid control. Run `cargo test -p anvil-core bench::repeat`. |

Offer one issue at a time with the evidence, a narrow file list, expected outcome and test command. Check for existing coverage first. Review documentation, accessibility and translation work on equal terms with code. Tests use fixtures only. Offer a second small task after a merge, without making a contribution a condition of support.

## Weekly record

Keep a dated log of public links in the project. Start with the first voluntary report. A blank entry means unknown. Do not invent sample users or count private conversations. Store no contact list, telemetry, raw logs, screenshots, machine identifiers or private setup details.

| Week | Public evidence URL | Type and independence | Setup and single change | Review and decision | Return, correction or merged PR URL |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

Count a person once using only the public identity they choose. Count one comparison per person, setup and change, regardless of how many sites link to it. Count a return only when the author links a second decision on another change at least seven days later. At day 90 report returns divided by participants whose first comparison was at least 30 days ago, using only that eligible cohort in both counts. Show the raw numerator and denominator. Report merged contributions by distinct non-maintainer humans. Exclude bots, CI, mirrors, automatic listings and the maintainer from independent totals. Track these contributions separately from test reports.

## Make independent results easy to find

For every release verify the [citation and archive](releases/0.13.0-preflight.md#after-publication). Put the version DOI beside the matching release. Point readers to the [comparison guide](REPEAT-FIELD-GUIDE.md). An archive is a source readers can check. A citation, reproduction or correction by someone outside the project is a separate event worth recording.

For the first five volunteers, ask one question. Did the new engine build make you keep the update or roll back? Accept unchanged and inconclusive results. Offer a link to each author's own write-up, with permission. Turn the first confirmed discrepancy into a fixture and link the resulting change back to the original finding. Keep private submissions out of the public log.

## When to revisit signing

After the first outside reproduction and a verified fix, review the evidence even if the 90 days have not elapsed. Select a few public links showing actual use, an independent method or result, a correction and a contributor's work. Include contrary findings. Pair them with the [distribution review](licensing/README.md), [policy](../CODE_SIGNING_POLICY.md), [release checks](releases/0.13.0-verification.md) and build provenance. Keep the original application receipt private, verify its status and confirm approval roles through the [owner checklist](SIGNING.md#owner-checklist). Describe Windows downloads as unsigned until a signed release is verified.
