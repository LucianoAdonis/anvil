# Change plans

Use **Home → Latest results → Change plans** to decide whether to keep a local setup change. Everything on this panel works from saved measurements.

## Before changing the server

1. Choose a local speed baseline with a full request trace, observed thinking, reported slots and context. Imported results and network runs are excluded.
2. Select an engine build, parallel slots, context or KV cache change. Use a control to check repeatability with an unchanged recorded setup.
3. Set a first-token deadline, full-reply deadline or minimum decode rate. Combine several when they all matter. The required percentage applies separately to each scenario. The same requests must meet every selected condition.
4. Check and save. The limits are fixed for that plan. An unreliable baseline cannot establish a plan. A reliable baseline may already miss your targets.

## After the change

Make the change yourself. Open **Review repeat setup** to check the workload and choose the target before starting a benchmark. Return to the plan and select a direct repeat. A run made before the plan was saved is marked retrospective. An older run, a different workload or an incompatible thinking state cannot replace a direct repeat.

Compare the target counts and the relative assessment separately. A repeat can meet every deadline and still regress. The plan checks the intended setup difference and flags additional differences, including a changed local endpoint. The general repeat report always mentions changed slots. In a slots plan that one advisory is accounted for when it is the only recorded change. All other reliability warnings still apply. Missing build or KV evidence cannot establish an unchanged control. Check the hardware and weights yourself. Only recorded settings can be compared.

Record a personal **Keep change**, **Revert change** or **Test again** decision. This never changes a running server, applies a profile, or removes a result. Reopen the plan to clear the decision and consider another repeat. If a recording disappears or changes, the prior decision remains historical. Restore the original file or forget the plan.

The app stores up to 40 plans, one per baseline, in local webview storage. Run IDs can include a model name. The planner also stores numeric limits, the intent, timestamps, evidence fingerprints and your decision. Clearing webview data can remove plans. Check the redacted JSON preview before copying. It omits run IDs, fingerprints, dates, host details, free text and model labels. Scenarios follow workload order.

## Automation

Use both saved IDs in order. This command reads the local store without launching an engine or changing the Home notebook.

```sh
anvil change BASELINE REPEAT --intent slots --first-ms 1500 --min-tps 25 --meet 90 --json --gate
```

Supported intents are `build`, `slots`, `context`, `cache` and `control`. Provide at least one of `--first-ms`, `--reply-ms` and `--min-tps`. Omit `--meet` to require 100%. The gate requires a confirmed intent, no unexplained setup changes, reliable evidence, a passing repeat and no regression. Inspect `clears`, `reasons`, `relative` and both sets of scenario counts. Invalid inputs or unreadable results fail even without the gate. Local notebook choices have no effect on exit status.
