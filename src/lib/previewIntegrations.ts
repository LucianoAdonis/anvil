// Browser preview and fixture tests only. The production desktop uses integrations::target.
import type { ConfigReview, GeneratedFile, IntegrationEndpoint, IntegrationTarget } from "./api";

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
