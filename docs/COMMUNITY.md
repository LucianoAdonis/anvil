# Community results

Anvil can share benchmark results with a public endpoint so people can compare machines and engines. Sharing is **off by default**; turn it on in Settings, then use the Share button on a result.

## What is sent

`anvil-share/1`, built by `crates/anvil-core/src/share.rs`:

- model name (file paths are cut to the file name; the server also rejects anything that looks like a path), engine and version, suite, thinking state, context and parallel slots (only as the engine reported them, never the profile's assumed values; null when the engine did not say)
- per scenario: concurrency, prompt and output sizes, request count, medians of TTFT, prefill and decode speed, decode spread, total throughput, error count
- hardware summary: OS, CPU name, GPU names, RAM and VRAM in GB
- validity (`valid` or `noisy`; invalid runs cannot be shared)
- a random install id, which the server hashes before storing and never returns

Not sent: prompts, outputs, per-request data, server addresses, file paths, profile names, usernames.

## The endpoint

A Convex deployment (`convex/` in this repo), live at `https://dashing-emu-340.convex.site` (project `anvil`). Release builds get the submit key from the `ANVIL_SUBMIT_KEY` secret in the protected [release environment](SIGNING.md#repository-settings-the-workflows-rely-on).

| Route | What |
|---|---|
| `POST /v1/results` | Submit. Needs `X-Anvil-Timestamp` (Unix seconds, within 5 minutes) and `X-Anvil-Signature` (hex HMAC-SHA256 of `timestamp.body`). |
| `GET /v1/results?model=&limit=` | Recent visible results, newest first (max 200). |
| `DELETE /v1/results/<result_id>` | Withdraw one of your own results. Signed like POST; the body is `{"install_id", "result_id"}`, and the install id's hash must match the row's. The row is marked `withdrawn` and no longer listed. |
| `POST /v1/cards` | Put a card online behind a short link. Signed like results; the body is `{"install_id", "card"}`. |
| `DELETE /v1/cards/<id>` | Delete one of your own cards. Signed; the body is `{"install_id", "card_id"}`. |
| `GET /c/<id>` | A short card link. `/c/<id>.png` is its picture, `/c/<id>/embed` its frame. |
| `GET /v1/health` | Liveness. |

Server-side protection, in order: body size limit (64 KB), timestamp freshness, signature, strict validation (`convex/validate.ts`: types, ranges, plausibility such as decode speed under 5,000 tok/s, no paths, no links, control or text-direction characters in names, unique scenario ids, timestamps not in the future; numbers that do not add up, such as a total throughput above what its requests could produce, are stored as `flags` and shown, not refused), duplicate detection per install and result id, rate limits (60 per client address per hour, read from the proxy headers and stored only as a hash, then 20 per install per hour; both refuse with 429), a soft global breaker (past 2,000 per hour new rows are stored as `pending` and answered 202 `queued`, so a flood never locks honest users out; `results:releasePending` shows them), and moderation (`results:setStatus` hides one result, `results:hideByInstall` hides every result of one install hash and refuses its future submissions; run them from the Convex dashboard).

## Card links

**Get a short link** in Make a card ([BENCHMARKS.md](BENCHMARKS.md)) stores one card and answers with `https://<deployment>.convex.site/c/<id>`. It does not need result sharing to be on: the button is its own consent, and says what it does.

- **Stored:** the text of the card (what it shows, nothing more), the hash of the install id, the time and the drawn picture. A card with a link or a file path on it is refused.
- **The link** serves a small page whose preview tags carry this card's title, speeds and picture, then sends a person on to `anvil.neorgon.com/card/`, where it flips. Chat apps read the tags; the site itself is static and could only ever preview one picture for all cards.
- **The picture** is drawn once, by the app's own drawing code, when the link is made: `convex/svgCanvas.ts` turns it into outlines and resvg (WebAssembly) into a 1200 by 630 PNG of about 60 KB. The outlines cover Latin letters; a card with other characters keeps its page and gets the general card picture.
- **Embed:** `<iframe src=".../c/<id>/embed" ...>` for a page, `[![title](.../c/<id>.png)](.../c/<id>)` for Markdown. The dialog copies either.
- **Delete** removes the row and the picture. Caches may show the page for five more minutes and the picture for a day; copies that chat apps keep are out of reach. The long link still holds the card, so someone who copied that from the page keeps it.
- **Limits:** 20 new cards per install and 60 per address per hour, 200 kept per install, 300 per hour in total. `cards:setStatus` hides one card and `results:hideByInstall` hides an install's cards too.
- **Cost:** every picture view that no cache answers uses egress, which the Convex free plan caps at 1 GB a month for the whole deployment, community results included.

`convex/cards.test.ts` runs all of this on Convex's test runtime. `convex/cardGlyphs.ts` is generated by `scripts/card-glyphs.py`.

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

## Format version 2 (`anvil-share/2`)

Added 2026-11-30. Version 1 carries speed scenarios only, so quality checks and multi-agent runs
could not be shared (the app refused them with "the result has no successful requests" and the
server answered 422 for their suites). Version 2 is version 1 plus:

| Field | What |
|---|---|
| `run_type` | `suite`, `thinking-pair`, `parallel-sweep`, `quality` or `multi-agent` (imported llmbench results are refused: they are someone else's measurement) |
| `thinking_observed` | what the responses showed (`off`, `on`, `mixed`), or null |
| `quality` | for a quality check: version, questions, passed, accuracy, passed and total per category, total and mean time, output tokens and tok/s, errors. Never the questions or answers |
| `agents` | for a multi-agent run: turns per agent, system prompt size, and per level the agent count, wall time, output tokens, total tok/s, turn p50 and p95, TTFT p50, fairness, errors, timeouts and cache reuse. Never the per-turn records |

`suite` may also be `parallel-sweep`, `multi-agent` or `anvil-quality/<n>`, and `scenarios` may be
empty when `quality` or `agents` carries the result (multi-agent scenarios have no prompt size, so
they stay out). The server checks the summaries too: accuracy must equal passed over questions,
no category can pass more than it holds, agent counts are unique, speeds stay under the same
plausibility caps as the scenarios. Rules: `convex/validate.ts`; tests: `convex/validate.test.ts`.

**Compatibility, both ways.** The server accepts version 1 bodies unchanged and stores them as
run type `suite` with no observed thinking, so released apps keep sharing. The app sends version 2
first; when a server that predates it answers 422 with a `schema:` error, the app sends the same
result again as version 1 if it fits (a quick, standard or deep suite) and otherwise says that the
result needs a server with `anvil-share/2` (`share::submit`, tested against a v1-only test server
in `share.rs`).

Stored rows gain optional fields: `schemaVersion`, `runType`, `thinkingObserved`, `quality`,
`agents`, and two denormalized numbers for sorting, `qualityAccuracy` and `peakAgentTps`. They are
optional in `convex/schema.ts` so rows stored from version 1 still validate.

## Extra fields (0.5.1)

The server in this repository accepts the following optional fields. Older deployments may omit
them. See `convex/validate.ts` and `convex/schema.ts`.

| Field | What |
|---|---|
| `settings_not_verified` | true when the engine reported settings that differ from the profile the run named (sent only when true) |
| `settings_mismatch` | which settings differed: `model`, `quant`, `context`, `slots`, `kv_type`, `flash_attention`, `thinking` |
| `scenarios[].output_tokens` | median output tokens per request, the length each rate was measured over |
| `scenarios[].ended_early` | requests of a fixed-length scenario that stopped under 80% of their target (sent only when not 0) |

## Filtering `GET /v1/results`

The endpoint accepts `engine`, `suite`, `run_type` (version 1 counts as `suite`), `thinking`,
`validity`, `gpu` (part of a GPU name, any case) and `since` (a date). The server uses observed
thinking when available and falls back to the requested setting. It ignores malformed filters.

The desktop app asks for up to 200 results per request. With a filter, the server scans up to
ten times `limit` recent rows (at most 2,000) before returning matches. The app combines results
by ID as you change filters and checks them again locally. Older servers may ignore filters.
Older matches can fall outside the sample, including when requests without observations fill the
server's response. See `convex/filters.ts` and `convex/results.ts`.

## The Community page

**Community** results come from people who shared a run. **Reported** speeds come from linked
third-party tests. **Reference** results come from the [reference PC](RESULTS-exia.md).
Reported and reference rows ship in `data/builds.json` and remain available offline.

Filter by model, engine, hardware, run, observed thinking, date or verdict. **Thinking observed**
uses only what the responses showed. **Unknown** includes every run without an observation,
even if it requested off or on. An engine default with a recorded observation appears under
the observed state.

### Which runs can rank together?

**Like for like** groups by normalized model and quant, engine kind, run, KV cache type and
parallel slots. For example, `Qwen3.8-27B-UD-Q4_K_XL.gguf` and “Qwen3.8 27B” with quant
`UD-Q4_K_XL` share a model key. Missing settings can match other missing settings.
Check the original model name, engine version, context and slots in **Details** before drawing
conclusions.

Anvil matches both the thinking request and the recorded observation. On the reference PC,
DeepSeek R1 Distill used thinking in all 25 responses even though the run asked for off.
That result cannot rank with runs that asked for on.

When a result records only an explicit request, it can rank only with other results that lack
an observation and requested the same setting. Mixed observations stay unranked because the
shared result omits how often thinking occurred. Published tests, settings mismatches, unknown
requests and engine defaults without observations also stay unranked.

### Reading the numbers

Select decode speed, prefill speed, quality accuracy or peak multi-agent throughput. A missing
measurement reads **n/a**. A rank requires two eligible measurements in the same group.
Valid runs rank ahead of noisy ones. Sorting by date or name hides ranks, as does grouping any
other way. Charts use the selected measurement, or decode when sorting by date or name.

**Server warning** means a scenario had too few successful requests or its figures appear
inconsistent. Open **Details** for the reason and the server's flag code. The affected number
stays visible but gets no rank or chart bar. For shared runs, decode comes from `chat` and
prefill comes from the longest prompt of at least 1,024 tokens. A warning on `parallel-4`
therefore leaves both of those measurements eligible.

The grouping rules live in `src/lib/community.ts`. Run
`pnpm exec vitest run src/lib/community.test.ts src/pages/Community.test.tsx` to check them.

## Deploying version 2 (owner)

Not deployed by the change that added it. Production still runs the version 1 server until
someone deploys, and every app keeps working meanwhile (the fallback above).

```sh
npx convex login                 # once, with the account that owns the "anvil" project
pnpm exec vitest run convex      # the server tests
npx convex deploy                # pushes convex/ (schema with the new optional fields, functions)
curl https://dashing-emu-340.convex.site/v1/health
curl "https://dashing-emu-340.convex.site/v1/results?run_type=quality&limit=5"
```

`ANVIL_SUBMIT_KEYS` does not change, so existing release keys keep working. To check end to end,
share a quality result from a build of this branch with a release key: the answer should be
`stored`, and the row should come back with `runType: "quality"` and `qualityAccuracy`.

Rolling back: deploying the previous `convex/` works while no version 2 row is stored. Once one is,
Convex refuses a schema that existing documents do not match, so a rollback must keep the new
optional fields in `convex/schema.ts` (or first hide and delete the version 2 rows).

Tested locally before release with `CONVEX_AGENT_MODE=anonymous npx convex dev` and
`ANVIL_SUBMIT_KEYS` set on that local deployment: a standard suite, a quality check and a
multi-agent run from the reference PC were stored through `anvil share`, a hand-signed version 1
body was stored as run type `suite`, a repeat was reported as a duplicate, and the filters returned
the expected rows.

## Choose what to read

**Community page access** in Settings or Community takes effect immediately and is saved on this device. It is separate from sharing.

- **Bundled reports only** reads the reports included with Anvil. Opening or filtering Community makes no server request. Following a cited link still opens that website.
- **Only fetch when I ask** is the default from v0.13.0. It shows the server filter values before a request. Typing a model name stays local. A successful fetch replaces the previously loaded shared results. A failed fetch leaves the old rows visible.
- **Fetch shared results automatically** is optional. An explicit saved choice is preserved across upgrades. Visiting Community or changing a server filter requests matching results. Use **Refresh shared results** to replace the accumulated rows.

**Evidence filters** operate on the rows already loaded. Context, slot and quant filters exclude rows with unknown values for a requested field. The observed thinking option accepts a single recorded on or off state. Hiding warnings also removes mixed observations, conflicts, incomplete samples, reported request failures and snippets. A lack of shared warnings does not establish independent verification.

Open **Details** on a shared result to inspect available per-scenario sample counts, first-token delays and errors, quality counts by category or agent turn times by concurrency. Older rows may have no breakdown. Only like-for-like groups receive comparison charts. They separate context, slot count, thinking and recorded workload shape. Different test versions, tested agent counts or turns cannot share a ranking.
