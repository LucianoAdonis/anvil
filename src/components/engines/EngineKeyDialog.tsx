import { useEffect, useState } from "react";
import { engineOpsApi, ENGINE_NAMES, type EndpointKeyEntry, type EngineKind } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Button, Modal, Notice } from "../ui";

const DEFAULT_PORT: Partial<Record<EngineKind, number>> = {
  lmstudio: 1234, llamacpp: 9931, ollama: 11434, strata: 8080, koboldcpp: 5001, llamafile: 8080, llamaswap: 8080, mlxlm: 8090,
  vllm: 8000, sglang: 30000, tabbyapi: 5000, textgen: 5000, jan: 1337, localai: 8080, lemonade: 13305, gpt4all: 4891, msty: 11964, basalt: 8080, magnitude: 10100,
};

const WHERE: Partial<Record<EngineKind, string>> = {
  lmstudio: "LM Studio: Developer > Server settings > Require authentication; copy the API token it shows.",
  vllm: "vLLM: the value passed to --api-key (or VLLM_API_KEY).",
  sglang: "SGLang: the value passed to --api-key.",
  localai: "LocalAI: one of the keys in API_KEY or --api-keys.",
  basalt: "Basalt: the value passed to --api-key.",
  magnitude: "Magnitude: Settings, Network, API key. Only needed from another computer.",
  tabbyapi: "TabbyAPI: api_key from api_tokens.yml in its folder.",
  llamacpp: "llama.cpp: the value passed to llama-server --api-key.",
  jan: "Jan: Settings > Local API Server > API key.",
};

export function defaultEndpoint(kind: EngineKind, baseUrl?: string | null) {
  return baseUrl ?? `http://127.0.0.1:${DEFAULT_PORT[kind] ?? 8080}`;
}

/** Set or clear the API key Anvil sends to one engine's server. The key goes to the OS
 * credential store, never into settings.json, logs or exported files. */
export default function EngineKeyDialog({ kind, baseUrl, onClose, onChanged }: { kind: EngineKind; baseUrl?: string | null; onClose: () => void; onChanged?: () => void }) {
  const [endpoint, setEndpoint] = useState(defaultEndpoint(kind, baseUrl));
  const [key, setKey] = useState("");
  const [stored, setStored] = useState<EndpointKeyEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function reload() {
    try { setStored(await engineOpsApi.keys()); } catch { /* unavailable in tests */ }
  }
  useEffect(() => { void reload(); }, []);

  const norm = endpoint.trim().replace(/\/+$/, "").replace(/\/v1$/, "").replace("://localhost", "://127.0.0.1").toLowerCase();
  const current = stored.find((s) => s.endpoint === norm) ?? null;

  async function save() {
    setBusy(true); setError(null); setDone(null);
    try {
      const e = await engineOpsApi.keySet(endpoint.trim(), key);
      setKey("");
      setDone(`Saved for ${e.endpoint} (${e.backend === "keychain" ? "in your OS credential store" : "in an owner-only file in the Anvil folder"}).`);
      await reload();
      onChanged?.();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  async function clear() {
    setBusy(true); setError(null); setDone(null);
    try {
      await engineOpsApi.keyClear(endpoint.trim());
      setDone(`Removed the key for ${norm}.`);
      await reload();
      onChanged?.();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  return (
    <Modal title={`API key for ${ENGINE_NAMES[kind]}`} onClose={onClose} width={520}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (key.trim()) void save(); }}>
        <p className="small muted">
          Only needed when the server asks for one. Anvil sends it with detection, chat, benchmarks and capability probes for this address.
          It is stored in your OS credential store (Windows Credential Manager, macOS Keychain; an owner-only file on Linux), never in
          settings.json, logs, results or exports. Generated integration files get a placeholder instead of the key.
        </p>
        {WHERE[kind] && <p className="small"><span className="subtle">Where to find it:</span> {WHERE[kind]}</p>}
        {error && <Notice tone="error">{error}</Notice>}
        {done && <Notice tone="success">{done}</Notice>}
        <label>Server address
          <input type="text" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} spellCheck={false} />
        </label>
        <label>API key
          <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" placeholder={current ? `A key is set (${current.hint}); type a new one to replace it` : "Paste the key"} />
        </label>
        <p className="small subtle" aria-live="polite">{current ? `Key set for this address (${current.hint}).` : "No key set for this address."}</p>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          {current && <Button variant="danger" onClick={() => void clear()} disabled={busy}>Clear key</Button>}
          <Button onClick={onClose}>Close</Button>
          <Button type="submit" variant="primary" disabled={!key.trim() || busy} loading={busy}>Save key</Button>
        </div>
      </form>
    </Modal>
  );
}
