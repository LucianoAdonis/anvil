# What Anvil changes on your PC

Anvil keeps benchmark files in its data folder and interface preferences in the app’s web view. The app has no telemetry or Anvil account. External services can see connection details such as your IP address. Review the automatic and optional requests below. The same lists are in the app under Settings, About, "What Anvil changes on your PC", with the size of each folder.

If anything here disagrees with what the app does, that is a bug: please open an issue.

## Promises

- **No telemetry, no analytics, no account.** There is no tracking code in the app.
- **Community sharing is opt-in.** Turn it on in Settings and press Share to send a result to the [community list](COMMUNITY.md).
- **Community writes** request a [single-use ticket](COMMUNITY.md#community-write-tickets-in-v0150) using a hash of the request before submitting or withdrawing a result, creating a short link or deleting one. The private install ID is hidden in the preview and used to check ownership. Keep this ID private and use a trusted server.
- **Performance cards** are created locally. The link and the image’s QR code contain the selected figures and any name or labels you enter. Anyone with a copy can read, change or forward them. Opening the link contacts the Anvil website. The card data follows the # in the address and is read by the page in your browser. Review both sides before sharing. **Get a short link** is a separate button: it stores what the card shows on the community server, public to anyone with the link, until you press Delete ([COMMUNITY.md](COMMUNITY.md#card-links)).
- **Official sources only.** Engines and models download from their own GitHub releases, Hugging Face, winget or Homebrew. Anvil never bundles or mirrors them.
- **You see commands first.** Installers show the exact command before they run. Profiles show the exact engine command line (Profiles, Show advanced options) before you press Start.
- **No silent elevation.** Anvil never asks for administrator rights on its own. An installer you start (winget, for example) may ask, and you will see its prompt.
- **Chat history is stored locally.** The engine you pick receives your messages, attachments and memories. A remote engine, proxy or online tool can send content off this computer. Links in replies open in your browser only when you click them, and images named in a reply are never loaded. A PDF or Office file you attach is read inside Anvil, and only its text goes to the engine. A folder you ask about is only read, never changed; files that usually hold keys or passwords are skipped, and the parts that fit your question go to the engine with it ([what is read](CHAT.md#what-it-does)). Chats are saved in the Anvil home, nowhere else ([CHAT.md](CHAT.md)).
- **Engines stay yours.** Anvil reads engine folders to find models. It changes them only when you press a button that says so (see "Outside that folder" below).

## Files Anvil writes

Everything lives in one folder, the Anvil home:

| Where | When |
|---|---|
| `~/Anvil` (for example `C:\Users\you\Anvil`) | By default |
| Any folder you choose | When the `ANVIL_HOME` environment variable is set |
| `AnvilData` next to the Anvil program | Portable mode: when an empty file named `portable.flag` sits next to the program |

`ANVIL_HOME` wins over portable mode, and portable mode wins over the default.

Inside it:

| Path | What it is | Yours? |
|---|---|---|
| `settings.json` | Your settings | yes |
| `profiles/*.toml` | Engine profiles, one plain TOML file each | yes |
| `results/*.json` | Benchmark results (`anvil-result/1`) | yes |
| `capabilities/` | Saved history of measured engine capabilities | yes |
| `models/` | The model library: GGUF files you downloaded through Anvil | yes |
| `engines/` | Engines Anvil installed itself (llama.cpp builds side by side, the Strata installer) | cache |
| `logs/` | `anvil.log` (rotated at 5 MB), crash notes, the console of engines Anvil started | cache |
| `hub/` | Cached model lists for Discover and the latest valid news and engine feed (`feed-v1.json`) | cache |
| `exports/` | Files you exported in Settings, Backup and transfer, and chats or memories you exported from Chat | yes |
| `downloads.json` | The download queue, so downloads resume after a restart | cache |
| `card-links.json` | The cards you put online behind a short link, so you can delete them | yes |
| `hashes.json` | SHA-256 checksums of model files, so they are hashed once | cache |
| `tools.json` | MCP servers you set up on the Tools page: enabled or not, environment variables (API keys you type are stored here in plain text, shown masked), allowed folders, tools that run without asking | yes |
| `skills/*.md` | Skills: reusable prompts and the tools they need, plain Markdown | yes |
| `storage-speed.json` | Drive speed test results | cache |
| `endpoint-keys.json` | Which server addresses have an API key, and where it is stored (no keys) | yes |
| `endpoint-keys.secret.json` | Linux only, or when the OS credential store fails: API keys, owner-only (0600) | yes |
| `chats/` | Chat conversations, one JSON file each, plus folders and memories (`_library.json`) | yes |

"Cache" means Anvil rebuilds it when it is missing.

**API keys for engine servers.** When a server needs a key (LM Studio with authentication on,
vLLM `--api-key`, LocalAI, TabbyAPI, llama-server `--api-key`), set it on the engine card (More
actions, API key for this server). On Windows it goes to Credential Manager and on macOS to the
Keychain (service `anvil`, account = the server address). Anvil sends it only to that address, as
a bearer token, for detection, chat, benchmarks and capability probes. It never goes into
`settings.json`, logs, results, exported bundles or integration files: those get
`PASTE-YOUR-<ENGINE>-API-KEY` and a note instead.

**Hugging Face token.** Only when you sign in (Settings, Downloads), for models whose license you
accepted on huggingface.co. It is checked with Hugging Face, stored like the API keys above, and
sent only to `huggingface.co`, with downloads. Search and file lists stay signed out, and the
servers Hugging Face redirects downloads to do not get it.

**Engine status.** To tell an open window from an app left in the tray or a headless service
(LM Studio's `llmster`), Anvil lists running processes and, on Windows, which of them own a visible
window. It reads names only and keeps nothing. It never runs `lms` to check status, because
`lms` can start LM Studio's service.

### Files and settings outside that folder

- **Hard links in LM Studio's model folder**, when you press Add to LM Studio or link duplicates. A hard link is a second name for the same file, not a copy. Deleting it never deletes Anvil's copy.
- **Engine model folders you adopt**, when you choose "move and link back". Anvil shows the plan and asks first.
- **Config files of coding tools** (Integrations page), after you review the file and confirm the write. Check the destination and backup location before saving. Included credentials and previous versions can remain readable on disk.
- **MCP settings of other apps** can be written from Tools and Integrations after file review and confirmation. Review any backup location. Environment secrets are excluded by default. Arguments and custom commands can contain sensitive text, so review the generated file before sharing.
- **npm's cache, uv's tools, Docker images**, when you press Install on a tool and confirm the command shown (user scope only).
- **An LLM app you connect to Anvil** ([MCP-SERVER.md](MCP-SERVER.md)), only when you add it to that app. Its model then sees your hardware, running engines, busy programs, model file names, profiles and results, and a hosted model sends them to its provider. Folder paths, commands, environment variables and keys are left out.
- **A hosted model you test** (quality or code check with a hosted endpoint) receives the test questions or the ten test projects, its own earlier replies and the API key you typed, and nothing from your files. A code check asks first, because the provider charges your account ([how the cost and limit work](BENCHMARKS.md#code-check)).
- **MCP servers** run with your user permissions. Catalog descriptions, folder grants and custom network labels are not an operating system sandbox. A local model can use eligible local reads and named exceptions without a prompt. A named exception can include a tool that writes, executes code or sends data. Review these in **Tools → Review saved access**. Anvil asks for every call when it detects a remote model. A proxy can hide the true destination.
- **A temporary test file on a drive**, when you run a write speed test on the Hardware page. It is deleted afterwards, whatever happens.
- **Programs installed by winget or Homebrew**, when you install Ollama or LM Studio.
- **The web view's own data.** Like any desktop app built on a web view, the window keeps a small cache: on Windows under `%LOCALAPPDATA%\io.github.lucianoadonis.anvil`, on macOS under `~/Library` with the same identifier. It holds window state, feed preferences, history pins, [change plans](CHANGE-PLANS.md), numeric targets, palette favorites, display and Community preferences, Discover requirements and chat archive, branch and bookmark references. Run IDs can contain model names. These items live outside the settings and profiles transfer file. Clearing the web view can erase them and reset Community reading to manual.

## Network calls

**Before connecting.** On a new installation, turn off automatic GitHub checks in the welcome guide before choosing your experience level or skipping the guide. Checks are enabled by default. After setup use **Settings → Privacy and updates** and save the change. You can still check manually. A failed settings read skips that automatic check. The switch does not cancel a request already underway.

**Upgrading.** Your saved update setting and explicit Community reading preference carry forward. With no saved reading preference, v0.13.0 waits for **Fetch shared results**. Choose **Bundled reports only** to keep the Community page offline. Clear remote servers in Settings if you do not want Anvil to probe them.

**Windows setup.** Interactive installers display the [privacy notice and MIT license](licensing/INSTALLATION.txt). Silent installation can skip it. Windows setup may download WebView2 from Microsoft if it is missing. On first run the guide offers the same choice of update behavior after an interactive or silent install.

**Service policies.** See [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) for updates, releases and repository requests, [Hugging Face](https://huggingface.co/privacy) for model services, [Convex](https://www.convex.dev/legal/privacy) for the default Community backend and [Microsoft](https://www.microsoft.com/en-us/privacy/privacystatement) for Windows and WebView2. Your OS, runtime, package managers, custom servers, models and tools can have separate network activity and policies. Check the provider before giving it data. Anvil does not contact Zenodo or ORCID to run a benchmark. Opening a citation link uses your browser.

| Where | When | What is sent |
|---|---|---|
| `127.0.0.1` | Always: finding engines on the ports in Settings, and talking to them | Requests to your own engines; nothing leaves the PC |
| Servers you list in Settings | Automatic status checks after adding an endpoint, and requests when you use it | Probes, configured credentials and the requests you make. A selected chat engine can receive messages, memories, images, document text, folder excerpts and tool results |
| `huggingface.co` | On sign-in, search, model lookup or download | Search text and file requests. Sign-in verifies your token. Authenticated downloads send it to Hugging Face |
| `github.com`, `api.github.com` | Automatic engine checks at startup, every six hours and on Engines or Dashboard when enabled. Also on manual checks, version lookups, installs and updates | Public release and file requests. If set, `GITHUB_TOKEN` or `GH_TOKEN` is used for GitHub API requests. Anvil does not store it |
| `github.com/LucianoAdonis/anvil` | When enabled at startup and every six hours, or when you check manually | Requests for `latest.json` and a background download of an available app update. Anvil verifies the package signature before installing |
| Your hosted benchmark provider | When you run a hosted quality or code test | Test prompts or code projects, prior replies and the provider API key. Charges may apply |
| `raw.githubusercontent.com` | Only when you press Refresh in Discover | A request for the public model lists |
| `anvil.neorgon.org` (`anvil.neorgon.com` through v0.13.1) | Only when you press **Refresh feed** on Home or Engines | A request for the public [editorial feed](FEED.md) and its previous HTTP ETag if available. Language, hardware, settings and hidden entries stay local. Clicking an article or repository opens it separately in your browser. |
| The community endpoint (default Convex) | Only on request by default. Automatic mode queries when opened or filtered. Bundled mode reads local reports. Publishing requires enabling sharing and choosing Share | Reads send the displayed server filters. [Published results](COMMUNITY.md) include model, engine, suite, thinking, measurements, hardware and a random install ID hashed by the default server. Typed model filters stay local |
| Community card links | When you request a [short link](COMMUNITY.md#card-links), open it or delete it | The service stores the rendered card, its displayed fields, time and an install ID hash. Anyone with the link can see the card until deletion |
| winget, Homebrew | Only when you install Ollama or LM Studio, after Anvil shows the command | Whatever that installer sends |
| npm registry, PyPI, Docker registries | When you press Install or Test on a tool, or a chat starts one, the first time: npx, uvx or docker fetch the package | Requests for that package |
| Whatever an MCP server reaches | Only for servers you enable and use: each catalog entry says `local`, `internet` (the sites the agent asks for) or `cloud` (a vendor's API, such as Brave, Tavily, Context7, GitHub) | What the tool call contains, for example a search query or a URL ([TOOLS.md](TOOLS.md)) |

Updates are signed: the app checks the signature against the public key built into it before installing, and never installs without your click.

For offline work, use installed engines and models on this computer. Disable automatic checks, remove remote servers, select bundled reports and leave online tools off.

## Remove Anvil completely

1. Stop any engine Anvil started (Engines page), then quit Anvil. With "Keep engines running after Anvil closes" on, quitting alone leaves them running.
2. Uninstall it: Windows Settings, Apps, Anvil. On macOS, drag Anvil out of Applications.
3. Delete the Anvil home (`~/Anvil`, your `ANVIL_HOME`, or `AnvilData` next to a portable copy). Move `models/` somewhere else first if you want to keep your models.
4. Optional: uninstall engines you installed through Anvil (winget or Homebrew, as usual for your system), delete hard links Anvil made in LM Studio's model folder, and delete `.anvil-backup` files next to tool configs.

## Moving to another PC

Settings, Backup and transfer exports your profiles and settings to one JSON or TOML file under `exports/`. Importing shows what would change before anything does. Two things never travel: your install id, and your sharing choice (sharing, the community server and the first-run state always stay as set on the PC you import into).

## Reporting a problem

Security issues: see [SECURITY.md](../SECURITY.md). Everything else: GitHub issues.
