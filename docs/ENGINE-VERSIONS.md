# Engine versions

## Is an engine outdated?

Anvil compares each installed engine with its project's latest release: soon after start-up, every
6 hours (Settings, Privacy and updates turns both off), when the Engines or Dashboard page opens,
and when you press "Check for updates". The answer from GitHub or PyPI is used for an hour, unless
you press the button.

An outdated engine is marked on its card, in a notice at the top of the Engines page, and with a
count next to Engines in the sidebar.

- **Read from the program** (`--version`): llama.cpp, Ollama, Strata, KoboldCpp, llamafile,
  llama-swap, LocalAI, MLX-LM.
- **Read from the server while it runs**, because Anvil only connects to these: Basalt, Magnitude,
  vLLM, Lemonade.
- **Not known**: LM Studio updates itself and publishes no release feed.

An older version you use while a newer one is on this PC is not counted as outdated: that is a
choice, not something you missed.

## Several versions side by side

"Versions" in an engine card's menu, or in the Engine versions table, lists the versions on this
PC. "Use" picks the one Anvil starts. Updating keeps the version you had.

| Engine | Where versions live | Download older ones | Remove |
|---|---|---|---|
| llama.cpp | `engines/llamacpp/<build>` and your build folders | Yes | The ones Anvil downloaded |
| KoboldCpp, llamafile, llama-swap | `engines/<engine>/<version>` and folders you add | Yes | The ones Anvil downloaded |
| Strata | Strata's own `terminal/<version>` and folders you add | No: its installer refuses releases older than the newest it has seen | No, they are Strata's |
| Ollama, LM Studio, MLX-LM and others | Their installers keep one version | No | No |

- Tick several releases to download them one after the other. A download never switches versions.
- Every download is checked against its published SHA-256 and follows the speed limit in Settings,
  Downloads.
- Picking an older Strata changes only what Anvil starts. Strata's `current` link stays as it is,
  so `strata` in a terminal still starts the newest.
- Strata's versions share one set of engine components (`strata components`). An older Strata may
  refuse a component made for a newer one; its own message says so.

Code: `anvil-core` `engines::{versions, builds, kept, release_install}`, `src-tauri/src/versions_run.rs`.
