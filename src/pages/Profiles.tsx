import { useEffect, useState } from "react";
import { api, uxApi, type Profile, type EngineKind } from "../lib/api";
import { ENGINE_NAMES } from "../lib/api";
import { errorText } from "../lib/format";
import EngineIcon from "../components/EngineIcon";
import { engineMeta } from "../components/engineMeta";
import { Badge, Button, Card, EmptyState, Notice, PageHeader, Skeleton, Toggle } from "../components/ui";
import { HelpTip } from "../components/help/HelpTip";
import { AdvancedEditor, joinArgs, parseExtraValue, rowsFrom, type KvRow } from "../components/profiles/AdvancedEditor";
import { INTENT_EVENT, takeIntent } from "../lib/intents";

const DEFAULT_PROFILE: Omit<Profile, "name"> = {
  engine: "lmstudio",
  model: "",
  context: 8192,
  parallel: 1,
  gpu_layers: "max",
  kv_cache: null,
  flash_attention: null,
  thinking: "off",
  port: null,
  temperature: null,
};

const ENGINE_OPTIONS: EngineKind[] = ["lmstudio", "llamacpp", "ollama", "strata"];
const KV_CACHE_OPTIONS: (string | null)[] = [null, "f16", "q8_0", "q4_0"];
const FLASH_ATTENTION_OPTIONS: (boolean | null)[] = [null, true, false];
const THINKING_OPTIONS: ("off" | "on" | "default")[] = ["off", "on", "default"];

function parseGpuLayers(val: string): number | "max" | "off" {
  if (val === "max") return "max";
  if (val === "off") return "off";
  const n = Number(val);
  return Number.isFinite(n) ? n : "max";
}

function buildProfile(profile: Profile): Profile {
  const gpuLayersRaw = String(profile.gpu_layers);
  const gpuLayers = parseGpuLayers(gpuLayersRaw);
  return {
    name: profile.name,
    engine: profile.engine,
    model: String(profile.model),
    context: Number(profile.context),
    parallel: Number(profile.parallel),
    gpu_layers: gpuLayers,
    kv_cache: (profile.kv_cache ?? null) as string | null,
    flash_attention: typeof profile.flash_attention === "boolean" ? profile.flash_attention : null,
    thinking: profile.thinking as "off" | "on" | "default",
    port: typeof profile.port === "number" ? profile.port : null,
    temperature: typeof profile.temperature === "number" ? profile.temperature : null,
    // Keep what the basic form does not show, so saving never drops it.
    ...(profile.extra && Object.keys(profile.extra).length ? { extra: profile.extra } : {}),
    ...(profile.args && profile.args.length ? { args: profile.args } : {}),
    ...(profile.env && Object.keys(profile.env).length ? { env: profile.env } : {}),
  };
}

function shortContext(n: number): string {
  return n >= 1024 && n % 1024 === 0 ? `${n / 1024}K` : n.toLocaleString("en-US");
}

export default function Profiles() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState<Profile | null>(null);
  const [editingOriginal, setEditingOriginal] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [startResult, setStartResult] = useState<{ url: string; error?: string } | { error: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [advancedDefault, setAdvancedDefault] = useState(false);
  const [argsText, setArgsText] = useState("");
  const [argsDirty, setArgsDirty] = useState(false);
  const [extraRows, setExtraRows] = useState<KvRow[]>([]);
  const [envRows, setEnvRows] = useState<KvRow[]>([]);

  useEffect(() => {
    api.profilesList().then(setProfiles).catch(console.error).finally(() => setLoaded(true));
    api.settingsGet().then((s) => setAdvancedDefault(!!s?.show_advanced)).catch(() => {});
  }, []);

  // "New profile" from the command palette.
  useEffect(() => {
    const go = () => {
      if (takeIntent("profiles") === "new") handleNew();
    };
    go();
    window.addEventListener(INTENT_EVENT, go);
    return () => window.removeEventListener(INTENT_EVENT, go);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function loadAdvanced(p: Profile | null) {
    setArgsText(joinArgs(p?.args));
    setArgsDirty(false);
    setExtraRows(rowsFrom(p?.extra));
    setEnvRows(rowsFrom(p?.env));
    const hasAdvanced = !!p && ((p.args?.length ?? 0) > 0 || Object.keys(p.extra ?? {}).length > 0 || Object.keys(p.env ?? {}).length > 0);
    setAdvanced(advancedDefault || hasAdvanced);
  }

  function handleNew() {
    setEditing({ name: "new-profile", ...DEFAULT_PROFILE });
    loadAdvanced(null);
    setEditingOriginal(null);
    setErrors([]);
    setStartResult(null);
  }

  function handleEdit(profile: Profile) {
    setEditing({ ...profile });
    loadAdvanced(profile);
    setEditingOriginal(profile.name);
    setErrors([]);
    setStartResult(null);
  }

  function handleChange(field: string, value: unknown) {
    if (!editing) return;
    setEditing({ ...editing, [field]: value });
  }

  async function handleSave() {
    if (!editing) return;
    const profile = buildProfile({
      ...editing,
      extra: Object.fromEntries(extraRows.filter((r) => r.key.trim()).map((r) => [r.key.trim(), parseExtraValue(r.value)])),
      env: Object.fromEntries(envRows.filter((r) => r.key.trim()).map((r) => [r.key.trim(), r.value])),
    });
    setSaving(true);
    try {
      if (argsDirty) {
        // Rust splits the raw-arguments box, so the preview and the saved profile always agree.
        const split = await uxApi.commandPreview(profile, argsText);
        if (split.parse_error) {
          setErrors([`Raw arguments: ${split.parse_error}`]);
          return;
        }
        if (split.parsed.length) profile.args = split.parsed;
        else delete profile.args;
      }
      const problems = await api.profileValidate(profile);
      if (problems.length > 0) {
        setErrors(problems);
        return;
      }
      await api.profileSave(profile);
      setProfiles(await api.profilesList());
      setEditing(null);
      setEditingOriginal(null);
      setStartResult(null);
    } catch (e: unknown) {
      setErrors([errorText(e)]);
    } finally {
      setSaving(false);
    }
  }

  async function handleStart() {
    if (!editing) return;
    try {
      const result = await api.engineStart(editing);
      setStartResult({ url: result.base_url });
    } catch (e: unknown) {
      setStartResult({ error: errorText(e) });
    }
  }

  async function handleStop() {
    if (!editing) return;
    try {
      await api.engineStop(editing.name);
    } catch (e: unknown) {
      setErrors([errorText(e)]);
    }
  }

  async function handleDelete() {
    if (!editing || !window.confirm(`Delete profile "${editing.name}"?`)) return;
    try {
      await api.profileDelete(editing.name);
      setProfiles(await api.profilesList());
      setEditing(null);
      setEditingOriginal(null);
      setStartResult(null);
    } catch (e: unknown) {
      setErrors([errorText(e)]);
    }
  }

  function renderEditor() {
    if (!editing) {
      return (
        <EmptyState icon="profiles" title="No profile selected">
          Pick a profile on the left to edit it, start its engine or delete it. A profile is one engine configuration saved as a TOML file.
        </EmptyState>
      );
    }
    const e = editing;
    const exists = profiles.some((p) => p.name === e.name);
    const meta = engineMeta(e.engine);
    return (
      <Card>
        <div className="card-head">
          <EngineIcon monogram={meta.monogram} color={meta.color} size={32} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2>{editingOriginal ? "Edit profile" : "New profile"}</h2>
            <div className="small muted">Saved as one TOML file and turned into engine arguments at launch.</div>
          </div>
        </div>

        <form
          id="profile-form"
          className="stack-lg"
          onSubmit={(ev) => {
            ev.preventDefault();
            void handleSave();
          }}
        >
          <fieldset className="card-section" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="fieldset-title">Identity</legend>
            <div className="form-3">
              <label>
                Name
                <input type="text" value={e.name} onChange={(ev) => handleChange("name", ev.target.value)} />
              </label>
              <label>
                <span>Engine <HelpTip term="engine" /></span>
                <select value={e.engine} onChange={(ev) => handleChange("engine", ev.target.value)}>
                  {ENGINE_OPTIONS.map((k) => (
                    <option key={k} value={k}>
                      {ENGINE_NAMES[k]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Model <HelpTip term="model" /></span>
                <input type="text" value={e.model} placeholder="Model id or file" onChange={(ev) => handleChange("model", ev.target.value)} />
              </label>
            </div>
          </fieldset>

          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="fieldset-title">Runtime</legend>
            <div className="form-3">
              <label>
                <span>Context <HelpTip term="context" /></span>
                <input type="number" value={e.context} onChange={(ev) => handleChange("context", Number(ev.target.value))} />
              </label>
              <label>
                <span>Parallel <HelpTip term="parallel" /></span>
                <input type="number" value={e.parallel} onChange={(ev) => handleChange("parallel", Number(ev.target.value))} />
              </label>
              <label>
                <span>GPU layers <HelpTip term="offload" /></span>
                <input type="text" value={String(e.gpu_layers)} onChange={(ev) => handleChange("gpu_layers", ev.target.value)} />
                <span className="field-hint">max, off or a number</span>
              </label>
              <label>
                <span>KV cache <HelpTip term="kv-cache-quant" /></span>
                <select value={e.kv_cache ?? ""} onChange={(ev) => handleChange("kv_cache", ev.target.value === "" ? null : ev.target.value)}>
                  {KV_CACHE_OPTIONS.map((opt) => (
                    <option key={opt == null ? "none" : opt} value={opt == null ? "" : opt}>
                      {opt == null ? "none" : opt}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Flash attention <HelpTip term="flash-attention" /></span>
                <select value={e.flash_attention == null ? "" : String(e.flash_attention)} onChange={(ev) => handleChange("flash_attention", ev.target.value === "" ? null : ev.target.value === "true")}>
                  {FLASH_ATTENTION_OPTIONS.map((opt) => (
                    <option key={opt == null ? "default" : String(opt)} value={opt == null ? "" : String(opt)}>
                      {opt == null ? "engine default" : opt ? "on" : "off"}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Port <HelpTip term="port" /></span>
                <input type="number" value={e.port ?? ""} placeholder="engine default" onChange={(ev) => handleChange("port", ev.target.value === "" ? null : Number(ev.target.value))} />
              </label>
            </div>
          </fieldset>

          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="fieldset-title">Generation</legend>
            <div className="form-3">
              <label>
                <span>Thinking <HelpTip term="thinking" /></span>
                <select value={e.thinking} onChange={(ev) => handleChange("thinking", ev.target.value)}>
                  {THINKING_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Temperature <HelpTip term="temperature" /></span>
                <input type="number" step="0.1" value={e.temperature ?? ""} placeholder="engine default" onChange={(ev) => handleChange("temperature", ev.target.value === "" ? null : Number(ev.target.value))} />
              </label>
            </div>
          </fieldset>
        </form>

        <div className="card-section" style={{ marginTop: 20 }}>
          <Toggle
            label="Show advanced options"
            hint="Raw arguments, extra flags, environment variables and the exact command line."
            checked={advanced}
            onChange={(ev) => setAdvanced(ev.target.checked)}
          />
        </div>
        {advanced && (
          <div style={{ marginTop: 16 }}>
            <AdvancedEditor
              profile={buildProfile(e)}
              argsText={argsText}
              onArgsText={(t) => { setArgsText(t); setArgsDirty(true); }}
              extraRows={extraRows}
              onExtraRows={setExtraRows}
              envRows={envRows}
              onEnvRows={setEnvRows}
            />
          </div>
        )}

        {errors.length > 0 && (
          <div style={{ marginTop: 16 }}>
            <Notice tone="error">
              <ul>
                {errors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            </Notice>
          </div>
        )}
        {startResult && (
          <div style={{ marginTop: 16 }}>
            <Notice tone={"url" in startResult ? "success" : "error"}>
              {"url" in startResult ? `Base URL: ${startResult.url}` : `Error: ${startResult.error}`}
            </Notice>
          </div>
        )}

        <div className="card-foot" style={{ marginTop: 20 }}>
          <Button type="submit" form="profile-form" variant="primary" icon="check" loading={saving}>
            Save
          </Button>
          {exists && (
            <>
              <Button icon="play" onClick={handleStart}>Start</Button>
              <Button icon="stop" onClick={handleStop}>Stop</Button>
              <span className="spacer" />
              <Button variant="danger" icon="trash" onClick={handleDelete}>Delete</Button>
            </>
          )}
        </div>
      </Card>
    );
  }

  return (
    <div className="page">
      <PageHeader
        eyebrow="Run"
        title="Profiles"
        description="A profile is one engine configuration: context, parallel slots, GPU layers, KV cache and thinking state. Benchmarks record the profile they ran with."
        actions={<Button variant="primary" icon="plus" onClick={handleNew}>New profile</Button>}
      />

      <div className="split-left">
        <section aria-label="Saved profiles" className="stack" style={{ gap: 8 }}>
          {!loaded ? (
            [0, 1].map((i) => <Skeleton key={i} height={64} style={{ borderRadius: 11 }} />)
          ) : profiles.length === 0 ? (
            <EmptyState icon="profiles" title="No profiles yet" compact>
              Create one here, or from a loaded model on the Engines page.
            </EmptyState>
          ) : (
            profiles.map((p) => {
              const meta = engineMeta(p.engine);
              return (
                <button
                  key={p.name}
                  type="button"
                  className="profile-item"
                  aria-pressed={editingOriginal === p.name}
                  onClick={() => handleEdit(p)}
                >
                  <EngineIcon monogram={meta.monogram} color={meta.color} size={34} />
                  <span className="info">
                    <span className="name">{p.name}</span>
                    <span className="meta">
                      <span>{ENGINE_NAMES[p.engine]}</span>
                      <span className="truncate">{p.model}</span>
                    </span>
                    <span className="meta">
                      <span className="num">{shortContext(p.context)} ctx x {p.parallel}</span>
                      <span>thinking {p.thinking}</span>
                    </span>
                  </span>
                  {p.port != null && <Badge>:{p.port}</Badge>}
                </button>
              );
            })
          )}
        </section>

        <section aria-label="Profile editor">{renderEditor()}</section>
      </div>
    </div>
  );
}
