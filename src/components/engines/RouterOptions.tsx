// The llama.cpp router's own options (Settings, under the router switch): port, models at once,
// host and API key, idle sleep, prompt cache RAM and extra flags. Empty fields keep the
// defaults. Anvil checks them against the installed build when it starts the router.
import type { RouterSettings } from "../../lib/api";
import { Toggle } from "../ui";

function num(text: string, min: number): number | null {
  const t = text.trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : null;
}

export function RouterOptions({ value, onChange }: { value: RouterSettings; onChange: (v: RouterSettings) => void }) {
  const set = (patch: Partial<RouterSettings>) => onChange({ ...value, ...patch });
  const host = value.host?.trim() || "";
  const network = host !== "" && !["127.0.0.1", "localhost", "::1"].includes(host);
  return (
    <div className="form-3">
      <label>
        <span>Router port</span>
        <input type="number" min={1024} value={value.port ?? ""} placeholder="9931" onChange={(e) => set({ port: num(e.target.value, 1024) })} />
      </label>
      <label>
        <span>Models loaded at once</span>
        <input type="number" min={1} value={value.models_max ?? ""} placeholder="llama.cpp default (4)" onChange={(e) => set({ models_max: num(e.target.value, 1) })} />
      </label>
      <label>
        <span>Host</span>
        <input type="text" value={value.host ?? ""} placeholder="127.0.0.1" onChange={(e) => set({ host: e.target.value.trim() === "" ? null : e.target.value.trim() })} />
        {network && <span className="field-hint">Serves your network: an API key is required.</span>}
      </label>
      <label>
        <span>Unload idle models after (seconds)</span>
        <input type="number" min={1} value={value.sleep_idle_seconds ?? ""} placeholder="never" onChange={(e) => set({ sleep_idle_seconds: num(e.target.value, 1) })} />
      </label>
      <label>
        <span>Prompt cache RAM per model (MiB)</span>
        <input type="number" min={0} value={value.cache_ram_mib ?? ""} placeholder="Anvil default" onChange={(e) => set({ cache_ram_mib: num(e.target.value, 0) })} />
      </label>
      <label>
        <span>Extra router flags</span>
        <input type="text" value={(value.extra_args ?? []).join(" ")} placeholder="--models-autoload" onChange={(e) => set({ extra_args: e.target.value.split(/\s+/).filter(Boolean) })} />
      </label>
      <div className="field">
        <Toggle label="Keep the router on this port" hint="Fail when it is taken instead of moving to the next free port." checked={!!value.strict_port} onChange={(e) => set({ strict_port: e.target.checked })} />
      </div>
      <div className="field">
        <Toggle label="Require an API key" hint="Anvil makes one and keeps it in its key store; tools send it as a Bearer token." checked={!!value.api_key} onChange={(e) => set({ api_key: e.target.checked })} />
      </div>
    </div>
  );
}
