# llama.cpp router (0.6)

Anvil runs llama.cpp profiles through one `llama-server` in router mode. Every tool uses one URL (`http://127.0.0.1:9931/v1`, or the next free port) and picks a profile by its name as the model. The router starts a child server for a model when a request names it, and unloads idle ones to make room.

L chose this on 2026-12-10 ("Router by default"): profile starts and quick launches load into the router, a profile can opt into its own server, and benchmark runs always get their own server so other loaded models do not change the numbers.

## What happens on a start

1. Anvil writes `<Anvil home>/llamacpp-router.ini`: one section per saved llama.cpp profile, named after the profile (`qwen 32k` becomes `qwen-32k`), plus what was started this session without a saved profile (quick launches use the model file's name without `.gguf`). Each section holds the same flags the profile's own server would get, without host, port and alias, which the router sets.
2. If Anvil runs no router yet, it starts `llama-server --models-preset <file> --host 127.0.0.1 --port 9931` (plus `--models-memory-margin 1024` when the build has it, so idle models unload before a new one runs out of memory). Otherwise it asks the router to read the file again (`GET /models?reload=1`).
3. It asks the router to load the profile (`POST /models/load`). The profile shows up as a run on the Engines page; it is ready once the router lists it as loaded. Stop unloads it and the router keeps running.

A profile whose context is Auto gets a fixed context in the router: 32K when that fits in GPU memory and the model allows more, else the model's own context when it is 32K or less, else 8192 tokens. Without it a router child sizes itself to nearly all free GPU memory and the next model loaded beside it fails (see the Mac check below). The saved profile keeps Auto; set a context in it to choose another size.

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

## Mac check (2026-12-10)

On L's MacBook Air (M4, 24 GB), Homebrew llama.cpp b12359, with Anvil's preset file and router arguments for a 1.5B and a 9B model:

- The build lists `--models-preset`, `--models-max`, `--models-memory-margin` and `--models-autoload`. `/props` answers `"role":"router"`, `max_instances` 4.
- Every key Anvil writes was accepted (short keys such as `c`, `np`, `lv` included). The 1.5B child ran with the preset's `--ctx-size 8192 --parallel 1`.
- Load answers `{"success":true}`; loading a loaded model answers 400 "model is already running"; an unknown id 404. Unloading an unloaded model answers 400 "model is not running". A chat request for an unloaded model loads it.
- `GET /models?reload=1` after a preset change unloads the loaded model ("source updated or removed"); it loads again with the new settings.
- Found: the 9B with Auto context took 231168 tokens beside the loaded 1.5B, and every request answered 500 "Compute error." (Metal out of memory) while `/models` kept saying "loaded". Fixed by pinning Auto contexts (above).
- At start and after a reload the router briefly starts each model to measure its memory (the `memory` object in `/models`, which Anvil does not read yet).

## Previews and "What the engine applied"

- Launch previews (Run this model, the models drawer, the Engines launch line) show the router's steps for a llama.cpp start that goes into the router: its command line when it is not running yet, then `POST /models/load`. Benchmarks preview their own server. The profile editor keeps the full flag line and says under it that the flags go into the router's preset file.
- "What the engine applied" asks the model's own server through the router (`/props?model=<id>&autoload=false` and `/slots`), so it never loads a model to read it. The router's console is shared by every model, so the load log (and with it the memory comparison) is not read for router models.

## Not covered yet

- The Anvil app itself was not driven on the Mac yet (the check used Anvil's preset and arguments with the real llama-server).
- A router model that is "loaded" but answers 500 is not shown as failed; the router reports no failure for it.
- The command previews (Run this model, the models drawer) still show the own-server command line for llama.cpp.
- "What the engine applied" reads a single server's `/props` and log; it does not follow a model into the router yet.

## App pass on the Mac (2026-12-12)

The PR 40 build ran on a MacBook Air M4 (Homebrew llama.cpp b12359) with two profiles,
`small-a` (1.5B, context 8192, 1 slot) and `small-b` (9B, Auto). All seven steps passed: the router
panel, the profile preview and Start into the router, `/v1/models` and chats with both models
(small-b pinned to 32768, no 500), "What the engine applied" for small-a (8192 / 1 slot), Stop of
a routed run and Unload from the panel (router kept running), Stop router (port let go), and an
own-server preview on Benchmarks.

It found display bugs, fixed after the pass:

- Running now listed every router model and the router's context on both the profile's row and the
  router's row. A routed run now shows only its own model and context, the router row shows every
  model and a context only when one model is loaded, and both rows say what they are.
- Router models reported their trained context (262,144 for the 9B). Anvil now reads the context
  from the child's `status.args` when the router gives it, and from its own preset file otherwise.
- The status bar waited for the next 10 s poll after a router action; the panel now refreshes the
  shared engine state at once.
- Stop router said "Stopped profile llamacpp-router"; the start note showed the full model path.

Profile names must match `[A-Za-z0-9._-]` (the editor refuses "small a"), so router ids and profile
names are the same.
