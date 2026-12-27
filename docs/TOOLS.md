# Tools (MCP servers)

## What MCP is

The Model Context Protocol is "an open protocol that enables seamless integration between LLM applications and external data sources and tools", carried as JSON-RPC 2.0 messages between a host application, its clients and servers ([spec, 2026-07-28](https://modelcontextprotocol.io/specification/latest)). Servers expose tools, resources and prompts; a client such as LM Studio or Claude Code launches a server and lets the model call its tools ([spec overview](https://modelcontextprotocol.io/specification/2026-07-28/basic.md)).

## How Anvil uses the catalog

`data/tools.json` lists MCP servers that were checked against their official sources on the date at the bottom of this page. The Tools page reads it and installs nothing silently: before anything runs, it shows the exact command, arguments and environment variables a server needs, which network class it belongs to, and whether it wants an API key. The servers you pick are kept in one source of truth, `<Anvil home>/tools.json`, and Anvil generates each client's own config file (LM Studio, Claude Code, OpenCode, Continue, Cline, Zed) from it, in the formats listed under [Client config formats](#client-config-formats). Allowed folders are filled in where the catalog uses `{dirs}` (one argument per folder), `{dir}` (a single folder) or `{file}` (a single file).

## In the app

![The Tools page](screenshots/tools-light.png)

- **Access and permissions** lists saved setups, including disabled, custom and unknown servers. Review named exceptions, folder grants, environment names, runtime gaps and blocked settings. Copy counts only omits names, paths and keys.
- **Pause network servers** turns off enabled servers marked internet or cloud while keeping their saved setup. **Clear named exceptions** also reaches disabled servers. Review affected servers and skill requirements before confirming. Running calls and other apps keep their own settings. Check external clients separately because a JSON merge can preserve old entries.
- **Catalog** filters by group, runtime, capability and setup status. Search includes environment variable names. Effective destinations reflect known database and daemon settings. Custom declarations, installed code and extra arguments can change actual behavior. Local only filters the catalog. It cannot enforce isolation.
- **Configure** lets you save a disabled draft or review the resolved command, changed environment names, folder grants and approval exceptions before saving an enabled server. Settings are stored in plain text in `tools.json`. Never put credentials in arguments. SQLite files, local Qdrant paths, memory files and sandbox output folders must use local paths. Changes to the underlying setup invalidate confirmation. Use Reload settings before trying again.
- **Install** shows the exact command first and runs it only when you press Run this command. It is always user scope: `npm cache add <package>` for npx servers, `uv tool install <package>` for uvx servers, `docker pull <image>` for Docker, and the catalog's own command for the two programs installed with uv or pip. Never `-g`, never elevated.
- **Test** shows the command, starts the server on confirmation, requests the tool list over MCP and stops the server. The first start may download dependencies. Search reported names or descriptions, inspect inputs, filter by local approval policy and check exceptions whose tools were absent. Treat descriptions and hints as server claims. Starting a server can execute its code before any tools are called. Anvil hides server diagnostics when private settings are present.
- **Use them in your apps** generates the MCP config for LM Studio, Claude Code, OpenCode, Continue, Cline and Zed from the enabled servers. Save merges JSON into the existing file and keeps the old one as `.anvil-backup`, exactly like the Integrations page (the same block also appears under a tool's setup there). Custom environment values and supplied service URLs follow the same export rule as API keys. Private values are left out unless you include them. Claude Code gets `${NAME}`, OpenCode `{env:NAME}`, Continue `${{ secrets.NAME }}`, the others a `<your NAME>` placeholder. On Windows, npx servers are written as `cmd /c npx ...`.
- **Skills**: Markdown files in `<Anvil home>/skills/` (front matter `name`, `description`, `tools`; `a|b` means either server), seeded once with six built-ins: research a topic with sources, summarize a folder, compare models from the hub, explain recent repo changes, answer from current library docs, keep notes in memory. Edit them in any editor; a file that does not parse is listed and skipped.
- **Try it** checks configured engines on request and lists loaded chat models. Select servers explicitly or use Select local readers for read-only local catalog entries without exceptions, configured environment variables or extra arguments. Review commands and the step limit. Every MCP call asks by default. Off-device models require a separate acknowledgement. Closing the page requests cancellation of a running tryout.

![Testing a server](screenshots/tools-test-light.png)

### Chat

Chat settings has a **Tools** card: turn tools on for that chat, tick which enabled servers it may call and optionally pick a skill (its prompt is added to the system prompt and its servers are started too). Replies then go through the tool loop instead of a plain stream; each tool call shows inline in the reply with its arguments, its result and, when it needs approval, Allow and Deny. Returning to Chat refreshes server permissions and skills. The calls are saved with the message (`tool_calls`). Anvil asks the engine whether the model calls tools (LM Studio's `capabilities`, Ollama's `/api/show`, llama-server's `chat_template_caps`) and says so plainly when it does not, or when it cannot tell.

![A chat with tools: one call ran on its own, the web fetch waits for Allow](screenshots/chat-tools-light.png)

### Token efficiency: tool loadout and skills on demand

Every tool description is read again on every step, and small models pick tools worse as the list grows (Llama 3.1 8B failed a benchmark with 46 tools and passed with 19). Two switches in the chat's Tools card, both on by default:

- **Send only the tools each step needs**: with more than 12 tools whose full descriptions would take more than a quarter of the model's context (or 8,000 tokens when the context is unknown), the first step carries the 5 whose names and descriptions share the most words with your message in full, plus one tool of Anvil's own, `anvil__find_tools`, whose description lists every other tool by name and first sentence. Calling it with names loads those tools for the next steps. A tool the model calls by name without loading it still runs, and stays loaded. Below that, every tool is sent as before: loading a tool costs a round trip, and each change to the tool list makes the engine read the prompt again. On L's Mac (Qwen3.5-9B and Qwen3.8-27B on llama.cpp b12359, 40 tools of about 2,400 tokens in a 16K context) the loadout cut tool tokens per step by 73% at the same accuracy but made tasks about twice as slow, so it is kept for tool lists that crowd the context.
- **Load other skills when needed**: the skills this chat's servers can carry out (other than the one picked, which still goes into the system prompt) are offered through `anvil__use_skill`, which lists each skill's name and one line. The skill's steps reach the model as that call's result, only when it asks.

Anvil's own two tools never ask for approval (they only change what the model sees) and show inline like any call. The status line says how many tools went in full and how many tokens of descriptions that saved, and each reply's context line shows the saving. Code: `crates/anvil-core/src/tools/loadout.rs`.

### The tool loop and its safety rules

`crates/anvil-core/src/tools/agent.rs`: send the conversation with the tools (OpenAI `tools`, named `<server>__<tool>`, their input schemas compacted by `compact_schema`: no `$schema`, `$id`, `$comment`, `examples` or display `title`, which cost tokens and tell the model nothing), run the calls the model asks for through MCP, feed each result back as a `tool` message (cut at 16,000 characters), repeat until the model answers without a tool call or 8 steps (Chat's limit is per chat). Arguments that are not valid JSON, unknown tool names and tool errors go back to the model as text; nothing is retried silently.

- For a local model, a call can run automatically if you listed it under Run without asking. Local catalog servers that do not run code can also skip approval for read-only tools (their `readOnlyHint`, or a `read` server whose tool does not say it writes). Explicit destructive or external-access hints require approval unless covered by a named exception.
- For a model on another machine, a cloud-tagged model or a model the engine marks as remote, every MCP call waits for Allow, including named exceptions. This applies even through a local gateway. Ten minutes without an answer is a Deny.
- Every call is shown, also the automatic ones, with its result.
- Filesystem servers get only the folders you allowed (a whole drive is refused), passed as their arguments.
- Stop denies waiting calls and prevents the next step. A tryout closes its servers. Chat can reuse its own servers while the chat is active.
- The engine's stored API key (Engines page) is sent by Rust; the UI never sees it.

### Using ToolCalls elsewhere

`src/components/tools/ToolCalls.tsx` renders a run's `LoopEvent` list (`toolsApi.onEvent`). `useToolRun()` (`src/components/tools/useToolRun.ts`) wraps one run: `start(request)`, `events`, `status`, `done`, `decide(callId, allow)`, `stop()`. Render `<ToolCalls events={run.events} onDecide={run.running ? run.decide : undefined} live={run.running} />`. Chat routes the same events itself because it also stores them with the message.

### Code

- `crates/anvil-core/src/tools/`: `catalog` (this catalog, install commands), `config` (`tools.json`), `access` (permissions and draft review), `clients` (config files per app), `mcp` (stdio client on the official Rust SDK [`rmcp`](https://crates.io/crates/rmcp) 3.12, which builds on the GNU toolchain), `agent` (the loop, approval policy, tool support probe), `skills`.
- `src-tauri/src/tools_run.rs`: the commands and the `tools://event` / `tools://done` events.
- UI: `src/pages/Tools.tsx`, `src/components/tools/`, the Tools card in `src/components/chat/ChatSettingsPanel.tsx`.
- Tests: unit tests in each module (a scripted MCP server checks both the 2026-07-28 and the legacy handshake, pagination, calls and the loop). `cargo test -p anvil-core --test mcp_real -- --ignored` starts real servers (time, everything, filesystem, fetch) and runs the loop against the filesystem server; on the reference PC all four answered over MCP 2026-07-28 and listed their tools in 1 to 4 seconds.

## Privacy key

| Network | Meaning |
|---|---|
| `local` | Nothing leaves the PC. |
| `internet` | Reaches the web sites or hosts the agent asks for, directly from your PC. No vendor sits in between. |
| `cloud` | Sends queries or data to a vendor's service (often with an API key). |

Risk is the strongest thing a server's tools can do: `read` (local reads), `write` (writes files or state), `execute` (runs code), `browse` (fetches the web or drives a browser).

## Web search and fetch

| Server | What it enables | Runtime | Network | API key | License | Sources |
|---|---|---|---|---|---|---|
| SearXNG Search | Search through your own SearXNG and read pages. Needs SearXNG with the `json` format enabled. | npx | internet | no | MIT | [repo](https://github.com/ihor-sokoliuk/mcp-searxng), [config](https://raw.githubusercontent.com/ihor-sokoliuk/mcp-searxng/main/CONFIGURATION.md), [SearXNG Docker](https://docs.searxng.org/admin/installation-docker.html), [formats](https://docs.searxng.org/admin/settings/settings_search.html) |
| Fetch | Download a page and read it as Markdown. Honours robots.txt by default. | uvx | internet | no | MIT | [README](https://github.com/modelcontextprotocol/servers/tree/main/src/fetch) |
| DuckDuckGo Search | Search DuckDuckGo and fetch results, rate limited. | uvx | cloud | no | MIT | [repo](https://github.com/nickclyde/duckduckgo-mcp-server), [PyPI](https://pypi.org/project/duckduckgo-mcp-server/) |
| Brave Search | Web, news, image, video and local search via Brave's API. | npx | cloud | yes | MIT | [repo](https://github.com/brave/brave-search-mcp-server) |
| Tavily | Search, extract, map and crawl via Tavily's API. | npx | cloud | yes | MIT | [repo](https://github.com/tavily-ai/tavily-mcp) |

## Browser automation

| Server | What it enables | Runtime | Network | API key | License | Sources |
|---|---|---|---|---|---|---|
| Playwright | Drive a real browser: navigate, click, type, read snapshots. Headed by default. | npx | internet | no | Apache-2.0 | [repo](https://github.com/microsoft/playwright-mcp) |
| Chrome DevTools | Control and inspect a live Chrome, including console, network and performance. Sends usage statistics to Google unless `--no-usage-statistics`. | npx | cloud | no | Apache-2.0 | [repo](https://github.com/ChromeDevTools/chrome-devtools-mcp) |

## Files and documents

| Server | What it enables | Runtime | Network | API key | License | Sources |
|---|---|---|---|---|---|---|
| Filesystem | Read, search, write and move files in allowed folders. | npx | local | no | MIT | [README](https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem) |
| MarkItDown | Convert a file, URL or data URI to Markdown. Install with `pip install markitdown-mcp` (pre-release). | binary | internet | no | MIT | [README](https://github.com/microsoft/markitdown/tree/main/packages/markitdown-mcp), [PyPI](https://pypi.org/project/markitdown-mcp/), [LICENSE](https://raw.githubusercontent.com/microsoft/markitdown/main/LICENSE) |

## Git and GitHub

| Server | What it enables | Runtime | Network | API key | License | Sources |
|---|---|---|---|---|---|---|
| Git | Status, diff, log, plus add, commit, branch, checkout, merge, limited to one repository. | uvx | local | no | MIT | [README](https://github.com/modelcontextprotocol/servers/tree/main/src/git) |
| GitHub | Repositories, issues, pull requests and users through the GitHub API. `GITHUB_READ_ONLY=1` for read tools only. | docker | cloud | yes (PAT) | MIT | [repo](https://github.com/github/github-mcp-server) |

## Memory and knowledge

| Server | What it enables | Runtime | Network | API key | License | Sources |
|---|---|---|---|---|---|---|
| Memory | A persistent knowledge graph in a local JSON Lines file. | npx | local | no | MIT | [README](https://github.com/modelcontextprotocol/servers/tree/main/src/memory) |
| Qdrant | Store notes and find them by meaning, with an embedded local store or a Qdrant server. | uvx | local | no | Apache-2.0 | [repo](https://github.com/qdrant/mcp-server-qdrant) |
| Sequential Thinking | A structured scratchpad for numbered, revisable reasoning steps. | npx | local | no | MIT | [README](https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking) |

## Databases

| Server | What it enables | Runtime | Network | API key | License | Sources |
|---|---|---|---|---|---|---|
| SQLite | Explore and query a SQLite file; `sqlite_execute` runs any SQL, including writes. | uvx | local | no | Apache-2.0 | [repo](https://github.com/panasenco/mcp-sqlite), [archived reference](https://github.com/modelcontextprotocol/servers-archived) |
| DuckDB (MotherDuck server) | Analytical SQL on an in-memory or local DuckDB database. | uvx | local | no | MIT | [repo](https://github.com/motherduckdb/mcp-server-motherduck) |
| Postgres MCP Pro | Schema, SQL, explain plans, index and health advice; restricted mode is read-only. | uvx | local | no (URI holds the password) | MIT | [repo](https://github.com/crystaldba/postgres-mcp) |

## Documentation lookup

| Server | What it enables | Runtime | Network | API key | License | Sources |
|---|---|---|---|---|---|---|
| Context7 | Current docs and examples for a named library. A free key raises rate limits. | npx | cloud | optional | MIT | [repo](https://github.com/upstash/context7), [clients](https://context7.com/docs/resources/all-clients.md), [developer guide](https://context7.com/docs/resources/developer) |

No maintained, fully local documentation server was verified for this catalog.

## Code execution

Both servers below run on the host and execute the model's code inside containers, so Docker (or Podman) must be running.

| Server | What it enables | Runtime | Network | API key | License | Sources |
|---|---|---|---|---|---|---|
| Node.js Code Sandbox | JavaScript and shell commands in disposable Docker containers with CPU and memory limits. | npx | internet | no | MIT | [repo](https://github.com/alfonsograziano/node-code-sandbox-mcp) |
| LLM Sandbox | Python, JavaScript, Java, C++, Go, R and Ruby in Docker, Podman or Kubernetes. Install with `pip install 'llm-sandbox[mcp-docker]'`. | binary | local | no | MIT | [repo](https://github.com/vndee/llm-sandbox) |

## Time and utilities

| Server | What it enables | Runtime | Network | API key | License | Sources |
|---|---|---|---|---|---|---|
| Time | Current time in any IANA zone and conversions. | uvx | local | no | MIT | [README](https://github.com/modelcontextprotocol/servers/tree/main/src/time) |
| Everything (test server) | Exercises every protocol feature, for checking a client. | npx | local | no | MIT | [README](https://github.com/modelcontextprotocol/servers/tree/main/src/everything) |

Notes on licenses: each reference server's README states MIT, while the `modelcontextprotocol/servers` repository says new contributions are Apache-2.0 with existing code under MIT ([repo](https://github.com/modelcontextprotocol/servers)).

Left out on purpose: the reference SQLite, PostgreSQL, GitHub, Puppeteer and Brave Search servers, which were archived on May 29, 2025 and are "no longer maintained" ([servers-archived](https://github.com/modelcontextprotocol/servers-archived)); and Pydantic's mcp-run-python, archived on January 30, 2026 because the maintainers found "no safe way to run Python within pyodide" ([repo](https://github.com/pydantic/mcp-run-python)).

## Client config formats

### LM Studio

Source: [lmstudio.ai/docs/app/mcp](https://lmstudio.ai/docs/app/mcp), [lmstudio.ai/docs/app/plugins/mcp](https://lmstudio.ai/docs/app/plugins/mcp).

- Supported from LM Studio 0.3.17 (b10). Open the file in the app: Program tab, then Install, then Edit mcp.json.
- Top-level key `mcpServers`; LM Studio "follows Cursor's `mcp.json` notation".
- The current docs do not print a disk path. An older docs line quoted in [issue #1371](https://github.com/lmstudio-ai/lmstudio-bug-tracker/issues/1371) says `~/.lmstudio/mcp.json` on macOS and Linux; that issue (open, LM Studio 0.3.33) reports the file at `~/.cache/lm-studio/mcp.json` on macOS instead. On Windows the corresponding location is unverified.
- The docs show only a remote example; a stdio entry uses Cursor's `command`, `args`, `env` fields.

```json
{
  "mcpServers": {
    "fetch": { "command": "uvx", "args": ["mcp-server-fetch"], "env": {} },
    "hf-mcp-server": {
      "url": "https://huggingface.co/mcp",
      "headers": { "Authorization": "Bearer <YOUR_HF_TOKEN>" }
    }
  }
}
```

### Claude Code

Source: [code.claude.com/docs/en/mcp](https://code.claude.com/docs/en/mcp).

- Scopes: `local` (default) and `user` are stored in `~/.claude.json`; `project` is `.mcp.json` at the project root. Local-scope entries sit under `projects["<project path>"].mcpServers`. The page does not name the key used for user scope, so write it with the CLI rather than by hand.
- CLI: `claude mcp add [options] <name> -- <command> [args...]`, for example `claude mcp add --scope user --transport stdio --env KEY=value fetch -- uvx mcp-server-fetch`. Everything after `--` goes to the server untouched. Put another option between `--env` and the name.
- JSON form: `claude mcp add-json <name> '<json>'` (pass the object inside `mcpServers`), with `--scope user` for user scope.
- `type` for stdio is `"stdio"`; an entry with no `type` is treated as stdio.
- Env expansion in `command`, `args`, `env`, `url` and `headers`: `${VAR}` and `${VAR:-default}`.

```json
{
  "mcpServers": {
    "local-weather": {
      "type": "stdio",
      "command": "/path/to/weather-cli",
      "args": ["--api-key", "abc123"],
      "env": { "CACHE_DIR": "/tmp" }
    }
  }
}
```

### OpenCode

Source: [opencode.ai/docs/mcp-servers](https://opencode.ai/docs/mcp-servers/), [opencode.ai/docs/config](https://opencode.ai/docs/config/).

- Global config: `~/.config/opencode/opencode.json` (or `.jsonc`). Project config: `opencode.json(c)` in the project or its `.opencode/` folder.
- Current shape is `mcp.servers.<name>`; the docs say "V2 does not place server names directly under `mcp`" and to use `disabled`, not `enabled`.
- Local fields: `type: "local"`, `command` (array: program then args), `cwd`, `environment`, `disabled`, `codemode`, `timeout`, `protocol` (`auto`, `legacy`, `2026-07-28`), `pool`. Remote: `type: "remote"`, `url`, `headers`, `oauth`, plus the shared fields.
- Env substitution is `{env:NAME}`; `$NAME` is not expanded.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "everything": {
        "type": "local",
        "command": ["npx", "-y", "@modelcontextprotocol/server-everything"],
        "environment": { "MCP_API_KEY": "{env:MCP_API_KEY}" },
        "disabled": false
      }
    }
  }
}
```

### Continue

Source: [docs.continue.dev/customize/deep-dives/mcp](https://docs.continue.dev/customize/deep-dives/mcp), [docs.continue.dev/reference](https://docs.continue.dev/reference), [configuration](https://docs.continue.dev/customize/deep-dives/configuration).

- Global config: `~/.continue/config.yaml` (Windows `%USERPROFILE%\.continue\config.yaml`).
- `mcpServers` is a list; fields `name` (required), `command` (required), `args`, `env`, `cwd`, `requestOptions`, `connectionTimeout`; the MCP page also shows `type` (`stdio`, `sse`, `streamable-http`) and `url`.
- Standalone blocks: `.continue/mcpServers/*.yaml` need `name`, `version`, `schema`. JSON configs from Claude, Cursor or Cline can be dropped into `.continue/mcpServers/` as-is.
- Secrets: `${{ secrets.NAME }}`. MCP "can only be used in the agent mode".

```yaml
name: Fetch
version: 0.0.1
schema: v1
mcpServers:
  - name: fetch
    command: uvx
    args:
      - mcp-server-fetch
    env:
      PYTHONIOENCODING: utf-8
```

### Cline

Source: [docs.cline.bot/mcp/configuring-mcp-servers](https://docs.cline.bot/mcp/configuring-mcp-servers), [cline discussion #15546](https://github.com/cline/cline/discussions/15546).

- VS Code extension: `<VS Code User>/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json`. That is `%APPDATA%\Code\User\globalStorage\...` on Windows, `~/Library/Application Support/Code/User/globalStorage/...` on macOS and `~/.config/Code/User/globalStorage/...` on Linux (standard VS Code user folders; the Cline docs give only the generic form).
- Cline CLI: `~/.cline/data/settings/cline_mcp_settings.json`, overridable with `CLINE_MCP_SETTINGS_PATH`.
- Remote entries use `type: "streamableHttp"` (omitting `type` means legacy `sse`).

```json
{
  "mcpServers": {
    "local": {
      "command": "node",
      "args": ["/path/to/server.js"],
      "env": { "API_KEY": "..." },
      "disabled": false,
      "autoApprove": []
    },
    "remote": {
      "type": "streamableHttp",
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer ..." },
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

### Zed

Source: [zed.dev/docs/ai/mcp](https://zed.dev/docs/ai/mcp), [all settings](https://zed.dev/docs/reference/all-settings), [external agents](https://zed.dev/docs/ai/external-agents).

- Key `context_servers` in `settings.json` (`~/.config/zed/settings.json` on macOS and Linux; open it with `zed: open settings file` on any OS).
- Local servers use flat `command`, `args`, `env`; there is no `source: "custom"` field and no nested command object. Remote servers use `url` and optional `headers`. `"enabled": false` turns one off.
- Tool approval: `agent.tool_permissions.default` (`confirm` by default, `allow`, `deny`), per tool as `mcp:<server>:<tool>` (Zed 0.224.0 and later).

```json
{
  "context_servers": {
    "local-mcp-server": { "command": "some-command", "args": ["arg-1", "arg-2"], "env": {} },
    "remote-mcp-server": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer <token>" } }
  }
}
```

### Protocol facts the Tools page relies on

- Current version: `2026-07-28` (`LATEST_PROTOCOL_VERSION` in [schema.ts](https://raw.githubusercontent.com/modelcontextprotocol/specification/main/schema/2026-07-28/schema.ts)).
- stdio ([spec](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio.md)): one JSON-RPC message per line, messages "MUST NOT contain embedded newlines", stdout carries only MCP messages, stderr is for logs and does not imply an error. Shutdown: close stdin, wait, then terminate (on Windows `TerminateProcess` or Job Objects).
- 2026-07-28 is stateless: there is no `initialize` handshake. Every request carries `_meta` with `io.modelcontextprotocol/protocolVersion` and `io.modelcontextprotocol/clientCapabilities` (required) and `io.modelcontextprotocol/clientInfo` (recommended). `server/discover` returns `supportedVersions`, `capabilities`, `instructions` and `_meta["io.modelcontextprotocol/serverInfo"]` ([basic](https://modelcontextprotocol.io/specification/2026-07-28/basic.md), [discover](https://modelcontextprotocol.io/specification/2026-07-28/server/discover)).
- Legacy servers (2025-11-25 and earlier) still need `initialize` (params `protocolVersion`, `capabilities`, `clientInfo`; result `protocolVersion`, `capabilities`, `serverInfo`, optional `instructions`), then the notification `{"jsonrpc":"2.0","method":"notifications/initialized"}` ([2025-11-25 lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)). A client that speaks both should probe stdio servers with `server/discover` and fall back to `initialize` on any non-modern error or timeout ([versioning](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning.md)).
- `tools/list` is paginated: send `params.cursor`, read `result.nextCursor` until absent. `tools/call` returns `content` (array of text, image, audio, resource_link, resource), optional `structuredContent`, and `isError` (default false); 2026-07-28 results also carry `resultType` ([tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools.md)).
- Tool annotations are untrusted hints: `readOnlyHint` (default false), `destructiveHint` (default true, meaningful only when not read-only), `idempotentHint` (default false), `openWorldHint` (default true) ([schema.ts](https://raw.githubusercontent.com/modelcontextprotocol/specification/main/schema/2026-07-28/schema.ts)).

Checked: 2026-11-30.
