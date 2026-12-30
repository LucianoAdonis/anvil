import { fromData } from "../lib/fromData";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, defaultsApi, uxApi, type CommandImport, type DefaultProfile, type DefaultsView, type EngineStatus, type LibraryFile, type OptimizeGoal, type Profile, type EngineKind, type StartedEngine } from "../lib/api";
import { ENGINE_NAMES, runnableFile, autoValue, type AutoNumber, type GpuLayers } from "../lib/api";
import { errorText } from "../lib/format";
import { baseName } from "../lib/prompts";
import { trackStarted } from "../lib/engineStatus";
import { refusalAfter, type Refusal } from "../lib/startOutcome";
import { RefusalNote, StartedNote } from "../components/engines/StartDecisionNote";
import EngineIcon from "../components/EngineIcon";
import { engineMeta } from "../components/engineMeta";
import { Badge, Button, Card, EmptyState, Field, Modal, Notice, PageHeader, Skeleton, Toggle } from "../components/ui";
import { HelpTip } from "../components/help/HelpTip";
import { AdvancedEditor, joinArgs, loaderEnvVar, rowProblems, useCommandPreview, withRows, type KvRow } from "../components/profiles/AdvancedEditor";
import { consumeProfileStart, sameProfile } from "../lib/paletteActions";
import { INTENT_EVENT, takeIntent } from "../lib/intents";
import { CommandImportDialog, freeName } from "../components/profiles/CommandImportDialog";
import { CacheControls, ExpertsField, SamplingFields } from "../components/profiles/ProfileControls";
import { changedFields, DraftReview, HeldDrafts, fromProfile, spellingClash, undoDraft, type Draft, type HeldDraft, type RestorePoint } from "../components/profiles/DraftReview";
import { EffectPanel } from "../components/profiles/EffectPanel";
import { ModelPaths, type ScanState } from "../components/profiles/ModelPaths";
import { LmStudioLoaded } from "../components/profiles/LmStudioLoaded";
import { AutoNumberField, GpuLayersField, PerformanceFields, typedValues } from "../components/profiles/TypedFields";
import { DefaultDetail, DefaultsList, shortContext, type ApplyResult } from "../components/profiles/Defaults";
import { matchFile } from "./Optimize";
import { optimizeIntent, useGoTo } from "../lib/nav";
import { ForNewcomers, useExperience } from "../lib/experience";
import { MOD } from "../lib/shortcuts";
import { msg, rich, t } from "../lib/i18n";

// Context, slots and GPU layers start at Auto: no flag, so the engine sizes them to the machine
// and the engine panel shows what it picked. Thinking starts off (measured faster; see Thinking).
const DEFAULT_PROFILE: Omit<Profile, "name"> = {
  engine: "lmstudio",
  model: "",
  context: "auto",
  parallel: "auto",
  gpu_layers: "auto",
  kv_cache: null,
  flash_attention: null,
  thinking: "off",
  port: null,
  temperature: null,
};

/** Every engine Anvil builds a start for: the native paths plus the ones that go through
 * anvil-core's launch_args (KoboldCpp, llamafile, MLX-LM, llama-swap). */
const ENGINE_OPTIONS: EngineKind[] = ["lmstudio", "llamacpp", "ollama", "strata", "koboldcpp", "llamafile", "mlxlm", "llamaswap"];

/** Engines that load a GGUF file by path, so the Model box suggests the library's files. */
const GGUF_ENGINES: EngineKind[] = ["llamacpp", "koboldcpp", "llamafile"];

/** The first validation problem about one field ("model is required"), from profileValidate. */
function errorFor(errors: string[], field: string): number {
  return errors.findIndex((e) => e.toLowerCase().startsWith(`${field} `));
}

/** What Auto means for each engine, under the Context and Parallel boxes. */
const AUTO_CONTEXT_HINT: Partial<Record<EngineKind, string>> = {
  llamacpp: msg("Auto: llama.cpp fits it to free memory"),
  lmstudio: msg("Auto: LM Studio's default for the model"),
  ollama: msg("Auto: Ollama's default"),
};
const AUTO_SLOTS_HINT: Partial<Record<EngineKind, string>> = {
  llamacpp: msg("Auto: llama.cpp runs 4 slots sharing one cache"),
  lmstudio: msg("Auto: LM Studio's default"),
  ollama: msg("Auto: Ollama's default"),
};
const FLASH_ATTENTION_OPTIONS: (boolean | null)[] = [null, true, false];
const THINKING_OPTIONS: ("off" | "on" | "default")[] = ["off", "on", "default"];

function parseGpuLayers(val: string): GpuLayers {
  const v = val.trim().toLowerCase();
  if (v === "" || v === "auto") return "auto";
  if (v === "max" || v === "all") return "max";
  if (v === "off") return "off";
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : "auto";
}

/** A context or slot count from the form: a positive whole number, or "auto". */
function parseAuto(v: AutoNumber | string | null | undefined): AutoNumber {
  if (v == null) return "auto";
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? Math.floor(v) : "auto";
  const entry = v.trim().toLowerCase();
  if (entry === "" || entry === "auto") return "auto";
  const n = Number(entry);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : "auto";
}

function buildProfile(profile: Profile): Profile {
  const gpuLayersRaw = String(profile.gpu_layers);
  const gpuLayers = parseGpuLayers(gpuLayersRaw);
  return {
    name: profile.name,
    engine: profile.engine,
    model: String(profile.model),
    context: parseAuto(profile.context),
    parallel: parseAuto(profile.parallel),
    gpu_layers: gpuLayers,
    kv_cache: (profile.kv_cache ?? null) as string | null,
    flash_attention: typeof profile.flash_attention === "boolean" ? profile.flash_attention : null,
    thinking: profile.thinking as "off" | "on" | "default",
    port: typeof profile.port === "number" ? profile.port : null,
    temperature: typeof profile.temperature === "number" ? profile.temperature : null,
    // The typed performance fields that are set (unset ones stay out of the file).
    ...typedValues(profile),
    // Keep what the basic form does not show, so saving never drops it.
    ...(profile.extra && Object.keys(profile.extra).length ? { extra: profile.extra } : {}),
    ...(profile.args && profile.args.length ? { args: profile.args } : {}),
    ...(profile.env && Object.keys(profile.env).length ? { env: profile.env } : {}),
    ...(profile.engine === "llamacpp" && profile.own_server ? { own_server: true } : {}),
    ...(profile.allow_loader_env ? { allow_loader_env: true } : {}),
  };
}

/** llama.cpp: what the installed llama-server would refuse in this profile (a flag it does not
 * know, one it removed or renamed, a quantized V cache with flash attention off), from the
 * same check as the preview. Saving or starting anyway stays the user's call. */
async function refusedFlags(profile: Profile): Promise<string[]> {
  if (profile.engine !== "llamacpp") return [];
  try {
    const preview = await uxApi.commandPreview(profile, null);
    return (preview?.command.warnings ?? []).filter((w) => /refuse/.test(w));
  } catch {
    return [];
  }
}

/** The optimizer goal closest to a profile, for "Open in Optimize". */
function goalFor(p: Profile): OptimizeGoal {
  const slots = autoValue(p.parallel) ?? 1;
  const context = autoValue(p.context) ?? 0;
  if (slots > 1) return p.temperature === 0 ? "extraction" : "subagents";
  if (p.temperature === 0) return "extraction";
  if (context >= 131072) return "long-documents";
  if (context >= 65536) return "coding-agent";
  return "chat";
}

export default function Profiles() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState<Profile | null>(null);
  const [editingOriginal, setEditingOriginal] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [startResult, setStartResult] = useState<{ url: string; command: string[]; model: string; engine: EngineKind; notApplied: string[]; started?: StartedEngine } | { error: string; refusal?: Refusal | null } | null>(null);
  const [writing, setWriting] = useState<"save" | "delete" | null>(null);
  const [writeNote, setWriteNote] = useState("");
  const [listFailed, setListFailed] = useState(false);
  const listRequest = useRef(0);
  const writeLock = useRef(false);
  const [advancedChoice, setAdvanced] = useState<boolean | null>(null);
  const [advancedDefault, setAdvancedDefault] = useState(false);
  const [argsText, setArgsText] = useState("");
  const [argsDirty, setArgsDirty] = useState(false);
  const [extraRows, setExtraRows] = useState<KvRow[]>([]);
  const [envRows, setEnvRows] = useState<KvRow[]>([]);
  const draft = useMemo<Draft | null>(() => editing ? { profile: editing, argsText, argsDirty, extraRows, envRows } : null,
    [editing, argsText, argsDirty, extraRows, envRows]);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [baseline, setBaseline] = useState<Draft | null>(null);
  const [commandOpen, setCommandOpen] = useState(false);
  /** What to know about the draft that was read from a pasted command. */
  const [commandNotes, setCommandNotes] = useState<string[]>([]);
  const [previous, setPrevious] = useState<RestorePoint | null>(null);
  const [held, setHeld] = useState<HeldDraft[]>([]);
  const heldSeq = useRef(0);
  const goTo = useGoTo();
  const editorRef = useRef<HTMLElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const [opening, setOpening] = useState(0);
  const [presetId, setPresetId] = useState("");
  // The sticky heading stays at the top of the shared pane. Reopening New while
  // already editing must work too. Never steal focus on a keystroke or async update.
  function revealEditor() {
    setPresetId("");
    setOpening((n) => n + 1);
  }
  useLayoutEffect(() => {
    if (!opening) return;
    const main = editorRef.current?.closest("main");
    if (main) main.scrollTop = 0;
    const name = nameRef.current;
    (name ?? editorRef.current)?.focus({ preventScroll: true });
    name?.select();
  }, [opening]);
  const [defaults, setDefaults] = useState<DefaultsView | null>(null);
  const [selectedDefault, setSelectedDefault] = useState<DefaultProfile | null>(null);
  const [engineFilter, setEngineFilter] = useState<EngineKind | "all">("all");
  const { showGuidance, isExpert } = useExperience();
  // The palette can open a draft before settings arrive. Keep any explicit toggle.
  const advanced = advancedChoice ?? (advancedDefault || isExpert);
  const issues = [...rowProblems(extraRows, "Extra flags"), ...rowProblems(envRows, "Environment variables")];
  const candidate = editing && !issues.length ? buildProfile(withRows(editing, extraRows, envRows)) : null;
  const command = useCommandPreview(advanced || argsDirty ? candidate : null, argsDirty ? argsText : null);
  // If the raw text changed, both panels must wait for Rust to parse this exact draft.
  const previewProfile = !candidate || !argsDirty ? candidate :
    command.preview && !command.preview.parse_error ? { ...candidate, args: command.preview.parsed } : null;
  const [query, setQuery] = useState("");
  // Start this profile once it is open (palette "Start <name>").
  const startWhenOpen = useRef<string | null>(null);
  const [engines, setEngines] = useState<EngineStatus[]>([]);
  const [library, setLibrary] = useState<LibraryFile[]>([]);
  const [scan, setScan] = useState<ScanState>("loading");
  const scanRequest = useRef(0);
  async function refreshLibrary() {
    const request = ++scanRequest.current;
    setScan("loading");
    try {
      const files = await api.libraryScan();
      if (request === scanRequest.current) {
        setLibrary(files ?? []);
        setScan("ready");
      }
    } catch {
      if (request === scanRequest.current) {
        setLibrary([]);
        setScan("error");
      }
    }
  }
  const [applyBusy, setApplyBusy] = useState(false);
  const [applyResult, setApplyResult] = useState<ApplyResult | null>(null);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restoreMsg, setRestoreMsg] = useState<string | null>(null);

  async function readProfiles() {
    const request = ++listRequest.current;
    try {
      const list = await api.profilesList();
      if (request === listRequest.current) {
        setProfiles(list);
        setListFailed(false);
      }
      return list;
    } catch (error) {
      if (request === listRequest.current) setListFailed(true);
      throw error;
    } finally {
      if (request === listRequest.current) setLoaded(true);
    }
  }

  useEffect(() => {
    const profilesP = readProfiles().catch(() => []);
    api.settingsGet().then((s) => setAdvancedDefault(!!s?.show_advanced)).catch(() => setAdvancedDefault(false));
    void refreshLibrary();
    // The page never opens empty: the first built-in default for a running engine (or the first
    // one at all) shows what it changes until a profile is picked.
    const enginesP = api.enginesDetect().then((e) => { setEngines(e ?? []); return e ?? []; }).catch(() => { setEngines([]); return [] as EngineStatus[]; });
    Promise.all([defaultsApi.list(), profilesP, enginesP])
      .then(([view, , running]) => {
        setDefaults(view);
        const hidden = new Set(view.status.filter((x) => x.hidden).map((x) => x.id));
        const visible = view.defaults.filter((d) => !hidden.has(d.id));
        const kinds = new Set((running ?? []).filter((e) => e.running).map((e) => e.kind));
        const first = visible.find((d) => kinds.has(d.engine)) ?? visible[0];
        if (first) setSelectedDefault((cur) => cur ?? first);
      })
      .catch(() => setDefaults(null));
  }, []);

  async function refreshDefaults() {
    try {
      setDefaults(await defaultsApi.list());
    } catch {
      // The list keeps its last state.
    }
  }

  function modelPathFor(engine: EngineKind, model: string): string | null {
    if (engine === "llamaswap") return null;
    if (GGUF_ENGINES.includes(engine) && /\.gguf$/i.test(model) && /[\\/]/.test(model)) return model;
    return matchFile(model, library)?.path ?? null;
  }

  function selectDefault(d: DefaultProfile) {
    holdDraft();
    setBaseline(null);
    setSelectedDefault(d);
    revealEditor();
    setEditing(null);
    setEditingOriginal(null);
    setApplyResult(null);
    setErrors([]);
    setStartResult(null);
  }

  async function applyDefault(d: DefaultProfile, model: string, start: boolean) {
    setApplyBusy(true);
    setApplyResult(null);
    try {
      const profile = await defaultsApi.apply(d.id, model, null);
      await readProfiles();
      void refreshDefaults();
      if (!start) {
        setApplyResult({ profile, started: null });
        return;
      }
      try {
        const s = await api.engineStart(profile);
        setApplyResult({ profile, started: { base_url: s.base_url, command: s.command ?? [], reused: s.reused, note: s.note } });
        void trackStarted(s);
      } catch (e) {
        setApplyResult({ profile, started: null, error: errorText(e) });
      }
    } catch (e) {
      setApplyResult({ error: errorText(e) });
    } finally {
      setApplyBusy(false);
    }
  }

  function duplicateDefault(d: DefaultProfile, model: string) {
    revealEditor();
    setSelectedDefault(null);
    const copy: Profile = { ...d.profile, name: `${d.id}-copy`, model };
    setBaseline(fromProfile({ name: "new-profile", ...DEFAULT_PROFILE }));
    loadDraft(fromProfile(copy));
    setEditingOriginal(null);
  }

  async function hideDefault(d: DefaultProfile) {
    try {
      await defaultsApi.hide(d.id, true);
      setSelectedDefault(null);
      await refreshDefaults();
      setRestoreMsg(t("Hid {title}. Restore defaults brings it back.", { title: d.title }));
    } catch (e) {
      setRestoreMsg(errorText(e));
    }
  }

  async function restoreDefaults() {
    try {
      const out = await defaultsApi.restore();
      setRestoreOpen(false);
      await readProfiles();
      await refreshDefaults();
      const parts = [];
      if (out.unhidden.length) parts.push(t("{n} shown again", { n: out.unhidden.length }));
      if (out.reset.length) parts.push(t("reset {reset}", { reset: out.reset.join(", ") }));
      setRestoreMsg(parts.length ? t("Defaults restored: {parts}.", { parts: parts.join("; ") }) : t("Every built-in default was already showing and unchanged."));
    } catch (e) {
      setRestoreOpen(false);
      setRestoreMsg(errorText(e));
    }
  }

  function openOptimize(engine: EngineKind, model: string, goal: OptimizeGoal, agents: number | null, context: number | null, profile: string | undefined) {
    goTo("optimize", optimizeIntent({ engine, model, goal, agents, context, profile }));
  }

  const profileRequest = useRef(0);
  function openProfile(name: string, confirmed?: Profile) {
    const request = ++profileRequest.current;
    const open = (p: Profile) => {
      handleEdit(p);
      if (confirmed && !sameProfile(confirmed, [p])) {
        setErrors([t("This profile changed after confirmation. Review the current settings before starting.")]);
        return;
      }
      startWhenOpen.current = confirmed ? p.name : null;
    };
    const p = profiles.find((x) => x.name === name);
    if (p && !confirmed) open(p);
    else
      readProfiles().then((list) => {
        if (request !== profileRequest.current || draftRef.current !== draft) return;
        const matches = list.filter((x) => x.name === name);
        if (matches.length === 1) open(matches[0]);
        else if (confirmed) setWriteNote(t("The saved profile is no longer available."));
      }).catch(() => {
        if (confirmed && request === profileRequest.current) setWriteNote(t("Could not verify the saved profile."));
      });
  }

  // "New profile", "Edit <name>" and "Start <name>" from the command palette, and links from
  // other pages. The listener is registered once; it calls the latest handlers through a ref.
  const onIntent = useRef<(intent: string | null) => void>(() => undefined);
  onIntent.current = (intent) => {
    startWhenOpen.current = null;
    if (intent === "new") handleNew();
    else if (intent?.startsWith("select:")) openProfile(intent.slice("select:".length));
    else if (intent?.startsWith("confirmed-start:")) {
      const expected = consumeProfileStart(intent);
      if (expected) openProfile(expected.name, expected);
    } else if (intent?.startsWith("engine:")) setEngineFilter(intent.slice("engine:".length) as EngineKind);
  };
  useEffect(() => {
    const go = () => onIntent.current(takeIntent("profiles"));
    go();
    window.addEventListener(INTENT_EVENT, go);
    return () => window.removeEventListener(INTENT_EVENT, go);
  }, []);
  useEffect(() => {
    if (editing && editingOriginal && startWhenOpen.current === editingOriginal) {
      startWhenOpen.current = null;
      void handleStart();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, editingOriginal]);

  // Keep unsaved work in this page only. It may contain credentials in raw flags or environment.
  function holdDraft() {
    ++profileRequest.current;
    startWhenOpen.current = null;
    if (draft && baseline && (undoDraft(draft, previous) || changedFields(draft, baseline).length)) {
      const record: HeldDraft = { id: ++heldSeq.current, draft, original: editingOriginal, baseline, previous };
      setHeld((list) => [record, ...list]);
    }
    setPrevious(null);
  }

  function loadDraft(next: Draft) {
    setEditing(next.profile);
    setArgsText(next.argsText);
    setArgsDirty(next.argsDirty);
    setExtraRows(next.extraRows);
    setEnvRows(next.envRows);
    setAdvanced(next.argsText || next.extraRows.length || next.envRows.length || next.profile.allow_loader_env ? true : null);
    setErrors([]);
    setStartResult(null);
    setPresetId("");
    setCommandNotes([]);
  }

  function applyDraft(next: Draft, label: string) {
    if (draft) setPrevious({ draft, after: next, label });
    loadDraft(next);
    setCommandNotes(commandNotes);
  }

  function dismissDraft(record: HeldDraft) {
    setHeld((list) => list.filter((item) => item.id !== record.id));
  }

  function resumeDraft(record: HeldDraft) {
    holdDraft();
    dismissDraft(record);
    startWhenOpen.current = null;
    revealEditor();
    setSelectedDefault(null);
    setPrevious(record.previous);
    setBaseline(record.baseline);
    loadDraft(record.draft);
    // If a profile changed while its draft was parked, require a new name or a confirmed overwrite.
    const saved = profiles.find((p) => p.name === record.original);
    setEditingOriginal(saved && !changedFields(fromProfile(saved), record.baseline).length ? saved.name : null);
  }

  function handleNew() {
    holdDraft();
    startWhenOpen.current = null;
    revealEditor();
    setSelectedDefault(null);
    const blank = fromProfile({ name: "new-profile", ...DEFAULT_PROFILE });
    setBaseline(blank);
    loadDraft(blank);
    setEditingOriginal(null);
  }

  function openCommand({ profile, notes }: CommandImport) {
    setCommandOpen(false);
    holdDraft();
    revealEditor();
    setSelectedDefault(null);
    setBaseline(fromProfile({ name: "new-profile", ...DEFAULT_PROFILE }));
    loadDraft(fromProfile({ ...profile, name: freeName(profile.name, profiles.map((p) => p.name)) }));
    setEditingOriginal(null);
    setCommandNotes(notes);
  }

  function handleEdit(profile: Profile) {
    holdDraft();
    setSelectedDefault(null);
    revealEditor();
    const initial = fromProfile(profile);
    setBaseline(initial);
    loadDraft(initial);
    setEditingOriginal(profile.name);
  }

  /** A copy of the open profile under a free name, unsaved, to try one change against the original. */
  function handleDuplicate() {
    if (!editing) return;
    holdDraft();
    setBaseline(fromProfile({ name: "new-profile", ...DEFAULT_PROFILE }));
    revealEditor();
    setEditing({ ...editing, name: freeName(editing.name, profiles.map((p) => p.name), 2) });
    setEditingOriginal(null);
    setCommandNotes([]);
    setErrors([]);
    setStartResult(null);
  }

  function handleChange(field: string, value: unknown) {
    if (!editing) return;
    setEditing({ ...editing, [field]: value });
  }

  /** The profile as the form shows it, typed like a saved one (numbers, raw arguments split,
   *  extra flags and environment). Save and Start both use it, so Start runs what the preview
   *  shows. Null (with the problems shown) when it does not validate, or when llama-server
   *  would refuse a flag and the user does not go on. */
  async function formProfile(): Promise<Profile | null> {
    if (!editing) return null;
    if (!candidate) {
      setAdvanced(true);
      return null;
    }
    const profile = { ...candidate };
    if (argsDirty) {
      // Rust splits the raw-arguments box, so the preview and the saved profile always agree.
      const split = await uxApi.commandPreview(profile, argsText);
      if (draftRef.current !== draft) return null;
      if (split.parse_error) {
        setErrors([t("Raw arguments: {parse_error}", { parse_error: split.parse_error })]);
        return null;
      }
      if (split.parsed.length) profile.args = split.parsed;
      else delete profile.args;
    }
    const problems = await api.profileValidate(profile);
    if (draftRef.current !== draft) return null;
    if (problems.length > 0) {
      setErrors(problems);
      return null;
    }
    const refused = await refusedFlags(profile);
    if (draftRef.current !== draft) return null;
    if (refused.length > 0 && !window.confirm(t("llama-server would refuse to start with this profile:\n\n{refused}\n\nGo on anyway?", { refused: refused.map((w) => `- ${w}`).join("\n") }))) return null;
    return profile;
  }

  /** Re-read instead of inferring absence from an empty, stale or not-yet-loaded sidebar. */
  async function verifiedList(original: string | null) {
    const fresh = await readProfiles().catch(() => null);
    if (draftRef.current !== draft) return null;
    if (!fresh) {
      setErrors([t("Could not verify saved profiles. The draft is unchanged. Try again when the list is available.")]);
      return null;
    }
    if (original) {
      const saved = fresh.find((p) => p.name === original);
      if (!saved || !baseline || changedFields(fromProfile(saved), baseline).length) {
        setEditingOriginal(null);
        setErrors([t("The saved profile changed or disappeared while you were editing it. Your draft is intact. Review the saved profiles or choose a new name.")]);
        return null;
      }
    }
    return fresh;
  }

  async function finishWrite(outcome: string, partial = false) {
    const list = await readProfiles().catch(() => null);
    void refreshDefaults();
    if (partial || !list) setWriteNote(list ? outcome : t("{outcome} Could not refresh saved profiles. Reload the list to check the files.", { outcome }));
    if (draftRef.current !== draft) return;
    setEditingOriginal(null);
    if (partial || !list) return;
    setPrevious(null);
    setBaseline(null);
    setEditing(null);
    setStartResult(null);
  }

  /** `copy`: keep the original under its old name and save this one as a new profile. */
  async function handleSave(opts: { copy?: boolean } = {}) {
    if (!editing || writeLock.current || applyBusy) return;
    writeLock.current = true;
    setWriting("save");
    setWriteNote("");
    try {
      const profile = await formProfile();
      if (!profile || draftRef.current !== draft) return;
      const original = opts.copy ? null : editingOriginal;
      const fresh = await verifiedList(original);
      if (!fresh || draftRef.current !== draft || spellingClash(fresh, profile.name)) return;
      const clash = fresh.find((p) => p.name === profile.name && p.name !== original);
      if (clash && !window.confirm(t("A profile named \"{name}\" already exists. Replace it with this one?", { name: clash.name }))) return;
      await api.profileSave(profile);
      if (original && original !== profile.name) {
        try {
          await api.profileDelete(original);
        } catch {
          await finishWrite(t("Saved “{name}” but could not remove “{original}”. Check both names before trying again.", { name: profile.name, original }), true);
          return;
        }
      }
      await finishWrite(`Saved “${profile.name}”.`);
    } catch (e: unknown) {
      if (draftRef.current === draft) setErrors([errorText(e)]);
      else setWriteNote(t("The profile could not be saved. Check your unsaved drafts."));
    } finally {
      writeLock.current = false;
      setWriting(null);
    }
  }

  /** `opts`: "Use port N" or "Replace" after the start guard refused. */
  async function handleStart(opts: { port?: number; replace?: boolean } = {}) {
    if (!editing) return;
    let asked: Profile | null = null;
    try {
      const profile = await formProfile();
      if (!profile || draftRef.current !== draft) return;
      setErrors([]);
      asked = opts.port ? { ...profile, port: opts.port } : profile;
      const result = opts.replace ? await api.engineStart(asked, { replace: true }) : await api.engineStart(asked);
      if (draftRef.current === draft) setStartResult({ url: result.base_url, command: result.command ?? [], model: profile.model, engine: profile.engine, notApplied: result.not_applied ?? [], started: result });
      void trackStarted(result);
    } catch (e: unknown) {
      const error = errorText(e);
      const refusal = asked ? await refusalAfter({ engine: asked.engine, profile: asked }, error) : null;
      if (draftRef.current === draft) setStartResult({ error, refusal });
    }
  }

  async function handleStop() {
    if (!editing) return;
    try {
      await api.engineStop(editing.name);
      if (draftRef.current === draft) setStartResult(null);
    } catch (e: unknown) {
      if (draftRef.current === draft) setErrors([errorText(e)]);
    }
  }

  async function handleDelete() {
    if (!editing || editing.name !== editingOriginal || writeLock.current || applyBusy) return;
    writeLock.current = true;
    setWriting("delete");
    setWriteNote("");
    try {
      if (!await verifiedList(editingOriginal) || draftRef.current !== draft) return;
      if (!window.confirm(t("Delete profile \"{name}\"?", { name: editing.name }))) return;
      await api.profileDelete(editing.name);
      await finishWrite(`Deleted “${editing.name}”.`);
    } catch (e: unknown) {
      if (draftRef.current === draft) setErrors([errorText(e)]);
      else setWriteNote(t("The profile could not be deleted. Check your saved profiles."));
    } finally {
      writeLock.current = false;
      setWriting(null);
    }
  }

  function renderEditor() {
    if (!editing && selectedDefault) {
      const d = selectedDefault;
      return (
        <DefaultDetail
          key={d.id}
          d={d}
          family={defaults?.families.find((f) => f.id === d.family)}
          status={defaults?.status.find((x) => x.id === d.id)}
          engines={engines}
          library={library}
          modelPathFor={modelPathFor}
          busy={applyBusy || !!writing}
          result={applyResult}
          onApply={(model, start) => void applyDefault(d, model, start)}
          onDuplicate={(model) => duplicateDefault(d, model)}
          onHide={() => void hideDefault(d)}
          onOptimize={(model) => {
            const fam = defaults?.families.find((f) => f.id === d.family);
            openOptimize(d.engine, model, fam?.goal ?? "chat", fam?.agents ?? null, autoValue(d.profile.context), undefined);
          }}
          onOpenProfile={openProfile}
          onIntegrations={() => goTo("integrations")}
        />
      );
    }
    if (!editing) {
      return (
        <EmptyState icon="profiles" title={t("No profile selected")}>
          {t("Pick one of your profiles to edit it, start its engine or delete it, or a built-in default to see what it changes and apply it.")}
        </EmptyState>
      );
    }
    const e = editing;
    const exists = editingOriginal === e.name && profiles.some((p) => p.name === editingOriginal);
    const meta = engineMeta(e.engine);
    const fromDefault = defaults?.defaults.find((d) => d.id === e.name);
    const fromStatus = defaults?.status.find((x) => x.id === e.name);
    const renaming = !!editingOriginal && editingOriginal !== e.name;
    const engineChoices = ENGINE_OPTIONS.includes(e.engine) ? ENGINE_OPTIONS : [...ENGINE_OPTIONS, e.engine];
    const takesPath = GGUF_ENGINES.includes(e.engine);
    const localIds = [...new Set(engines.filter((x) => x.running && x.kind === e.engine)
      .flatMap((x) => x.models.filter((m) => !m.embedding && !m.remote).map((m) => m.id)))];
    const files = library.filter((f) => runnableFile(f) && /\.gguf$/i.test(f.file_name));
    const installed = e.engine === "llamaswap" ? [] : takesPath ? files.map((f) => ({ id: f.path, label: f.file_name })) : localIds.map((id) => ({ id, label: id }));
    const presets = defaults?.defaults.filter((d) => d.engine === e.engine && !defaults.status.some((x) => x.id === d.id && x.hidden)) ?? [];
    const preset = presets.find((d) => d.id === presetId);
    const invalid = (field: string) => {
      const i = errorFor(errors, field);
      return i < 0 ? {} : { "aria-invalid": true, "aria-describedby": `profile-error-${i}` };
    };
    // Ctrl+S saves and Ctrl+Enter starts from anywhere in the editor, the Advanced box included.
    const onKeys = (ev: React.KeyboardEvent) => {
      if ((ev.target as HTMLElement).closest('[role="dialog"]')) return;
      const mod = ev.ctrlKey || ev.metaKey;
      if (!mod || ev.altKey) return;
      if (ev.key.toLowerCase() === "s") {
        ev.preventDefault();
        if (!writing) void handleSave();
      } else if (ev.key === "Enter" && exists && !renaming) {
        ev.preventDefault();
        void handleStart();
      }
    };
    return (
      <Card className="profile-editor" onKeyDown={onKeys}>
        <div className="card-head">
          <EngineIcon {...meta} size={32} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2>{editingOriginal ? t("Edit profile") : t("New profile")}</h2>
            <div className="small muted">{t("Choose a model and the settings to use each time it starts.")}</div>
          </div>
          {fromDefault && exists && (
            <Badge tone={fromStatus?.changed ? "warn" : "accent"} title={fromStatus?.changed ? t("Changed since it was made from the built-in default") : t("Made from a built-in default")}>
              {fromStatus?.changed ? t("Changed default") : t("From a default")}
            </Badge>
          )}
        </div>

        {draft && baseline && (
          <DraftReview key={opening} profiles={profiles} draft={draft} baseline={baseline} original={editingOriginal}
            previous={previous} apply={applyDraft} />
        )}

        {commandNotes.length > 0 && (
          <div style={{ marginBottom: 16 }}>
            <Notice>
              <ul aria-label={t("About this command")} style={{ margin: 0, paddingLeft: 18, overflowWrap: "anywhere" }}>
                {commandNotes.map((n) => <li key={n}>{n}</li>)}
              </ul>
            </Notice>
          </div>
        )}

        <form
          id="profile-form"
          className="stack-lg"
          onSubmit={(ev) => {
            ev.preventDefault();
            void handleSave();
          }}
        >
          <fieldset className="card-section" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="fieldset-title">{t("Identity")}</legend>
            <div className={installed.length ? "form-2" : "form-3"}>
              <Field label={t("Name")} hint={renaming ? t("Save renames {editingOriginal}; Save as copy keeps it.", { editingOriginal }) : undefined}>
                <input ref={nameRef} type="text" value={e.name} onChange={(ev) => handleChange("name", ev.target.value)} {...invalid("name")} />
              </Field>
              <Field label={t("Engine")} help={<HelpTip term="engine" />}>
                <select value={e.engine} onChange={(ev) => { setPresetId(""); handleChange("engine", ev.target.value); }}>
                  {engineChoices.map((k) => (
                    <option key={k} value={k}>
                      {ENGINE_NAMES[k]}
                    </option>
                  ))}
                </select>
              </Field>
              {installed.length > 0 && (
                <Field label={t("Installed models")}>
                  <select value={installed.some((m) => m.id === e.model) ? e.model : ""} onChange={(ev) => handleChange("model", ev.target.value)}>
                    <option value="">{takesPath ? t("Choose a library file") : t("Choose a local model")}</option>
                    {installed.map((m) => <option key={m.id} value={m.id} title={m.id}>{m.label}</option>)}
                  </select>
                </Field>
              )}
              <Field label={t("Model")} help={<HelpTip term="model" />} hint={errorFor(errors, "model") >= 0 ? undefined : takesPath ? t("GGUF file path") : e.engine === "llamaswap" ? t("Path to the llama-swap YAML configuration file") : t("You can also enter an engine model ID.")}>
                <input type="text" value={e.model} placeholder={e.engine === "llamaswap" ? t("config.yaml") : t("Model id or file")} list={takesPath ? "profile-model-files" : undefined} onChange={(ev) => handleChange("model", ev.target.value)} {...invalid("model")} />
              </Field>
              {takesPath && (
                <datalist id="profile-model-files">
                  {files.map((f) => <option key={f.path} value={f.path}>{f.file_name}</option>)}
                </datalist>
              )}
            </div>
            {takesPath && draft && (
              <ModelPaths profile={e} files={library} scan={scan} onRefresh={() => void refreshLibrary()}
                onSelect={(field, path) => applyDraft({ ...draft, profile: { ...e, [field]: path } }, t("Undo path change"))} />
            )}
          </fieldset>

          {!editingOriginal && presets.length > 0 && (
            <div className="profile-preset">
              <Field label={t("Task preset")}>
                <select value={preset?.id ?? ""} onChange={(ev) => setPresetId(ev.target.value)}>
                  <option value="">{t("Choose a starting point (optional)")}</option>
                  {presets.map((d) => <option key={d.id} value={d.id}>{defaults?.families.find((f) => f.id === d.family)?.title ?? d.title}</option>)}
                </select>
              </Field>
              {preset && (
                <>
                  <Button onClick={() => {
                    applyDraft(fromProfile({ ...preset.profile, name: e.name, model: e.model }), t("Undo preset"));
                  }}>{t("Use preset")}</Button>
                  <p className="small muted">{t("{tradeoff} Replaces draft settings including advanced options. Keeps your name and model.", { tradeoff: fromData(preset.tradeoff) })}</p>
                </>
              )}
            </div>
          )}

          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="fieldset-title">{t("Runtime")}</legend>
            <div className="form-3">
              <AutoNumberField
                label={t("Context")}
                help={<HelpTip term="context" />}
                value={e.context}
                onChange={(v) => handleChange("context", v)}
                autoHint={t(AUTO_CONTEXT_HINT[e.engine] ?? msg("Auto: the engine's default"))}
              />
              <AutoNumberField
                label={t("Parallel")}
                help={<HelpTip term="parallel" />}
                value={e.parallel}
                onChange={(v) => handleChange("parallel", v)}
                autoHint={t(AUTO_SLOTS_HINT[e.engine] ?? msg("Auto: the engine's default"))}
              />
              <GpuLayersField value={e.gpu_layers} onChange={(v) => handleChange("gpu_layers", v)} help={<HelpTip term="offload" />} />
              <CacheControls profile={e} onChange={handleChange} />
              <ExpertsField profile={e} onChange={handleChange} />
              <Field label={t("Flash attention")} help={<HelpTip term="flash-attention" />}>
                <select value={e.flash_attention == null ? "" : String(e.flash_attention)} onChange={(ev) => handleChange("flash_attention", ev.target.value === "" ? null : ev.target.value === "true")}>
                  {FLASH_ATTENTION_OPTIONS.map((opt) => (
                    <option key={opt == null ? "default" : String(opt)} value={opt == null ? "" : String(opt)}>
                      {opt == null ? t("engine default") : opt ? t("on") : t("off")}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t("Port")} help={<HelpTip term="port" />}>
                <input type="number" value={e.port ?? ""} placeholder={t("engine default")} onChange={(ev) => handleChange("port", ev.target.value === "" ? null : Number(ev.target.value))} {...invalid("port")} />
              </Field>
            </div>
            {e.engine === "llamacpp" && (
              <div style={{ marginTop: 12 }}>
                <Toggle
                  label={t("Own server")}
                  hint={e.own_server ? t("Starts its own llama-server, on the port above when one is set.") : t("Loads into the llama.cpp router: every tool uses one URL and picks this profile by its name. The port above is not used.")}
                  checked={!!e.own_server}
                  onChange={(ev) => handleChange("own_server", ev.target.checked)}
                />
              </div>
            )}
          </fieldset>

          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="fieldset-title">{t("Performance")}</legend>
            <PerformanceFields key={editingOriginal ?? "new"} profile={e} onChange={handleChange} isExpert={isExpert} />
          </fieldset>

          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="fieldset-title">{t("Generation")}</legend>
            <div className="form-3">
              <Field label={t("Thinking")} help={<HelpTip term="thinking" />}>
                <select value={e.thinking} onChange={(ev) => handleChange("thinking", ev.target.value)}>
                  {THINKING_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {t(opt)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t("Temperature")} help={<HelpTip term="temperature" />}>
                <input type="number" step="0.1" value={e.temperature ?? ""} placeholder={t("engine default")} onChange={(ev) => handleChange("temperature", ev.target.value === "" ? null : Number(ev.target.value))} {...invalid("temperature")} />
              </Field>
            </div>
            <SamplingFields key={opening} profile={e} onChange={handleChange} />
          </fieldset>
        </form>

        <div className="card-section" style={{ marginTop: 20 }}>
          <Toggle
            label={t("Show advanced options")}
            hint={t("Raw arguments, extra flags, environment variables and the exact command line.")}
            checked={advanced}
            onChange={(ev) => setAdvanced(ev.target.checked)}
          />
        </div>
        {advanced && (
          <div style={{ marginTop: 16 }}>
            <AdvancedEditor
              profile={e}
              command={command}
              blocked={!!issues.length}
              argsText={argsText}
              onArgsText={(entry) => { setArgsText(entry); setArgsDirty(entry !== joinArgs(e.args)); }}
              extraRows={extraRows}
              onExtraRows={setExtraRows}
              envRows={envRows}
              onEnvRows={setEnvRows}
            />
            {(e.allow_loader_env || envRows.some((r) => loaderEnvVar(r.key))) && (
              <div style={{ marginTop: 12 }}>
                <Toggle
                  label={t("Allow PATH and library variables")}
                  hint={t("Lets this profile set PATH, LD_LIBRARY_PATH and similar variables, which change which programs and libraries the engine loads. Turn it on only for a build you trust. Imported profiles never keep it.")}
                  checked={!!e.allow_loader_env}
                  onChange={(ev) => handleChange("allow_loader_env", ev.target.checked)}
                />
              </div>
            )}
          </div>
        )}

        <div style={{ marginTop: 20 }}>
          {issues.length > 0 ? (
            <Notice tone="error">
              <strong>{t("Review advanced options")}</strong>
              <ul>{issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>
            </Notice>
          ) : previewProfile ? (
            <EffectPanel profile={previewProfile} modelPath={modelPathFor(e.engine, e.model)} showCommand={!advanced} />
          ) : command.error || command.preview?.parse_error ? (
            !advanced && <Notice tone="error">{t("Open advanced options to resolve the command preview.")}</Notice>
          ) : <p className="small muted">{t("Checking raw arguments...")}</p>}
        </div>
        {e.engine === "lmstudio" && exists && e.model.trim() !== "" && (
          <div style={{ marginTop: 12 }}>
            <LmStudioLoaded profile={buildProfile(e)} refreshKey={startResult} />
          </div>
        )}

        {errors.length > 0 && (
          <div style={{ marginTop: 16 }}>
            <Notice tone="error">
              <ul>
                {errors.map((err, i) => (
                  <li key={i} id={`profile-error-${i}`}>{err}</li>
                ))}
              </ul>
            </Notice>
          </div>
        )}
        {startResult && "refusal" in startResult && startResult.refusal ? (
          <div style={{ marginTop: 16 }}>
            <RefusalNote refusal={startResult.refusal} onUsePort={(port) => void handleStart({ port })} onReplace={() => void handleStart({ replace: true })} />
          </div>
        ) : startResult && (
          <div style={{ marginTop: 16 }}>
            <Notice tone={"url" in startResult ? "success" : "error"}>
              {"url" in startResult ? (
                <div className="stack" style={{ gap: 6 }}>
                  {startResult.engine === "ollama" ? (
                    <span>{rich("Ollama is running at {url}.", { url: <code className="mono">{startResult.url}</code> })}{startResult.model ? <>{" "}{rich("It loads {model} on the first request.", { model: <strong>{startResult.model}</strong> })}</> : null}</span>
                  ) : (
                    <span>{rich("Running: {model} loaded into {engine_names} at {url}.", { model: <strong title={startResult.model || undefined}>{startResult.model ? baseName(startResult.model) : t("no model")}</strong>, engine_names: ENGINE_NAMES[startResult.engine], url: <code className="mono">{startResult.url}</code> })}</span>
                  )}
                  <StartedNote started={startResult.started} inline />
                  {startResult.notApplied.length > 0 && (
                    <span className="small">{t("Not applied by {engine_names}: {notApplied}.", { engine_names: ENGINE_NAMES[startResult.engine], notApplied: startResult.notApplied.join("; ") })}</span>
                  )}
                  {startResult.command.length > 0 && <code className="mono small">{startResult.command.join(" ")}</code>}
                  <div className="row" style={{ gap: 8 }}>
                    <Button size="sm" icon="link" onClick={() => goTo("integrations")}>{t("Connect a tool")}</Button>
                    <Button size="sm" icon="chat" onClick={() => goTo("chat")}>{t("Chat with it")}</Button>
                  </div>
                </div>
              ) : t("Error: {error}", { error: startResult.error })}
            </Notice>
          </div>
        )}

        <div className="card-foot wrap" style={{ marginTop: 20 }}>
          <Button type="submit" form="profile-form" variant="primary" icon="check" loading={writing === "save"} disabled={!!writing || applyBusy} title={t("Save ({MOD}+S)", { MOD })}>
            {renaming ? t("Rename") : t("Save")}
          </Button>
          {renaming && (
            <Button icon="copy" disabled={!!writing || applyBusy} onClick={() => void handleSave({ copy: true })} title={t("Keep {editingOriginal} and save this as a new profile", { editingOriginal })}>{t("Save as copy")}</Button>
          )}
          {exists && !renaming && (
            <>
              <Button icon="play" onClick={() => void handleStart()} title={t("Start ({MOD}+Enter)", { MOD })}>{t("Start")}</Button>
              <Button icon="stop" onClick={handleStop}>{t("Stop")}</Button>
              <Button icon="copy" variant="ghost" onClick={handleDuplicate} title={t("A copy under a new name, to try one change against this profile")}>{t("Duplicate")}</Button>
              <Button
                icon="zap"
                variant="ghost"
                onClick={() => {
                  const slots = autoValue(e.parallel);
                  openOptimize(e.engine, e.model, goalFor(e), slots != null && slots > 1 ? slots : null, autoValue(e.context), e.name);
                }}
              >
                {t("Open in Optimize")}
              </Button>
              <span className="spacer" />
              <Button variant="danger" icon="trash" disabled={!!writing || applyBusy} loading={writing === "delete"} onClick={handleDelete}>{t("Delete")}</Button>
            </>
          )}
        </div>
      </Card>
    );
  }

  const q = query.trim().toLowerCase();
  const shownProfiles = profiles.filter((p) => (engineFilter === "all" || p.engine === engineFilter) && (!q || p.name.toLowerCase().includes(q) || p.model.toLowerCase().includes(q)));
  const hiddenCount = defaults?.status.filter((x) => x.hidden).length ?? 0;
  const changedCopies = (defaults?.status ?? []).filter((x) => x.changed && x.copy).map((x) => x.copy as string);

  return (
    <div className="page">
      <PageHeader
        title={t("Profiles")}
        description={showGuidance ? t("Save launch settings for a model or try a built-in preset.") : undefined}
        actions={
          <>
            <Button icon="refresh" onClick={() => setRestoreOpen(true)}>{t("Restore defaults")}</Button>
            <Button onClick={() => setCommandOpen(true)}>{t("From a command")}</Button>
            <Button icon="plus" onClick={handleNew}>{t("New profile")}</Button>
          </>
        }
      />

      {writeNote && <Notice tone="warn">{writeNote}</Notice>}
      {listFailed && <Notice tone="warn">{t("The saved profile list is unavailable.")}{" "}<Button size="sm" onClick={() => void readProfiles().catch(() => null)}>{t("Reload profiles")}</Button></Notice>}
      {restoreMsg && <div style={{ marginBottom: 16 }}><Notice tone="success">{restoreMsg}</Notice></div>}

      <div className="split-left profiles-layout">
        <div className="stack profiles-side" style={{ gap: 18 }}>
        <label className="profiles-filter">
          <span>{t("Engine")}</span>
          <select aria-label={t("Show profiles for")} value={engineFilter} onChange={(ev) => setEngineFilter(ev.target.value as EngineKind | "all")}>
            <option value="all">{t("All engines")}</option>
            {ENGINE_OPTIONS.map((k) => <option key={k} value={k}>{ENGINE_NAMES[k]}</option>)}
          </select>
        </label>
        <HeldDrafts drafts={held} onResume={resumeDraft} onDismiss={dismissDraft} />
        <section aria-label={t("Saved profiles")} className="stack" style={{ gap: 8 }}>
          <div className="side-head"><h2>{t("Your profiles")}</h2>{loaded && <span className="small subtle num">{shownProfiles.length}</span>}</div>
          {profiles.length > 3 && (
            <input type="search" aria-label={t("Filter your profiles")} placeholder={t("Filter by name or model")} value={query} onChange={(ev) => setQuery(ev.target.value)} />
          )}
          {!loaded ? (
            [0, 1].map((i) => <Skeleton key={i} height={64} />)
          ) : shownProfiles.length === 0 ? (
            <EmptyState icon="profiles" title={profiles.length === 0 ? t("No profiles of your own yet") : q ? t("No profile matches") : t("None for this engine")} compact>
              {t("Apply or duplicate a built-in default below, create one with New profile or From a command, or save one from Optimize.")}
            </EmptyState>
          ) : (
            shownProfiles.map((p) => {
              const meta = engineMeta(p.engine);
              return (
                <button
                  key={p.name}
                  type="button"
                  className="profile-item"
                  aria-pressed={editingOriginal === p.name}
                  onClick={() => handleEdit(p)}
                >
                  <EngineIcon {...meta} size={34} />
                  <span className="info">
                    <span className="name">{p.name}</span>
                    <span className="meta">
                      <span>{ENGINE_NAMES[p.engine]}</span>
                      <span className="truncate">{p.model}</span>
                    </span>
                    <span className="meta">
                      <span className="num">{t("{context} ctx x {parallel}", { context: shortContext(p.context), parallel: autoValue(p.parallel) ?? t("Auto") })}</span>
                      <span>{t("thinking {thinking}", { thinking: t(p.thinking) })}</span>
                    </span>
                  </span>
                  {p.port != null && <Badge>:{p.port}</Badge>}
                </button>
              );
            })
          )}
        </section>

        {defaults && (
          <section aria-label={t("Built-in defaults")} className="stack" style={{ gap: 8 }}>
            <div className="side-head">
              <h2>{t("Built-in defaults")}</h2>
              {hiddenCount > 0 && (
                <button type="button" className="link-button small" onClick={() => setRestoreOpen(true)}>{t("{hiddenCount} hidden", { hiddenCount })}</button>
              )}
            </div>
            <ForNewcomers><p className="small muted" style={{ margin: 0 }}>{t("Read-only templates from measured settings. Pick one to see what it changes, then apply it with a model or duplicate it to edit.")}</p></ForNewcomers>
            <DefaultsList
              families={defaults.families}
              defaults={defaults.defaults}
              status={defaults.status}
              engine={engineFilter}
              selected={selectedDefault?.id ?? null}
              onSelect={selectDefault}
            />
          </section>
        )}
        </div>

        <section aria-label={t("Profile editor")} tabIndex={-1} className="profiles-editor-slot" ref={editorRef}>{renderEditor()}</section>
      </div>

      {commandOpen && <CommandImportDialog onClose={() => setCommandOpen(false)} taken={profiles.map((p) => p.name)} onRead={openCommand}
        onSaved={(names) => { setRestoreMsg(`Saved ${names.join(", ")}.`); void readProfiles().catch(() => null); }} />}

      {restoreOpen && (
        <Modal
          title={t("Restore defaults")}
          onClose={() => setRestoreOpen(false)}
          footer={
            <>
              <Button onClick={() => setRestoreOpen(false)}>{t("Cancel")}</Button>
              <Button variant="primary" icon="refresh" onClick={() => void restoreDefaults()}>{t("Restore")}</Button>
            </>
          }
        >
          <div className="stack" style={{ gap: 10 }}>
            <p className="small">{t("Brings back every built-in default you hid, and resets your profiles made from a default whose settings you changed. Their model stays; nothing else is touched.")}</p>
            {hiddenCount === 0 && changedCopies.length === 0 ? (
              <Notice>{t("Nothing to restore: every built-in default is showing and unchanged.")}</Notice>
            ) : (
              <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                {hiddenCount > 0 && <li>{hiddenCount === 1 ? t("{hiddenCount} hidden default shown again", { hiddenCount }) : t("{hiddenCount} hidden defaults shown again", { hiddenCount })}</li>}
                {changedCopies.map((n) => <li key={n}>{rich("Reset {n} to its default settings", { n: <strong>{n}</strong> })}</li>)}
              </ul>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
