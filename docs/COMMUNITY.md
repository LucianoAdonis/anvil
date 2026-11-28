# Community results

Anvil can share benchmark results with a public endpoint so people can compare machines and engines. Sharing is **off by default**; turn it on in Settings, then use the Share button on a result.

## What is sent

`anvil-share/1`, built by `crates/anvil-core/src/share.rs`:

- model name (file paths are cut to the file name; the server also rejects anything that looks like a path), engine and version, suite, thinking state, context and parallel slots
- per scenario: concurrency, prompt and output sizes, request count, medians of TTFT, prefill and decode speed, decode spread, total throughput, error count
- hardware summary: OS, CPU name, GPU names, RAM and VRAM in GB
- validity (`valid` or `noisy`; invalid runs cannot be shared)
- a random install id, which the server hashes before storing and never returns

Not sent: prompts, outputs, per-request data, server addresses, file paths, profile names, usernames.

## The endpoint

A Convex deployment (`convex/` in this repo), live at `https://dashing-emu-340.convex.site` (project `anvil`). Release builds get the submit key from the `ANVIL_SUBMIT_KEY` Actions secret.

| Route | What |
|---|---|
| `POST /v1/results` | Submit. Needs `X-Anvil-Timestamp` (Unix seconds, within 5 minutes) and `X-Anvil-Signature` (hex HMAC-SHA256 of `timestamp.body`). |
| `GET /v1/results?model=&limit=` | Recent visible results, newest first (max 200). |
| `GET /v1/health` | Liveness. |

Server-side protection, in order: body size limit (64 KB), timestamp freshness, signature, strict validation (`convex/validate.ts`: types, ranges, plausibility such as decode speed under 5,000 tok/s, no paths, unique scenario ids, timestamps not in the future), duplicate detection per install and result id, rate limits (20 per install per hour, 2,000 per hour overall), and moderation (`results:setStatus` hides a result; run it from the Convex dashboard).

## "Only from the app": what that can and cannot mean

Anvil is open source, so no secret inside it stays secret. The submit key is injected into official release builds at build time (`ANVIL_SUBMIT_KEY`, kept in GitHub Actions secrets, never in the repository), and the server accepts any key listed in its `ANVIL_SUBMIT_KEYS` environment variable, so keys can be rotated per release. This stops casual scripted spam and lets a leaked key be retired. It does not stop someone who extracts the key from a binary, which is why validation, rate limits, duplicate checks and moderation exist, and why results are labelled as community-reported rather than verified. Builds from source cannot share unless the builder sets their own key and points the app at their own deployment.

Stronger options for later, each with a cost: per-install keys registered on first launch (still forgeable, but abuse can be traced to and blocked per install), sign-in with GitHub for submitters, or a "verified" badge only for results reproduced by a second machine.

## Deploying your own

```sh
npx convex login
npx convex deploy
npx convex env set ANVIL_SUBMIT_KEYS "<random key 1>,<random key 2>"
```

Then build Anvil with `ANVIL_SUBMIT_KEY=<one of those keys>` set, and set the Community server URL in Settings to the deployment's `https://<name>.convex.site`.
