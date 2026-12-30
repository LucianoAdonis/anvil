import { msg, t } from "../../lib/i18n";
import { useEffect, useState } from "react";
import { engineOpsApi, ENGINE_NAMES, type EndpointKeyEntry, type EngineKind } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Button, Modal, Notice } from "../ui";

const DEFAULT_PORT: Partial<Record<EngineKind, number>> = {
  lmstudio: 1234, llamacpp: 9931, ollama: 11434, strata: 8080, koboldcpp: 5001, llamafile: 8080, llamaswap: 8080, mlxlm: 8090,
  vllm: 8000, sglang: 30000, tabbyapi: 5000, textgen: 5000, jan: 1337, localai: 8080, lemonade: 13305, gpt4all: 4891, msty: 11964, basalt: 8080, magnitude: 10100,
};

const WHERE: Partial<Record<EngineKind, string>> = {
  lmstudio: msg("LM Studio: Developer > Server settings > Require authentication; copy the API token it shows."),
  vllm: msg("vLLM: the value passed to --api-key (or VLLM_API_KEY)."),
  sglang: msg("SGLang: the value passed to --api-key."),
  localai: msg("LocalAI: one of the keys in API_KEY or --api-keys."),
  basalt: msg("Basalt: the value passed to --api-key."),
  magnitude: msg("Magnitude: Settings, Network, API key. Only needed from another computer."),
  tabbyapi: msg("TabbyAPI: api_key from api_tokens.yml in its folder."),
  llamacpp: msg("llama.cpp: the value passed to llama-server --api-key."),
  jan: msg("Jan: Settings > Local API Server > API key."),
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
      setDone(t("Saved for {endpoint} ({backend}).", { endpoint: e.endpoint, backend: e.backend === "keychain" ? t("in your OS credential store") : t("in an owner-only file in the Anvil folder") }));
      await reload();
      onChanged?.();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  async function clear() {
    setBusy(true); setError(null); setDone(null);
    try {
      await engineOpsApi.keyClear(endpoint.trim());
      setDone(t("Removed the key for {norm}.", { norm }));
      await reload();
      onChanged?.();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  return (
    <Modal title={t("API key for {kind}", { kind: ENGINE_NAMES[kind] })} onClose={onClose} width={520}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (key.trim()) void save(); }}>
        <p className="small muted">
          {t("Only needed when the server asks for one. Anvil sends it with detection, chat, benchmarks and capability probes for this address. It is stored in your OS credential store (Windows Credential Manager, macOS Keychain; an owner-only file on Linux), never in settings.json, logs, results or exports. Generated integration files get a placeholder instead of the key.")}
        </p>
        {WHERE[kind] && <p className="small"><span className="subtle">{t("Where to find it:")}</span> {t(WHERE[kind])}</p>}
        {error && <Notice tone="error">{error}</Notice>}
        {done && <Notice tone="success">{done}</Notice>}
        <label>{t("Server address")}
          <input type="text" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} spellCheck={false} />
        </label>
        <label>{t("API key")}
          <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" placeholder={current ? t("A key is set ({hint}); type a new one to replace it", { hint: current.hint }) : t("Paste the key")} />
        </label>
        <p className="small subtle" aria-live="polite">{current ? t("Key set for this address ({hint}).", { hint: current.hint }) : t("No key set for this address.")}</p>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          {current && <Button variant="danger" onClick={() => void clear()} disabled={busy}>{t("Clear key")}</Button>}
          <Button onClick={onClose}>{t("Close")}</Button>
          <Button type="submit" variant="primary" disabled={!key.trim() || busy} loading={busy}>{t("Save key")}</Button>
        </div>
      </form>
    </Modal>
  );
}
