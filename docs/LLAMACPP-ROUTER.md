# llama.cpp router (0.6)

Anvil runs llama.cpp profiles through one `llama-server` in router mode. Every tool uses one URL (`http://127.0.0.1:9931/v1`, or the next free port) and picks a profile by its name as the model. The router starts a child server for a model when a request names it, and unloads idle ones to make room.

L chose this on 2026-12-10 ("Router by default"): profile starts and quick launches load into the router, a profile can opt into its own server, and benchmark runs always get their own server so other loaded models do not change the numbers.

## What happens on a start

1. Anvil writes `<Anvil home>/llamacpp-router.ini`: one section per saved llama.cpp profile, named after the profile (`qwen 32k` becomes `qwen-32k`), plus what was started this session without a saved profile (quick launches use the model file's name without `.gguf`). Each section holds the same flags the profile's own server would get, without host, port and alias, which the router sets.
2. If Anvil runs no router yet, it starts `llama-server --models-preset <file> --host 127.0.0.1 --port 9931` (plus `--models-memory-margin 1024` when the build has it, so idle models unload before a new one runs out of memory). Otherwise it asks the router to read the file again (`GET /models?reload=1`).
3. It asks the router to load the profile (`POST /models/load`). The profile shows up as a run on the Engines page; it is ready once the router lists it as loaded. Stop unloads it and the router keeps running.

Saving a llama.cpp profile while the router runs rewrites the file, so tools see the new name at once. A loaded model whose settings changed is unloaded by the router and loads again with the new settings on its next request.

## When a profile gets its own server

- The profile has **Own server** on (Profiles page, next to Port).
- A benchmark starts the model ("Start a model" on the Benchmarks page).
- **Run llama.cpp models in one router** is off in Settings.
- The installed llama.cpp has no router mode (its `--help` does not list `--models-preset`).
- The profile holds something a preset cannot: environment variables other than `LLAMA_ARG_*` (they apply to a whole process), a raw flag the build does not list (one unknown key makes llama.cpp reject the whole preset file), or a value with `;` or `#` in it. The start says why, and the router panel lists these profiles.

## The router panel

Engines page, "llama.cpp router": the URL with a copy button, Start and Stop, and every model the router knows (Anvil profiles, quick launches, and models in llama.cpp's own download cache) with Load and Unload.

## Upstream facts

Checked against llama.cpp master on 2026-12-10 (`tools/server/README.md`, `tools/server/server-models.cpp`, `common/preset.cpp`); see the header of `crates/anvil-core/src/engines/router.rs` for the details Anvil relies on.

## Not covered yet

- Nothing here has run against a real llama-server yet. Before a release, run it on L's Mac: start two profiles, point one tool at the router URL, switch between them, Stop one, Stop the router.
- The command previews (Run this model, the models drawer) still show the own-server command line for llama.cpp.
- "What the engine applied" reads a single server's `/props` and log; it does not follow a model into the router yet.
