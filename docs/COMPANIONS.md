# Companion models

The **Companions** tab on the Discover page ranks open models for character chat between adults on
the computer Anvil runs on. The person picks a reply style, a chat length and whether they need a
license that allows commercial use. Anvil suggests one file per model and shows the points behind
each rank.

- Data: `data/companions.json` (bundled into the app with `include_str!`)
- Rule: `crates/anvil-core/src/library/companion.rs`
- Page: `src/components/discover/CompanionModels.tsx`

## What the ranking does not tell you

- Anvil has not run these models itself. Every score comes from a published source, linked on the card.
- The roleplay and writing scores come from AI judges, which often disagree with people.
- The weights below are a judgment, not a measurement.
- There is no language option, because no source scores these models for character chat in other
  languages.
- Small models do not reliably refuse what they should. An app that uses this list has to check
  age and enforce its own rules.

## The rule

1. **Memory needed** is the file size plus 1/16 of it for each 4K tokens of context above 8K. This
   is a rough estimate, and `fit_label` (the same labels as the rest of Discover) reads it.
2. **File**: the best fit wins, then the largest file with that fit. If a model spills to RAM, the
   smallest file of 4 bits or more is used, because each extra gigabyte slows it. Models that are
   too big are left out, and so are models whose context window is known to be too short.
3. **Points**:

| Reason | Points |
|---|---|
| Fits in GPU memory / tight / partly from RAM | 40 / 25 / 10 (20 for mixture-of-experts models) |
| Tier A / B / C / D on the roleplay benchmark | 35 / 30 / 15 / 5 |
| No tier: creative writing Elo of 1250 or more / 1000 or more / lower | 24 / 16 / 8 |
| Neither score published | 10 |
| Suits the reply style | 10 |
| File of 4 bits or more | 5 |

Models that fit the GPU always rank above models that spill to RAM. Ties go to the higher Elo, then
the smaller file.

## Schema

`schema` is 1. `version` and `updated` identify the list. Each entry in `models` has:

| Field | Meaning |
|---|---|
| `id`, `name`, `publisher`, `base_repo` | Identity; `base_repo` is the original Hugging Face repo |
| `kind` | `mainstream` or `roleplay` (tuned for it) |
| `params_b`, `moe`, `phone` | Size in billions, mixture of experts, small enough for a phone |
| `license` | `id`, `commercial` (`yes`, `restricted` or `no`; the last two show a warning), `note`, `url` |
| `context`, `released` | Context window in tokens and release date; `null` when not confirmed |
| `styles` | `texting`, `balanced`, `prose` |
| `good_at`, `limits` | Short plain statements |
| `rp_tier`, `eqbench_elo` | Published scores, or `null` |
| `evidence` | `kind` (`measured`, `author_claim`, `opinion`), `text`, `url`, `as_of` |
| `sampler` | Settings the publisher recommends, or `null` |
| `gguf` | `repo` and `quants` (`label`, `path`, exact `bytes`) |
| `checked` | Date the entry was last checked |

## Using the list in another app

Ember, or any other app, can read the file from a release tag
(`https://raw.githubusercontent.com/LucianoAdonis/anvil/<tag>/data/companions.json`), never from
`main`. It holds public model facts only. Check `schema` before reading it.

`src/test/companion-fixture.json` holds the ranking the Rust rule gives for one known computer. An
app that rewrites the rule in another language can test against it.

## Updating

1. Edit `data/companions.json` and bump `version` and `updated`.
2. `python scripts/companions-check.py` compares every file size with Hugging Face.
3. `UPDATE_FIXTURES=1 cargo test -p anvil-core library::companion` rewrites the UI fixture.
4. `pnpm exec vitest run src/pages/DiscoverCompanions.test.tsx`

**Refresh list** in the app fetches the file from the newest Anvil release tag, only when pressed,
and keeps the old list if the new one is not valid.
