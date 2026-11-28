import { useEffect, useState } from "react";
import { api, type Profile, type EngineKind } from "../lib/api";
import { ENGINE_NAMES } from "../lib/api";
import { errorText } from "../lib/format";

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
  };
}

export default function Profiles() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [editing, setEditing] = useState<Profile | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [startResult, setStartResult] = useState<{ url: string; error?: string } | { error: string } | null>(null);

  useEffect(() => {
    api.profilesList().then(setProfiles).catch(console.error);
  }, []);

  function handleNew() {
    setEditing({ name: "new-profile", ...DEFAULT_PROFILE });
    setErrors([]);
    setStartResult(null);
  }

  function handleEdit(profile: Profile) {
    setEditing({ ...profile });
    setErrors([]);
    setStartResult(null);
  }

  function handleChange(field: string, value: unknown) {
    if (!editing) return;
    setEditing({ ...editing, [field]: value });
  }

  async function handleSave() {
    if (!editing) return;
    const profile = buildProfile(editing);
    try {
      const problems = await api.profileValidate(profile);
      if (problems.length > 0) {
        setErrors(problems);
        return;
      }
      await api.profileSave(profile);
      setProfiles(await api.profilesList());
      setEditing(null);
      setStartResult(null);
    } catch (e: unknown) {
      setErrors([errorText(e)]);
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
      setStartResult(null);
    } catch (e: unknown) {
      setErrors([errorText(e)]);
    }
  }

  function renderForm() {
    if (!editing) return null;
    const e = editing;
    return (
      <div className="card" style={{ marginTop: "16px" }}>
        <h2>Edit Profile</h2>
        <form className="form">
          <label>
            Name
            <input type="text" value={e.name} onChange={(ev) => handleChange("name", ev.target.value)} />
          </label>
          <label>
            Engine
            <select value={e.engine} onChange={(ev) => handleChange("engine", ev.target.value)}>
              {ENGINE_OPTIONS.map((k) => (
                <option key={k} value={k}>
                  {ENGINE_NAMES[k]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Model
            <input type="text" value={e.model} onChange={(ev) => handleChange("model", ev.target.value)} />
          </label>
          <label>
            Context
            <input type="number" value={e.context} onChange={(ev) => handleChange("context", Number(ev.target.value))} />
          </label>
          <label>
            Parallel
            <input type="number" value={e.parallel} onChange={(ev) => handleChange("parallel", Number(ev.target.value))} />
          </label>
          <label>
            GPU layers
            <input type="text" value={String(e.gpu_layers)} onChange={(ev) => handleChange("gpu_layers", ev.target.value)} />
          </label>
          <label>
            KV cache
            <select value={e.kv_cache ?? ""} onChange={(ev) => handleChange("kv_cache", ev.target.value === "" ? null : ev.target.value)}>
              {KV_CACHE_OPTIONS.map((opt) => (
                <option key={opt == null ? "none" : opt} value={opt == null ? "" : opt}>
                  {opt == null ? "none" : opt}
                </option>
              ))}
            </select>
          </label>
          <label>
            Flash attention
            <select value={e.flash_attention == null ? "" : String(e.flash_attention)} onChange={(ev) => handleChange("flash_attention", ev.target.value === "" ? null : ev.target.value === "true")}>
              {FLASH_ATTENTION_OPTIONS.map((opt) => (
                <option key={opt == null ? "default" : String(opt)} value={opt == null ? "" : String(opt)}>
                  {opt == null ? "engine default" : opt ? "on" : "off"}
                </option>
              ))}
            </select>
          </label>
          <label>
            Thinking
            <select value={e.thinking} onChange={(ev) => handleChange("thinking", ev.target.value)}>
              {THINKING_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </label>
          <label>
            Port
            <input type="number" value={e.port ?? ""} onChange={(ev) => handleChange("port", ev.target.value === "" ? null : Number(ev.target.value))} />
          </label>
          <label>
            Temperature
            <input type="number" step="0.1" value={e.temperature ?? ""} onChange={(ev) => handleChange("temperature", ev.target.value === "" ? null : Number(ev.target.value))} />
          </label>
        </form>
        {errors.length > 0 && (
          <div className="notice error">
            <ul>
              {errors.map((err, i) => (
                <li key={i}>{err}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="toolbar">
          <button className="primary" onClick={handleSave}>
            Save
          </button>
          {profiles.some((p) => p.name === e.name) && (
            <>
              <button onClick={handleStart}>Start</button>
              <button onClick={handleStop}>Stop</button>
              <button className="danger" onClick={handleDelete}>Delete</button>
            </>
          )}
        </div>
        {startResult && (
          <div className={`notice ${startResult.error ? "error" : ""}`}>
            {"url" in startResult ? `Base URL: ${startResult.url}` : `Error: ${startResult.error}`}
          </div>
        )}
      </div>
    );
  }

  function renderTable() {
    return (
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Engine</th>
            <th>Model</th>
            <th className="num">Context x Parallel</th>
            <th>Thinking</th>
          </tr>
        </thead>
        <tbody>
          {profiles.map((p) => (
            <tr key={p.name} className="selectable" onClick={() => handleEdit(p)}>
              <td>{p.name}</td>
              <td>{ENGINE_NAMES[p.engine]}</td>
              <td>{p.model}</td>
              <td className="num">{p.context} x {p.parallel}</td>
              <td>{p.thinking}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  return (
    <div>
      <h1>Profiles</h1>
      <p className="lead">A profile is one engine configuration.</p>
      <div className="toolbar">
        <button onClick={handleNew}>New profile</button>
      </div>
      {renderTable()}
      {renderForm()}
    </div>
  );
}
