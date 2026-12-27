// Browser preview and fixture tests only. The production desktop uses integrations::target.
import type { ConfigReview, EnvironmentReport, GeneratedFile, Integration, IntegrationEndpoint, IntegrationTarget, ToolId } from "./api";

export function previewIntegrationTarget(ep: IntegrationEndpoint): IntegrationTarget {
  const address = ep.base_url.trim();
  const invalid = () => new Error("Use an HTTP or HTTPS server address with a host and a valid port.");
  let url: URL;
  try { url = new URL(address); } catch { throw invalid(); }
  if (!/^https?:\/\/[^/]/i.test(address) || /[\s\\]/.test(address) || url.port === "0") throw invalid();
  if (url.username || url.password || /[?#]/.test(address)) throw new Error("Remove credentials, query parameters and fragments from the address. Enter a key separately.");
  const authority = address.split("/")[2].toLowerCase();
  if (authority !== url.hostname && authority !== url.hostname + ":" + (url.port || (url.protocol === "https:" ? "443" : "80"))) throw invalid();
  if (/\/(?:chat\/completions|v1\/(?:models|messages|responses|v1))\/*$/.test(url.pathname) || /\/\.{1,2}(?:\/|$)/.test(address)) {
    throw new Error("Use the server root or its /v1 base. Remove the request path and relative segments.");
  }
  if (!ep.model.trim() || ep.model !== ep.model.trim() || ep.model.startsWith("-") || /[\p{Cc}\u2028-\u202e\u2066-\u2069]/u.test(ep.model)) {
    throw new Error("Enter a model ID without control characters, surrounding spaces or a leading dash.");
  }
  const ctx = ep.context ?? 32768;
  const max = ep.max_output ?? Math.min(8192, Math.floor(ctx / 2), Math.max(512, Math.floor(ctx / 4)));
  if (ctx < 512) throw new Error("Choose a context of at least 512 tokens.");
  if (max < 1 || max >= ctx) throw new Error("Reserve at least one output token and leave room for input in the selected context.");
  const root = address.replace(/\/+$/, "").replace(/\/v1$/, "").replace(/\/+$/, "");
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  const openai = root + "/v1";
  const docker = new URL(openai);
  if (loopback) docker.hostname = "host.docker.internal";
  return {
    root, openai, loopback, docker: docker.href, https: url.protocol === "https:",
    anthropic: ep.engine === "magnitude" && root.endsWith("/inference") ? root + "/anthropic" : root,
    anthropic_supported: !["openai", "tabbyapi", "gpt4all", "mlxlm", "msty"].includes(ep.engine),
    cloud_tag: /[:-]cloud$/i.test(ep.model),
    max_input: ctx - max, max_output: max,
  };
}

/** The browser has no disk access. Show an explicit read-only preview. */
export function previewConfig(path: string, file: GeneratedFile): [ConfigReview, GeneratedFile] {
  return [{
    path, action: "create", previous_bytes: null, proposed_bytes: new TextEncoder().encode(file.content).length, backup: null,
    changes: [], kept: 0, blocked: "Use the desktop app to inspect a real file and save changes.", revision: "preview",
  }, file];
}

const literal = (text: string) => "'" + text.split("'").join("'\\''") + "'";

/** Small, clearly labelled examples for the four tools in the browser fixture. */
export function previewClient(tool: ToolId, endpoint: IntegrationEndpoint, title: string): Integration {
  const t = previewIntegrationTarget(endpoint);
  const key = endpoint.api_key || "example-key";
  const env = tool === "claude-code" ? [
    { name: "ANTHROPIC_BASE_URL", value: t.anthropic },
    { name: "ANTHROPIC_MODEL", value: endpoint.model },
    { name: "ANTHROPIC_AUTH_TOKEN", value: key },
    { name: "CLAUDE_CODE_MAX_CONTEXT_TOKENS", value: String(endpoint.context ?? 32768) },
    { name: "CLAUDE_CODE_MAX_OUTPUT_TOKENS", value: String(t.max_output) },
  ] : [];
  const files: GeneratedFile[] = [];
  if (tool === "claude-code") {
    files.push({
      path_hint: ".claude/settings.local.json", language: "json", merge: true,
      content: JSON.stringify({ env: Object.fromEntries(env.map(x => [x.name, x.value])) }, null, 2),
    }, {
      path_hint: "bash / zsh", language: "bash", merge: false,
      content: env.map(x => "export " + x.name + "=" + literal(x.value)).join("\n"),
    });
  } else if (tool === "opencode") {
    const local = { modelID: endpoint.model, limit: { context: endpoint.context, input: t.max_input, output: t.max_output } };
    const provider = { settings: { baseURL: t.openai, apiKey: key }, models: { local } };
    files.push({ path_hint: "~/.config/opencode/opencode.json", language: "json", merge: true,
      content: JSON.stringify({ model: "anvil/local", providers: { anvil: provider } }, null, 2) });
  } else if (tool === "continue") {
    const model = { model: endpoint.model, apiBase: t.openai, apiKey: key };
    files.push({ path_hint: "~/.continue/config.yaml", language: "yaml", merge: false,
      content: "models:\n  - " + JSON.stringify(model) });
  } else if (tool === "curl") {
    files.push({ path_hint: "list models", language: "bash", merge: false, content: "curl --globoff " + literal(t.openai + "/models") });
  }
  return { tool, title, env, files, notes: ["Browser preview of selected fields. Use the desktop app for the complete setup and local file review."], run: null };
}

export function previewEnvironment(client: Integration, input: string): EnvironmentReport {
  if (new TextEncoder().encode(input).length > 131072) throw new Error("Paste up to 128 KiB.");
  const values = new Map<string, string[]>();
  let ignored = 0;
  for (const raw of input.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(?:export\s+|\$env:)?([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!m || !client.env.some(e => e.name === m[1])) { ignored++; continue; }
    const list = values.get(m[1]) ?? [];
    list.push(m[2].replace(/^'(.*)'$/, "$1").split("'\\''").join("'"));
    values.set(m[1], list);
  }
  return { ignored, entries: client.env.map(({ name, value }) => {
    const list = values.get(name);
    return { name, state: !list ? "missing" : list.length > 1 ? "repeated" : !list[0] ? "empty" :
      /_(?:TOKEN|KEYS?)$/.test(name) ? "present" : list[0] === value ? "match" : "different" };
  }) };
}
