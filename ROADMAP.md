# Anvil roadmap

Updated January 2027. [v0.14.0](https://github.com/LucianoAdonis/anvil/releases/tag/v0.14.0) is the latest published release at this writing. The v0.15.0 work below is a candidate.

## The decision we want to help with

After a local model or engine update, should I keep it, roll back or collect more evidence? Anvil should make that question easy to test on the same machine. A result that rules out an apparent regression is useful too.

## v0.15.0 candidate

[Guided benchmark verification](docs/GUIDED-VERIFICATION.md) is the main change. In a [community replication](https://github.com/ggml-org/llama.cpp/discussions/36451#discussioncomment-20999348), repeating a test in both orders with a pause changed how we interpreted an apparent slowdown. Those measurements came from the maintainer's Mac. Independent attempts are welcome.

| Goal | How we check it |
|---|---|
| Verify a llama.cpp build change | Reuse a local Quick test as a recipe. Collect four new results in A, B, B, A order, with an explicit start and a configurable minimum pause. |
| Explain a result | Compare the median 4K wait in both orders. Show uncertainty, differences in measured settings, power and optional background activity. Keep the individual results in history. |
| Share safely | Preview the Markdown before copying or saving. Keep the public Community submission, local export and shareable card workflows separate. Exercise older result formats and both card domains. |
| Prepare a release | Run the [cross-platform checks](.github/workflows/ci.yml), review the security and license findings, then verify fresh installs and upgrades from v0.14.0 before announcing the release. |

## After the pilot

The [five-person Windows and macOS pilot](https://anvil.neorgon.org/blog/llama-cpp-update/) accepts applications through January 28, 2027 UTC while places remain. Measurements can stay private. We track applications, completed comparisons, decisions and later independent use separately in the [growth plan](docs/GROWTH.md).

1. Find where people first struggle to save a baseline, switch builds or interpret a result. Fix the most common obstacle and ask a reporter to check the fix.
2. Evaluate whether users also need a second verdict for generation speed or a longer prompt. Keep each measurement separate. Review hardware and language accessibility with testers before expanding the workflow.
3. Keep a small contributor task available. Start with the [Spanish guide example](https://github.com/LucianoAdonis/anvil/issues/160) or [report a blocked step](CONTRIBUTING.md).

## Maintenance and open decisions

- **Security.** Review Dependabot alerts, CodeQL findings and [dependency audits](.github/workflows/audit.yml). Check release privileges and [third-party notices](docs/licensing/README.md) when dependencies or packaging change.
- **Windows signing.** The Windows app, installers and CLI remain unsigned. Gather independent usage and contribution evidence, then revisit the [signing checklist](docs/SIGNING.md#owner-checklist). Approval and timing remain open.
- **Platforms.** Windows and macOS are release targets. Linux packaging needs a maintainer and installation and upgrade testing on actual distributions. CI currently validates Linux builds.
- **Further work.** Consider user-defined tasks with reviewed answers, broader keyboard and screen-reader testing, and translations of remaining runtime messages after the pilot. These have no release date.

## Already available

- [Local engine management](docs/LLAMACPP-ROUTER.md), [model discovery](docs/MODEL-HUB.md), [profiles](docs/OPTIMIZE.md) and [hardware checks](docs/HARDWARE.md).
- [Repeat this test](docs/BENCHMARKS.md#repeat-this-test), [offline CLI comparisons](docs/REPEAT-CLI.md), [community results](docs/COMMUNITY.md) and [the English and Spanish interface](docs/LANGUAGES.md).
- [Chat](docs/CHAT.md), [the opt-in MCP server](docs/MCP-SERVER.md), [news and engine listings](docs/FEED.md), and [verified v0.14.0 installers, upgrades and archive](docs/releases/0.14.0-verification.md).

See the [release history](https://github.com/LucianoAdonis/anvil/releases) for older milestones.
