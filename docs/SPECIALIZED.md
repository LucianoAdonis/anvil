# Specialized models

The **Specialized** view on the Discover page lists open models that do one job well, kept apart
from the general chat and coding models of the [Model Hub](MODEL-HUB.md): image generation and
editing, OCR and document parsing, speech to text and text to speech, embeddings and rerankers,
vision models for screenshots and UI, code completion (fill in the middle), translation, and
small models for classification and extraction.

- Data: `data/specialized.json` (bundled into the app with `include_str!`)
- Code: `crates/anvil-core/src/library/specialized.rs`
- Commands: `specialized_models(filter)`, `specialized_refresh()`; downloads go through the
  download queue (`download_enqueue`)
- Size check: `python scripts/specialized-check.py`

## Categories

| id | Label | What goes there |
|---|---|---|
| `images` | Images | Text to image, image editing, background removal and matting, image and video upscaling |
| `documents` | Documents & OCR | OCR, PDF and page to Markdown, tables, formulas, layout |
| `speech` | Speech | Speech to text, text to speech, voice activity, diarization |
| `embeddings` | Embeddings & search | Text and multimodal embeddings, rerankers |
| `vision` | Vision | Screenshots, UI grounding, captions, detection, segmentation |
| `code` | Code completion | Fill-in-the-middle (FIM) and next-edit models for editors |
| `other` | Other | Translation, classification, entity and PII extraction, safety classifiers |

## Schema (version 1)

```jsonc
{
  "schema": 1,                     // bump on breaking changes; the app rejects newer schemas
  "version": "2026.11.30",
  "updated": "2026-11-30",         // the cache wins over the bundled copy only when newer
  "categories": [{ "id": "images", "label": "Images", "description": "..." }],
  "models": [{
    "id": "glm-ocr",               // stable, unique
    "name": "GLM-OCR",
    "publisher": "Z.ai",
    "category": "documents",       // one of the category ids
    "tasks": ["ocr", "document-parsing", "tables", "formulas"],
    "summary": "One sentence: what it is.",
    "good_at": ["..."],            // short phrases
    "limits": ["..."],
    "params_b": 0.9,               // billions; null when the publisher does not say
    "released": "2026-01-30",      // first public date of the base repo (Hugging Face createdAt); may be null
    "license": {
      "id": "MIT",                 // SPDX id, or LicenseRef-<name> for custom licenses
      "commercial": "yes",         // yes | restricted | no
      "note": "...",               // what "restricted" means, in one sentence; required unless "yes"
      "url": "https://..."
    },
    "vram": {
      "gb": 2.5,                   // memory needed to run it on a GPU at `precision`; null when unknown
      "precision": "Q8_0",
      "cpu_ok": true,              // runs at usable speed on a CPU alone
      "source": "...",             // where the number comes from (model card, measured file sizes, ...)
      "note": "..."
    },
    "run": [{                      // one entry per runtime, best first
      "runtime": "llama.cpp",      // llama.cpp | LM Studio | Ollama | ComfyUI | whisper.cpp | Python | vLLM | ...
      "url": "https://github.com/ggml-org/llama.cpp",
      "steps": ["llama-server -m GLM-OCR-Q8_0.gguf --mmproj mmproj-GLM-OCR-Q8_0.gguf"]
    }],
    "downloads": [{                // files Anvil can fetch with the download queue; may be empty
      "label": "Q8_0",
      "repo": "ggml-org/GLM-OCR-GGUF",
      "gated": false,              // gated repos need a Hugging Face login: Anvil links instead
      "bytes": 1434837056,         // sum of files
      "files": [{ "path": "GLM-OCR-Q8_0.gguf", "bytes": 950433408, "role": "model" }],
      "note": "Put the files in ComfyUI/models/<role folder>."   // optional
    }],
    "popularity": {
      "hf_downloads_30d": 2407434, // the `downloads` field of the Hugging Face API (last 30 days); null when not on Hugging Face
      "likes": 2254,
      "source_url": "https://huggingface.co/zai-org/GLM-OCR",
      "as_of": "2026-11-30"
    },
    "links": [{ "label": "Model card", "url": "https://huggingface.co/zai-org/GLM-OCR" }],
    "notes": "..."                 // gaps and caveats; every null above is explained here
  }]
}
```

`files[].role` is one of `model`, `mmproj`, `text_encoder`, `vae`, `lora`, `config`, `tokenizer`,
`voices` or `other`. For ComfyUI the role names the `models/` subfolder the file goes in
(`model` means `diffusion_models` or `checkpoints`, as the `note` says).

## Where the numbers come from

| Field | Source |
|---|---|
| `downloads[].files[].bytes` | Hugging Face tree API, `https://huggingface.co/api/models/<repo>/tree/main?recursive=true` (LFS size) |
| `popularity.hf_downloads_30d`, `likes` | Hugging Face model API (`downloads`, `likes`) of the repo in `source_url` |
| `params_b` | Hugging Face `safetensors.total` of the base repo, else the model card |
| `license` | `license` / `license_name` in the model card metadata and the license file itself |
| `released` | Hugging Face `createdAt` of the base repo |
| `vram` | The model card or the runtime's documentation when they state it; otherwise the sum of the files that must be resident, named as such in `vram.source` |

Curated by hand (judgment, not measurements): `summary`, `good_at`, `limits`, `tasks`, `run`
and `notes`.

## Behaviour

- **Load**: `<Anvil home>/hub/specialized.json` when it parses and its `updated` is newer than
  the bundled copy, else the bundled data.
- **Refresh**: `specialized_refresh` downloads
  `data/specialized.json` from the newest Anvil release tag
  (`https://raw.githubusercontent.com/LucianoAdonis/anvil/<tag>/data/specialized.json`, never `main`), validates
  it and only then replaces the cache.
- **Fit**: when `vram.gb` is known: within VRAM is Fits, within VRAM plus 20% is Tight, a model
  that runs on the CPU (`cpu_ok`) or fits in VRAM plus 70% of RAM is Offload, else Too big. When
  `vram.gb` is null the smallest download is labelled with the Model Hub rule
  (`catalog::fit_label`). Each download option also gets its own `fit_label`.
- **Filters**: category, "Fits my PC" (not Too big), "Commercial use" (`license.commercial` is
  `yes`) and a text search over name, publisher, id and tasks.
- **Order**: category order, then 30-day downloads, then name.
- **Downloaded**: a download option is marked downloaded when every file already sits at its
  download-queue destination (`<models dir>/<owner>/<repo>/<file name>`).

## Updating the dataset

1. Edit `data/specialized.json` (bump `version` and `updated`).
2. Run `python scripts/specialized-check.py`: it must report 0 problems.
3. `cargo test -p anvil-core library::specialized` validates the file (ids, categories, sums,
   license notes, no em dashes).
4. Merge to `main`: installed apps pick it up with **Refresh** on the Discover page.
