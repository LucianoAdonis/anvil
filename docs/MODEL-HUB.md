# Model Hub

The Model Hub is Anvil's list of popular open-weight models that people run locally, with ready
GGUF downloads, recommended settings and each model's Artificial Analysis Intelligence Index
score, shown on the same scale as frontier models such as Claude. It powers the **Discover** page
and the short **Suggested models** list on the Models page.

- Data: `data/models.json` (bundled into the app with `include_str!`)
- Code: `crates/anvil-core/src/library/hub.rs`
- Commands include `hub_models(filter)` and `hub_refresh()`. Downloads use the local queue through `download_enqueue`.
- Size check: `python scripts/hub-check.py`

## Where the numbers come from

| Field | Source | Checked |
|---|---|---|
| GGUF file names and byte sizes | Hugging Face tree API, `https://huggingface.co/api/models/<repo>/tree/main?recursive=true` (LFS size) | 2026-11-30, all 35 repos, 0 mismatches |
| `params_b` | Hugging Face `safetensors.total` of the base repo | 2026-11-30 |
| `active_params_b` | The model name (`A3B`, `A10B`) or the model card | 2026-11-30 |
| `context` | GGUF metadata (`context_length`) reported by the Hugging Face API for the GGUF repo | 2026-11-30 |
| `license` | `license` / `license_name` in the base repo's model card metadata | 2026-11-30 |
| `released` | Release date on Artificial Analysis | 2026-11-30 |
| `settings.temperature/top_p/top_k` | The base repo's `generation_config.json`; `null` when the file is missing or silent | 2026-11-30 |
| `ollama` | Tag listed on `https://ollama.com/library/<name>/tags` | 2026-11-30 |
| `lmstudio` | Key shown on `https://lmstudio.ai/models/<name>` | 2026-11-30 |
| `popularity.hf_downloads_30d` | `downloads` (last 30 days) of the GGUF repo on Hugging Face | 2026-11-30 |
| `scores.aa_intelligence` | Artificial Analysis Intelligence Index v5.0.2, `https://artificialanalysis.ai/models/<slug>` | 2026-11-30 |

Curated by hand (judgment, not measurements): `strengths`, `modalities`, `settings.thinking`,
`settings.context` (Anvil's starting context: the native window capped at 32768) and `notes`.

### About the scores

The owner remembered "a frontier model about 50, the best local model about 20". That is the
Artificial Analysis Intelligence Index. On version **v5.0.2** (nine evaluations: AA-Briefcase,
AutomationBench-AA, Terminal-Bench 4.1, FrontierCode-AA 2.0, AA-Omniscience, GDP.pdf, HLE-Diamond,
CritPt v2 Hard and Terminal-Bench-Science) as of 2026-11-30:

- Claude Opus 5.5 (Max) scores 59.1; Claude Fable 5.2 (Max) leads at 64.8.
- The best models that fit one 24 to 32 GB GPU score about 20: Nanbeige4.3 33B 20.4, Inkling 2 Mini 20.1, Qwen3.8 27B (Xhigh) 20.1.
- So a top local model reaches about a third of Claude Opus 5.5 on this index.

Each model's score is the highest reasoning setting Artificial Analysis lists for it (the
`variant` field names it, for example `Qwen3.8 27B (Xhigh)`). Index scores are not comparable
across index versions; `index_version` is stored with every score.

`aa_coding` and `aa_math` are `null` everywhere: index v5 no longer publishes separate Coding and
Math indices per model (Artificial Analysis now has a Coding Agent Index that scores agent and
model pairs, which is a different thing). The fields stay in the schema for a future source.

**Scored: 13 of 35 local models, and all 10 frontier references.** The other 22 local models
have `aa_intelligence: null` because Artificial Analysis shows no v5.0.2 score for them (many
appear on its leaderboard with an empty index value; LFM2.5 24B A2B is not listed at all). They
are: Qwen3.6 35B A3B, Qwen3.5 27B, 9B, 4B and 122B A10B, Qwen3 Coder Next, Qwen3
Coder 30B A3B, Gemma 4 12B, Gemma 4 E2B, DeepSeek R1 0528 Qwen3 8B, GLM-4.7 Flash, gpt-oss 20B,
LFM2.5 24B A2B, Devstral Small 2, Magistral Small 1.2, Ministral 3 14B, Phi-4, Phi-4 Mini, Llama
3.1 8B, Llama 3.3 70B, Kimi Linear 48B A3B and DeepSeek V4.1 Flash 1214 (37.7 on index v5.1,
read 2026-12-22; its predecessor 1017 scored 32.4 on v5.0.2, and the two cannot be compared).
The UI shows "Not scored on this index version" for them rather than guessing.

Some v5 scores look low for well-liked models (Gemma 4 31B 4.4, gpt-oss 120B 3.8). They are what
Artificial Analysis publishes; v5 is built from hard agentic and knowledge-work tasks where small
models score near zero.

### Other gaps, kept as null on purpose

- `active_params_b` for DeepSeek V4.1 Flash: not stated on its model card.
- `released` for LFM2.5 24B A2B: not on Artificial Analysis.
- `ollama` is null where only cloud or MLX tags exist (Qwen3.8 Flash Next, DeepSeek V4.1 Flash,
  GLM-5.3 Flash), where no library entry exists (Mistral Small 4, Kimi Linear, Nanbeige), and for
  Magistral Small 1.2 because the `magistral:24b` tag does not say which release it is.
- `lmstudio` is null where the LM Studio catalog has no matching page.
- `params_b` for DeepSeek V4.1 Flash is the safetensors total (763B), which is larger than the
  figure Artificial Analysis lists; the safetensors count includes tensors that are not weights
  in the usual sense.

## Schema (version 1)

```jsonc
{
  "schema": 1,                       // bump on breaking changes; the app rejects newer schemas
  "version": "2026.11.30",           // dataset version
  "updated": "2026-11-30",           // the cache wins over the bundled copy only when newer
  "index": { "name", "version", "url", "note" },
  "models": [{
    "id": "qwen3.8-27b",             // stable, unique
    "family": "Qwen", "name": "Qwen3.8 27B", "publisher": "Alibaba Qwen",
    "base_repo": "Qwen/Qwen3.8-27B",
    "params_b": 27.8, "active_params_b": null,   // null = dense (or unknown, see notes)
    "context": 262144,
    "license": "Apache-2.0",         // SPDX id, or LicenseRef-<name> for custom licenses
    "released": "2026-08-14",
    "modalities": ["text", "image"], // inputs
    "strengths": ["coding", "reasoning", "chat", "vision", "tools"],
    "gguf": {
      "repo": "unsloth/Qwen3.8-27B-GGUF",
      "quants": [{ "label": "UD-Q4_K_XL", "bytes": 17659407264,
                   "files": [{ "path": "Qwen3.8-27B-UD-Q4_K_XL.gguf", "bytes": 17659407264 }] }],
      "mmproj": { "path": "mmproj-F16.gguf", "bytes": 927607488 }  // image input needs it; may be null
    },
    "ollama": "qwen3.8:27b", "lmstudio": "qwen/qwen3.8-27b",
    "mlx": [{ "label": "4bit", "repo": "mlx-community/Qwen3.8-27B-4bit", "bytes": 16074309358,  // optional
              "bits": 4, "group_size": 64, "mode": "affine" }],  // config.json "quantization"; docs/MLX.md
    "settings": { "context": 32768, "temperature": 1.0, "top_p": 0.95, "top_k": 20,
                  "thinking": "hybrid",          // hybrid | always | effort | none
                  "thinking_default": "off" },   // Anvil starts with thinking off unless the model always thinks
    "popularity": { "hf_downloads_30d": 8547607, "source_url": "...", "as_of": "2026-11-30" },
    "scores": {
      "aa_intelligence": { "value": 20.1, "variant": "Qwen3.8 27B (Xhigh)", "index_version": "v5.0.2",
                           "source_url": "https://artificialanalysis.ai/models/qwen3-8-27b", "as_of": "2026-11-30" },
      "aa_coding": null, "aa_math": null
    },
    "notes": "..."
  }],
  "frontier": [{ "id": "claude-opus-5-5", "name": "Claude Opus 5.5", "organization": "Anthropic",
                 "released": "2026-09-22", "open_weights": false, "scores": { ... } }]
}
```

Split GGUFs list every shard in `files`, in order; `bytes` is their sum. Fit labels use that sum,
less `lookup_bytes` when a quant has it (optional, added 2026-12-22 without a schema bump: older
builds ignore it and call the quant Too big). It is the size of a lookup table the engine leaves on
disk, listed last in `files`: DeepSeek V4.1 Flash's Engram file, which llama.cpp takes with `--ple`.

`mlx` (optional, added 2026-12-01 without a schema bump: older builds ignore it) lists MLX builds for MLX-LM on Apple Silicon. Each is a whole repo; `bytes` is every file except dotfiles, which is what Anvil downloads. `bits`, `group_size` and `mode` copy the repo's `config.json` `quantization` block (`mode` is `affine` when absent). Repos were checked with the Hugging Face API on 2026-12-01.

## Behaviour

- **Load**: the app reads `<Anvil home>/hub/models.json` when it parses and its `updated` is newer
  than the bundled copy, else the bundled data.
- **Refresh**: `hub_refresh` downloads `data/models.json` as it is in the newest Anvil release tag
  (`https://raw.githubusercontent.com/LucianoAdonis/anvil/<tag>/data/models.json`, never `main`),
  validates the schema, unique IDs and labels, paths, part order and byte totals before replacing the cache.
- **Fits my PC** starts on in Discover. One qualifying variant keeps the model in the list,
  including variants estimated to need CPU offload. Other variants remain available with their own labels.
  The calculation uses the same GPU budget as Suggested models, including the configured share on
  unified systems. `hub_models.ram_bytes` is RAM remaining after that share. The available RAM snapshot
  is shown separately. For variants with a disk-only lookup table, Discover shows both the full
  download and the size used for fit. A 20% margin within the GPU budget gives a likely fit. A file that just
  fits is tight. Offload allows up to another 70% of remaining RAM. On a 24 GiB Mac with an 18 GiB
  GPU share this gives 22.2 GiB in total. A 19.4 GiB file may need offload, while 27 and 32.8 GiB
  exceed the estimate. Chat history, engine buffers, vision files and other apps can change the outcome.
- **License filter**: `permissive` means Apache-2.0 or MIT; anything else matches the exact id.
- **Best fit** is the initial sort in Discover. It orders models by their best variant, then by
  30-day downloads. Intelligence, size, popularity and newest remain available.
- **Comparison**: each card shows the model's index value with the index name, version, date and
  the scored variant ("Artificial Analysis Intelligence Index v5.0.2: 20.1, as of 2026-11-30"),
  and a bar next to the reference model's bar (Claude Opus 5.5 by default, "Compare with" picks
  another). `hub_models` still returns `pct_of_reference = model score / reference score * 100`,
  but the app does not show it: index points are not a ratio scale, so "34% of Claude Opus 5.5"
  claims more than the numbers say. Discover prioritizes scores with compatible index metadata, sources and dates.
- **Download check**: a quant that spills to RAM (Offload), cannot run (Too big) or is larger
  than the free space on the models drive (less the 2 GiB the queue keeps spare) opens a dialog
  first with its size, the VRAM, why it is a problem, and the largest smaller quant of the same
  model that fits the GPU. The Models page does the same for Hugging Face files and suggested
  models.
- **Suggested models** on the Models page now take their file names and sizes from the hub (the
  old Qwen3.8 27B entry pointed at a file Unsloth has since renamed). The Qwen3.6 35B A3B MTP build
  stays hard-coded because it lives in a separate repo.

## Screening and comparing options

Open **Discover → General → Model and file requirements**. Filter on runtime listings, image or audio support,
thinking mode, a minimum context or an index score. Context uses the advertised capacity unless you choose the
suggested starting context. A runtime listing means the catalog has an identifier or build for that client.
It does not confirm that it is installed or supports every modality.

Select a GGUF size cap, quant, GPU fit, file count or local file state. One package has to satisfy all the active
file criteria. With **Fits my PC** selected, a qualifying package must also have a fit estimate other than
**Likely too large**. Size caps apply to required files including disk-only tables. The optional projector is
separate. The app can show how many additional models would appear if you dropped just one requirement.
**Save requirements locally** stores one set of the extra criteria on this device. It excludes the search
box and model paths. Reapply it with **Apply saved** or remove it with **Forget saved**.

**Formats and files** lists GGUF variants, any MLX repositories and the individual paths and sizes of a
selected package. MLX bytes cover a whole repository. A GGUF vision projector adds disk space and working
memory. The weight fit estimate omits that working memory. Expand **Scores and settings** for the tested
variant and the source date. Missing, undated, out-of-version or improperly cited scores are excluded from
comparison bars. Model-level scores cannot predict the accuracy of a particular quant.

Choose **Shortlist** beside up to four variants. The snapshots stay in memory across searches while Discover
is open. They keep your projector choice at selection time. Compare the listed tradeoffs or show only
differences. After a catalog refresh, remove and reselect changed packages. **Review file list** previews a
JSON inventory of selected public packages before local save or copy. It leaves out hardware, search text,
local paths, file state and free-form notes. The list records a catalog date and file sizes. It does not
pin repository revisions or verify checksums.

**Rescan local files** uses the local catalog and library. A complete GGUF set requires a single matching
filename and byte count for each required file in one folder, including disk-only lookup files. Matching
metadata cannot prove file contents. Conflicts require review in Models. If **Include vision** is
selected, the scan checks for the specified projector beside the weights. **Add vision** queues only a
missing projector when the weights are already in Anvil’s download folder. Clear **Include vision** to
use the text weights alone. Anvil cannot add parts to a set in another library folder.
After a new download finishes, rescan to confirm the set before opening Run. Existing queue entries are
followed by repository, path and queue ID. If a part fails or disappears, check Downloads in Models.

Screening, comparisons and local rescans do not contact the model host. Opening a source link visits that
site. **Refresh list** checks GitHub for the released catalog. A **Download** action queues the listed
Hugging Face repository paths. Disk warnings cover missing parts in the queue destination, including
the selected projector when absent. The queue keeps a 2 GiB reserve.

## Updating the dataset

1. Edit `data/models.json` (keep `schema` 1 unless the shape changes; bump `version` and `updated`).
2. Run `python scripts/hub-check.py`: it must report 0 problems.
3. Re-read each score from its `source_url`, update `value`, `variant`, `index_version` and
   `as_of`, or set it to `null` when the model has no score on the current index version.
4. `cargo test -p anvil-core library::hub` validates the file (ids, sums, citations, no em dashes).
5. Merge to `main`: installed apps pick it up with **Refresh** on the Discover page.

## Specialized models

Single-job models (images, OCR, speech, embeddings, vision, code completion, translation and
classification) live in a separate list, `data/specialized.json`, shown under **Specialized** on
the Discover page. See [SPECIALIZED.md](SPECIALIZED.md).
