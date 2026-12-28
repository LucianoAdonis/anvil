# Use Anvil from an LLM app

Anvil can be an MCP server. An MCP client such as Claude Code or LM Studio starts it, and its model can then answer "which engines are running?", "which of my models is fastest?" or "run a Code check on this one".

This is the other direction from the [Tools page](TOOLS.md), where Anvil's Chat uses other MCP servers.

## Set it up

The client needs the full path to one of these programs, with `mcp` as the first argument:

| Program | Path |
| --- | --- |
| Command-line tool | Where you saved it, for example `C:\Tools\anvil.exe` or `/usr/local/bin/anvil` |
| Mac app | `/Applications/Anvil.app/Contents/MacOS/anvil-app` |
| Windows app | `anvil-app.exe` in the folder Anvil is installed in |

Claude Code:

```bash
claude mcp add --scope user anvil -- /usr/local/bin/anvil mcp
```

LM Studio (`mcp.json`), Cline and other clients that take `mcpServers`:

```json
{
  "mcpServers": {
    "anvil": { "command": "/usr/local/bin/anvil", "args": ["mcp"] }
  }
}
```

Add `--read-only` after `mcp` to leave out starting and stopping benchmarks.

## Tools

| Tool | What it does |
| --- | --- |
| `get_hardware` | System, processor, memory and graphics cards |
| `list_engines` | Engines answering now, with address, version and models |
| `list_models` | GGUF files: name, repository, size |
| `list_profiles` | Saved engine settings |
| `find_busy_programs` | Running programs that would skew a benchmark |
| `list_results` | Saved results, filtered by model or run type |
| `get_result` | One result as Markdown, or a comparison of two |
| `start_benchmark` | Starts a run and returns at once |
| `benchmark_status` | Progress, then the result ids. Can wait up to 45 seconds |
| `stop_benchmark` | Stops the run and saves what finished |

## Limits

- A benchmark uses only a chat model that an engine on this PC already lists. Models on other machines and cloud models are refused. The engine may load the model first.
- Nothing here installs, downloads, deletes, shares, edits settings or starts an engine. Use the app for those.
- One run at a time per connection. Anvil does not know about a run you started in the app or in another client, and two at once spoil both results.
- Closing the client stops its run and saves what finished.
- Engines are looked for on the ports in Anvil's Settings. Stored API keys are not used, so an engine that needs a key cannot be benchmarked from here.
- Answers leave out folder paths, commands, environment variables and keys. If the client uses a hosted model, everything else in an answer goes to that provider.

## Without MCP

Most `anvil` commands take `--json`, for agents with a terminal. With `--json`, `bench` and `run` print progress to stderr, so stdout is one JSON document.

Code: `crates/anvil-core/src/tools/serve.rs`.
