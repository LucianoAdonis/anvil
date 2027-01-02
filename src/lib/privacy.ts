import { msg } from "./i18n";
// Every network call Anvil makes and every place outside its home it can write, for Settings >
// About and docs/PRIVACY-AND-SAFETY.md (keep the two in step).

export interface NetworkCall {
  host: string;
  when: string;
  sends: string;
}

export const NETWORK_CALLS: NetworkCall[] = [
  { host: "127.0.0.1 (your own PC)", when: msg("Always: finding engines on the ports in Settings, and talking to them."), sends: msg("Requests to your own engines. Nothing leaves the PC.") },
  { host: msg("Servers you list in Settings"), when: msg("Only if you add extra servers."), sends: msg("Status checks and, when used, requests to that server. Chat can include messages, memories, images, document text, folder excerpts and tool results.") },
  { host: "huggingface.co", when: msg("When you sign in, search, open or download a model."), sends: msg("Search text and file requests. Signing in sends a token to Hugging Face for verification and authenticated downloads.") },
  { host: "github.com, api.github.com", when: msg("When installing, updating or viewing engine versions. Automatic checks also run at startup, every 6 hours and on Engines or Dashboard unless disabled."), sends: msg("Public release and file requests. If set, GITHUB_TOKEN or GH_TOKEN accompanies requests to api.github.com.") },
  { host: "github.com/LucianoAdonis/anvil", when: msg("At startup and every 6 hours if enabled, or when you check for Anvil updates."), sends: msg("A request for latest.json and, when available, an update download. Anvil verifies the package signature before installation.") },
  { host: "raw.githubusercontent.com", when: msg("Only when you press Refresh in Discover."), sends: msg("A request for the public model lists (data/models.json, data/specialized.json) as of the newest Anvil release; github.com is asked which release that is.") },
  { host: "anvil.neorgon.org", when: msg("Only when you press Refresh feed on Home or Engines."), sends: msg("A request for the public news and engine feed and its previous ETag if available. Language, platform and hidden entries stay local. Links open in your browser on click.") },
  { host: msg("Community endpoint (Convex)"), when: msg("By default, only when you fetch results. Automatic mode requests results on opening or filtering. Bundled mode stays offline. Sharing requires a separate action."), sends: msg("Reads send the displayed filters. Sharing sends model, engine, test, thinking state, measurements, hardware and an install ID. Short links store card content separately. Publishing or removing either sends a request hash for a single-use ticket first.") },
  { host: msg("Official installers (winget, Homebrew)"), when: msg("Only when you install Ollama or LM Studio, after Anvil shows the command."), sends: msg("Whatever that installer sends; Anvil runs it as shown.") },
  { host: "npm registry, PyPI, Docker registries", when: msg("When you press Install or Test on a tool, or a chat starts one, the first time."), sends: msg("Requests for that tool's package at the version the catalog pins, by npx, uvx or docker.") },
  { host: msg("Hosted benchmark provider"), when: msg("When you test a hosted model. Your provider may charge for requests."), sends: msg("Test questions or code projects, earlier replies and your API key.") },
  { host: msg("What an MCP server reaches"), when: msg("Only for tools you enable and use. Each one is marked local, internet or cloud on the Tools page."), sends: msg("What the tool call holds, for example a search query or a URL. For a local model, named exceptions can allow network calls without a prompt. Review saved access in Tools.") },
  { host: msg("The model's endpoint, in a chat with tools"), when: msg("Every tool result goes back to the model that asked for it."), sends: msg("The result, for example the text of a file a tool read. Detected remote models require approval for every call. A proxy can hide where it sends requests.") },
];

export interface OutsideWrite {
  what: string;
  when: string;
}

/** Places outside the Anvil home that Anvil can change, each only on request. */
export const OUTSIDE_WRITES: OutsideWrite[] = [
  { what: msg("Hard links in LM Studio's model folder"), when: msg("When you press Add to LM Studio, or link duplicates. Deleting the link never deletes Anvil's copy.") },
  { what: msg("Engine model folders you adopt"), when: msg("When you adopt a folder with 'move and link back'; Anvil shows the plan and asks first.") },
  { what: msg("Config files of coding tools (Integrations)"), when: msg("After you review the destination and confirm the write. Check the backup path and any included credentials.") },
  { what: msg("MCP settings of other apps (Tools, Integrations)"), when: msg("After you review the configuration and confirm. Check the backup location. Environment secrets are excluded by default. Review arguments and custom commands for sensitive text.") },
  { what: "npm's cache, uv's tools, Docker images", when: msg("When you press Install on a tool and confirm the command shown. User scope only.") },
  { what: msg("A test file on a drive"), when: msg("When you run a write speed test on the Hardware page. It is deleted afterwards.") },
  { what: msg("Programs installed by winget or Homebrew"), when: msg("When you install Ollama or LM Studio. Uninstall them as usual for your system.") },
  { what: msg("WebView2 cache (Windows) or WebKit data (macOS)"), when: msg("Keeps preferences, feed choices, run pins, change plans, targets, favorites, Discover requirements and chat archive, branch and bookmark references. Run IDs may contain model names. These records are outside the settings transfer file.") },
];

export const NO_TELEMETRY = msg("Anvil has no telemetry, analytics or Anvil account. Online services can see your IP address. See the requests and controls below.");
