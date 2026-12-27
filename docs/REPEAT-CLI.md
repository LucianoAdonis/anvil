# Repeating a local test from the terminal

These commands use Anvil’s store. The app can open comparisons saved by the CLI. Set `ANVIL_HOME` to use a separate store.

## Preview and run

Find a local baseline with `anvil results --json`. Replace `BASE` and `CHILD` below with saved IDs. Choose a port on which the same model is already running.

```sh
anvil repeat BASE
anvil repeat BASE --port 8080
anvil repeat BASE --port 8080 --expect-slots 2 --yes --json
```

The first command inspects the saved workload offline. The second checks one local port and reports the current setup without running inference. Only a command with both a port and `--yes` can start a repeat. The CLI rechecks the loaded model and settings before running. It never starts a server or chooses between ambiguous instances. Use the desktop app for authenticated servers or to choose a specific instance.

To pin the build as well as the slots, pass the exact reported string with `--expect-build`. Unknown or different values fail the check. Confirm the actual weights yourself. Two files can share a public model ID. The optional JSON preview omits the live endpoint and raw model path. A thinking pair writes two results, and the chosen half links to its matching baseline.

## Read the outcome

```sh
anvil report CHILD --baseline
anvil report BASE --series --json
anvil report BASE --vs CHILD --json
anvil report CHILD --baseline --gate --json
```

The baseline report reopens the original in the correct order. A series follows direct repeats from oldest to newest. Each is compared with the same original. A repeat of a repeat belongs to a different series. Explicit comparisons respect the supplied order and return the same refusal reasons as the app.

The last command can stop a job after an engine update. Read its JSON from standard output even if the command exits with an error. A comparison refusal never passes.

| Decision | Exit | Meaning |
| --- | --- | --- |
| `regression` | 1 | At least one graded measurement got worse. Check the measure even when other measures improved. |
| `inconclusive` | 1 | No graded regression, but a guard, warning, missing evidence or setup caveat prevents a clean result. |
| `no_regression_detected` | 0 | The reported measures show no regression and have no open review flags. Small differences can still be within noise. |

Operational errors also exit with 1 and write a diagnostic to standard error. Keep the original result. Removing it breaks linked comparisons without deleting the later runs.

For a direct repeat with a specific setup change and performance requirements, see [Change plans](CHANGE-PLANS.md).
