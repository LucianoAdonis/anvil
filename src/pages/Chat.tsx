import { msg, rich, t, useLang } from "../lib/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api, chatApi, ENGINE_NAMES, toolsApi,
  type ChatAttachment, type ChatDelta, type ChatFolder, type ChatLibrary, type ChatSettings, type ChatStats, type ChatSummary,
  type EngineStatus, type JobDoneEvent, type ModelCaps, type SavedChat, type StoredMessage,
  type ChatTools, type LoopEvent, type RichMessage, type Skill, type ToolSupport, type ToolsDone, type ToolsEvent,
  type ChatPreset, type ChatPresetView, type Delivery, type ContextBreakdown, type AnswerVersion,
} from "../lib/api";
import { keptAnswers, showAnswer } from "../lib/answers";
import { applyPreset, effectiveExtras, mergeSuggestions, parseSuggestionValue, presetFromSettings, textOnly } from "../lib/chatPresets";
import { ReplySuggestions } from "../components/chat/ReplySuggestions";
import { refreshEngines, useEngineStatus } from "../lib/engineStatus";
import { currentPreset, PresetPicker, PresetsModal, ReadingCard, SetupCard } from "../components/chat/ChatPresets";
import { activeMemories, effectiveSettings, estimateTokens, imageTokens, newId, planRequest, roomForAttachment, titleFrom } from "../lib/chatPrompt";
import { displayTitle, focusMode, headerControls, lastChat, looksLikePath, modelLabel, resolveAvatars, type HeaderControls } from "../lib/chatView";
import { readAttachment, readScan } from "../lib/attachments";
import { fromData } from "../lib/fromData";
import { partsFor, sentTo } from "../lib/sourceFolder";
import { SourceFolderBar } from "../components/chat/SourceFolder";
import { documentKind, keepRelevant, keepStart, MAX_SCAN_PAGES, pageCount, pagesLabel, ScannedPdf } from "../lib/documents";
import { errorText, num } from "../lib/format";
import { ForNewcomers, useExperience } from "../lib/experience";
import { INTENT_EVENT, takeIntent } from "../lib/intents";
import { parseModelIntent } from "../lib/nav";
import { Button, Icon, Menu, Modal, Notice, PageHeader, useToast, type MenuEntry } from "../components/ui";
import { ChatList, type ChatListActions } from "../components/chat/ChatList";
import { ChatSettingsPanel, ModelOptions } from "../components/chat/ChatSettingsPanel";
import { Composer } from "../components/chat/Composer";
import { useChatDrafts } from "../components/chat/useChatDrafts";
import { identifyMessages, useChatIndex } from "../components/chat/useChatIndex";
import "../components/chat/workspace.css";
import { LibraryPanel, type LibraryTab } from "../components/chat/LibraryPanel";
import { BranchReview, relatives } from "../components/chat/BranchReview";
import { BranchDialog } from "../components/chat/BranchDialog";
import { ThreadNavigator } from "../components/chat/ThreadNavigator";
import { CHAT_JOBS, jobOf, needsText, titleText, withJob, type ChatJob } from "../lib/chatJobs";
import { MessageView } from "../components/chat/MessageView";
import { LoadModel, StartEngine, loadsOnDemand } from "../components/chat/StartEngine";
import { CompareAnswers } from "../components/chat/CompareAnswers";
import { useDocumentNotes } from "../components/chat/useDocumentNotes";
import { useVisionFile } from "../components/chat/useVisionFile";
import { ChatToolsCard, chatToolServers, skillOffers, type EnabledServer } from "../components/tools/ChatToolsCard";

const FIRST_PROMPTS = [
  msg("What can I cook with rice, eggs and carrots?"),
  msg("Help me write a thank-you note to a friend."),
  msg("Why does the moon change shape?"),
];

const SIDE_KEY = "anvil.chat.side";

function blankChat(folderId: string | null): SavedChat {
  return { id: newId(), title: "New chat", folder_id: folderId, pinned: false, created_at: "", updated_at: "", settings: {}, messages: [] };
}

function nowIso() {
  return new Date().toISOString();
}

function readSide(): boolean {
  try {
    const v = window.localStorage.getItem(SIDE_KEY);
    if (v !== null) return v === "1";
  } catch { /* storage unavailable */ }
  return typeof window.matchMedia !== "function" || !window.matchMedia("(max-width: 1440px)").matches;
}

function parseStats(value: string | null): ChatStats | null {
  try {
    const p = JSON.parse(value ?? "null");
    if (p && typeof p === "object") {
      const num = (x: unknown) => (typeof x === "number" ? x : null);
      return { ttft_s: num(p.ttft_s), seconds: num(p.seconds) ?? 0, completion_tokens: num(p.completion_tokens), tokens_per_s: num(p.tokens_per_s), finish_reason: typeof p.finish_reason === "string" ? p.finish_reason : null, ...(typeof p.moved_to_reasoning === "number" ? { moved_to_reasoning: p.moved_to_reasoning } : {}) };
    }
  } catch { /* not JSON stats */ }
  return null;
}

/** A running suggested-replies request (`chat_suggest`), cancelable. */
interface SuggestRun {
  id: number | null;
  chatId: string;
  msgId: string;
  cancelled: boolean;
  /** Asked by "More": add to the suggestions already shown instead of replacing them. */
  more?: boolean;
}

/** Stats of a reply with no speed figures (a tool run): only what filled its context. */
const NO_STATS: ChatStats = { ttft_s: null, seconds: 0, completion_tokens: null, tokens_per_s: null, finish_reason: null };

/** A model other than the chat's, asked for one answer. */
interface OtherModel { engineUrl: string; model: string; context: number | null; remote: boolean }

interface RunningJob {
  id: number | null;
  chatId: string;
  msgId: string;
  /** "tools": a tool-loop run (toolsApi.agentRun) instead of a plain stream. */
  kind?: "chat" | "tools";
  /** What filled the context for this reply, stored with its stats. */
  context?: ContextBreakdown;
}

/** Add a skill's procedure to the system prompt of a tool run. */
export function withSkill(messages: RichMessage[], skill: Skill | null): RichMessage[] {
  if (!skill) return messages;
  const text = `Skill: ${skill.name}\n${skill.prompt}\n\nFill the {placeholders} from the user's message.`;
  const first = messages[0];
  if (first?.role === "system" && typeof first.content === "string") {
    return [{ role: "system", content: `${first.content}\n\n${text}` }, ...messages.slice(1)];
  }
  return [{ role: "system", content: text }, ...messages];
}

/** Save a streaming reply at most this often, so a closed window keeps most of it. */
const STREAM_SAVE_MS = 2500;

export default function Chat({ onNavigate, active = true }: {
  onNavigate?: (page: "engines") => void;
  /** False while another page is shown: the shell keeps Chat mounted so a reply keeps streaming. */
  active?: boolean;
}) {
  useLang();
  const notify = useToast();
  const { showBasics } = useExperience();
  const [engines, setEngines] = useState<EngineStatus[]>([]);
  const [detected, setDetected] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [summaries, setSummaries] = useState<ChatSummary[]>([]);
  const [query, setQuery] = useState("");
  const [library, setLibrary] = useState<ChatLibrary>({ folders: [], memories: [] });
  const [chat, setChat] = useState<SavedChat>(() => blankChat(null));
  const { input, attachments, editingId, drafts, setInput, setAttachments, editDraft, clearDraft: finishDraft, rememberBlank,
    put: putDraft, peek: peekDraft } = useChatDrafts(chat.id);
  // A slow read must not land in a new composition, even if the chat and edit IDs match.
  const composition = useRef(0);
  const clearDraft = useCallback(() => {
    ++composition.current;
    finishDraft();
  }, [finishDraft]);
  const index = useChatIndex();
  const { toggleBookmark, trimBookmarks } = index;
  const bookmarks = index.bookmarks.get(chat.id);
  const bookmark = useCallback((m: StoredMessage) => toggleBookmark(chat.id, m.id), [chat.id, toggleBookmark]);
  const [threadFind, setThreadFind] = useState<string | null>(null);
  const [threadTarget, setThreadTarget] = useState<string | null>(null);
  const findRef = useRef<HTMLInputElement | null>(null);
  /** The reply whose answers are shown side by side. */
  const [comparing, setComparing] = useState<string | null>(null);
  const [branchId, setBranchId] = useState<string | null>(null);
  const [reviewBranches, setReviewBranches] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  /** The document whose text is being taken out: a long PDF needs a few seconds. */
  const [reading, setReading] = useState<string | null>(null);
  // PDFs attached as text that also have pages which are only pictures.
  const [halfScans, setHalfScans] = useState<{ file: File; pages: number[] }[]>([]);
  const [job, setJob] = useState<RunningJob | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [caps, setCaps] = useState<ModelCaps | null>(null);
  const [showSide, setShowSide] = useState(readSide);
  const [showList, setShowList] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState<{ tab: LibraryTab; folder: ChatFolder | null } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ChatSummary | null>(null);
  const [moveTarget, setMoveTarget] = useState<ChatSummary | null>(null);
  const [startOpen, setStartOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [toolsRevision, setToolsRevision] = useState<string>();
  const [toolServers, setToolServers] = useState<EnabledServer[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [toolSupport, setToolSupport] = useState<ToolSupport | null>(null);
  const [toolStatus, setToolStatus] = useState<string | null>(null);
  const [focus, setFocus] = useState(focusMode.get);
  const [header, setHeader] = useState<HeaderControls>(headerControls.get);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  const [folderDelete, setFolderDelete] = useState<ChatFolder | null>(null);
  const [presetView, setPresetView] = useState<ChatPresetView | null>(null);
  const [presetsOpen, setPresetsOpen] = useState<{ draft: ChatPreset | null } | null>(null);
  /** The reply being revealed at a reading pace, or delivered whole after a delay. */
  const [paced, setPaced] = useState<{ msgId: string; tps: number; delivery?: Delivery | null } | null>(null);
  const [suggesting, setSuggesting] = useState<{ chatId: string; msgId: string; more?: boolean } | null>(null);
  const suggestRef = useRef<SuggestRun | null>(null);
  const earlySuggestRef = useRef<JobDoneEvent[]>([]);
  const presetViewRef = useRef(presetView);
  presetViewRef.current = presetView;
  const pacedRef = useRef(paced);
  pacedRef.current = paced;
  const toolEventsRef = useRef<LoopEvent[]>([]);
  const earlyToolsRef = useRef<(ToolsEvent | ToolsDone)[]>([]);
  /** Chat events that arrive before chatApi.stream resolves with the job id (an instant reply
   *  or error). Without this the reply's done event was dropped and Send stayed disabled. */
  const earlyChatRef = useRef<({ delta: ChatDelta } | { done: JobDoneEvent })[]>([]);

  const chatRef = useRef(chat);
  const openSeq = useRef(0);
  const listSeq = useRef(0);
  const jobRef = useRef<RunningJob | null>(null);
  const bufRef = useRef({ content: "", reasoning: "" });
  const queryRef = useRef(query);
  queryRef.current = query;
  const threadRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const importRef = useRef<HTMLInputElement | null>(null);
  const stickRef = useRef(true);
  const lastSaveRef = useRef(0);
  const activeRef = useRef(active);
  activeRef.current = active;

  const setCurrent = useCallback((next: SavedChat) => {
    if (next.id !== chatRef.current.id) {
      ++composition.current;
      rememberBlank(chatRef.current);
      next = identifyMessages(next);
      trimBookmarks(next.id, next.messages);
      setThreadFind(null);
      setThreadTarget(null);
      setBranchId(null);
      setComparing(null);
      setReviewBranches(false);
      ++openSeq.current;
    }
    chatRef.current = next;
    setChat(next);
  }, [rememberBlank, trimBookmarks]);

  const refreshList = useCallback((q?: string) => {
    // A failed list must not read as "all chats gone": say it.
    const term = (q ?? queryRef.current).trim();
    const seq = ++listSeq.current;
    const current = () => seq === listSeq.current && term === queryRef.current.trim();
    chatApi.list(term || null)
      .then(list => { if (current()) setSummaries(list); })
      .catch((e) => { if (current()) setSendError(t("Could not load the chat list: {why}", { why: errorText(e) })); });
  }, []);

  /** Store a chat; the stored dates and title flow back into the open chat without touching its messages. */
  const persist = useCallback((c: SavedChat, quiet = false) => {
    lastSaveRef.current = Date.now();
    chatApi.save(c)
      .then((saved) => {
        if (chatRef.current.id === saved.id) {
          const cur = chatRef.current;
          setCurrent({ ...cur, created_at: saved.created_at, updated_at: saved.updated_at });
          lastChat.set(saved.id);
        }
        if (!quiet) refreshList();
      })
      .catch((e) => setSendError(t("Could not save this chat: {why}", { why: errorText(e) })));
  }, [refreshList, setCurrent]);

  const detect = useCallback(async (): Promise<EngineStatus[]> => {
    // Through the shared store: one sweep for every view, not a second one of Chat's own.
    try {
      const snap = await refreshEngines({ force: true });
      if (snap.error && !snap.detected?.length) throw snap.error;
      const running = (snap.detected ?? []).filter((e) => e.running);
      setEngines(running);
      setDetectError(null);
      return running;
    } catch (e) {
      setDetectError(errorText(e));
      return [];
    } finally {
      setDetected(true);
    }
  }, []);

  // An engine started or stopped elsewhere shows up in the picker without a reload: every view
  // reads the shared engine state (src/lib/engineStatus.ts).
  const shared = useEngineStatus({ watch: false });
  useEffect(() => {
    if (!shared.detected) return;
    setEngines(shared.detected.filter((e) => e.running));
  }, [shared.detected]);

  // Engines, chats and the library on mount, and the chat that was open last time.
  useEffect(() => {
    void detect();
    refreshList("");
    const last = lastChat.get();
    if (last) {
      const seq = ++openSeq.current;
      chatApi.get(last)
        .then((c) => {
          // Only if nothing else was opened, typed or picked meanwhile.
          if (seq !== openSeq.current || !c || c.id !== last || peekDraft(chatRef.current.id) || chatRef.current.created_at || chatRef.current.messages.length || chatRef.current.settings.engine_url) return;
          setCurrent(c);
        })
        .catch(() => { if (seq === openSeq.current) lastChat.set(null); });
    }
    chatApi.library().then(setLibrary).catch(() => {});
    // Presets and the app defaults; a blank chat starts from the default preset, if one is set.
    chatApi.presets()
      .then((v) => {
        setPresetView(v);
        const p = v.presets.find((x) => x.id === v.defaults.new_chat_preset);
        const cur = chatRef.current;
        // A blank chat, or one that only has an engine and model picked (Home's Chat action).
        const untouched = Object.keys(cur.settings).every((k) => k === "engine_url" || k === "model");
        if (p && !cur.created_at && cur.messages.length === 0 && untouched) setCurrent({ ...cur, settings: applyPreset(cur.settings, p) });
      })
      .catch(() => {});
  }, [detect, refreshList, setCurrent, peekDraft]);

  // Chat stays mounted between pages. Refresh server permissions and skill choices
  // on return, and bind new tool requests to the settings the user could inspect.
  useEffect(() => {
    if (!active) return;
    let live = true;
    toolsApi.view().then(v => {
      if (!live) return;
      setToolsRevision(v.revision);
      setToolServers(v.config.servers.filter(s => s.enabled && !v.problems[s.id]?.length).map(s => {
        const e = v.catalog.servers.find(x => x.id === s.id);
        return { id: s.id, name: e?.name ?? s.custom?.name ?? s.id, network: v.network[s.id] ?? e?.network ?? s.custom?.network ?? "internet",
          exceptions: s.auto_approve };
      }));
    }).catch(() => { if (live) setToolServers([]); });
    toolsApi.skills().then(v => { if (live) setSkills(v.skills); }).catch(() => { if (live) setSkills([]); });
    return () => { live = false; };
  }, [active]);

  // Back on the page: engines may have started or stopped, chats changed elsewhere.
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) {
      void detect();
      refreshList();
    }
    wasActive.current = active;
  }, [active, detect, refreshList]);

  // Search as the user types.
  useEffect(() => {
    const t = window.setTimeout(() => refreshList(query), 180);
    return () => window.clearTimeout(t);
  }, [query, refreshList]);

  const folder = library.folders.find((f) => f.id === chat.folder_id) ?? null;
  const eff = effectiveSettings(chat.settings, folder?.settings);
  const extras = effectiveExtras(chat.settings, folder?.settings, presetView?.defaults);
  const engineUrl = eff.engine_url && engines.some((e) => e.base_url === eff.engine_url) ? eff.engine_url : engines[0]?.base_url ?? "";
  const currentEngine = engines.find((e) => e.base_url === engineUrl) ?? null;
  const loaded = useMemo(() => (currentEngine?.models ?? []).filter((m) => m.loaded && !m.embedding), [currentEngine]);
  const onDemand = useMemo(() => (currentEngine && loadsOnDemand(currentEngine) ? currentEngine.models.filter((m) => !m.loaded && !m.embedding) : []), [currentEngine]);
  const model = eff.model && [...loaded, ...onDemand].some((m) => m.id === eff.model) ? eff.model : loaded[0]?.id ?? "";
  const memories = activeMemories(library.memories, chat.folder_id);
  // A context of 0 is a placeholder (a llama.cpp router before the model loads), never a limit.
  const context = caps?.context_length || [...loaded, ...onDemand].find((m) => m.id === model)?.context_length || null;
  const busy = job !== null;
  const streamingHere = job !== null && job.chatId === chat.id;

  // What the model can do: images and its loaded context. Asked again after a reload here.
  // The engines are looked at every few seconds; the last answer stays while the same model is
  // asked about, so what it decides (a notice, Send) does not blink.
  const [reloads, setReloads] = useState(0);
  const capsOf = useRef("");
  useEffect(() => {
    const of = `${currentEngine?.base_url} ${model}`;
    if (capsOf.current !== of) setCaps(null);
    capsOf.current = of;
    if (!currentEngine || !model) return;
    let cancelled = false;
    chatApi.modelCaps(currentEngine.base_url, currentEngine.kind, model).then((c) => { if (!cancelled) setCaps(c); }).catch(() => {});
    return () => { cancelled = true; };
  }, [currentEngine, model, reloads]);

  const vision = useVisionFile({
    // Only when a picture is waiting and the engine says the model takes none.
    wanted: caps?.vision === false && currentEngine?.kind === "llamacpp" && attachments.some((a) => a.kind === "image"),
    baseUrl: engineUrl, model, busy,
    seen: async (url) => {
      const up = (await detect()).some((e) => e.base_url === url && e.models.length > 0);
      if (up && url !== engineUrl) changeSettings({ engine_url: url });
      if (up) setReloads((n) => n + 1);
      return up;
    },
  });

  const draft: StoredMessage = { id: "draft", role: "user", content: input, reasoning: "", attachments, model: null, stats: null, error: null, created_at: "" };
  const plan = planRequest(editingId ? [...chat.messages.slice(0, Math.max(0, chat.messages.findIndex((m) => m.id === editingId))), draft] : [...chat.messages, draft], eff, memories, context);

  // Whether the model calls tools, asked only when this chat uses them.
  const toolsOn = !!chat.settings.tools?.enabled;
  useEffect(() => {
    setToolSupport(null);
    if (!toolsOn || !currentEngine || !model) return;
    let cancelled = false;
    toolsApi.modelSupport(currentEngine.base_url, currentEngine.kind, model).then((s) => { if (!cancelled) setToolSupport(s); }).catch(() => {});
    return () => { cancelled = true; };
  }, [toolsOn, currentEngine, model]);

  // Follow the reply as it streams, unless the user scrolled up to read.
  useEffect(() => {
    const el = threadRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [chat.messages]);

  const jumpToMessage = useCallback((id: string | null) => {
    setThreadTarget(id);
    if (!id) return;
    const node = Array.from(threadRef.current?.querySelectorAll<HTMLElement>("[data-message-id]") ?? [])
      .find(item => item.dataset.messageId === id);
    if (node) {
      stickRef.current = false;
      node.scrollIntoView?.({ block: "center" });
    }
  }, []);

  const closeNavigator = () => {
    setThreadFind(null);
    setThreadTarget(null);
    inputRef.current?.focus();
  };

  const updateMessage = useCallback((chatId: string, msgId: string, fn: (m: StoredMessage) => StoredMessage) => {
    if (chatRef.current.id !== chatId) return;
    const cur = chatRef.current;
    setCurrent({ ...cur, messages: cur.messages.map((m) => (m.id === msgId ? fn(m) : m)) });
  }, [setCurrent]);

  /** Ask the model for suggested replies to a finished reply (when the chat has them on). */
  const requestSuggestionsRef = useRef<(c: SavedChat, msgId: string, force?: boolean, more?: boolean) => void>(() => {});
  const afterReplyRef = useRef<(c: SavedChat, msgId: string) => void>(() => {});
  afterReplyRef.current = (c, msgId) => requestSuggestionsRef.current(c, msgId);

  const cancelSuggestions = useCallback(() => {
    const run = suggestRef.current;
    if (!run) return;
    run.cancelled = true;
    if (run.id !== null) void api.jobCancel(run.id).catch(() => {});
    suggestRef.current = null;
    setSuggesting(null);
  }, []);

  /** Store suggestions on a reply (the open chat, or another one by id). */
  const storeSuggestions = useCallback((chatId: string, msgId: string, list: string[]) => {
    const apply = (c: SavedChat): SavedChat => ({ ...c, messages: c.messages.map((m) => (m.id === msgId ? { ...m, suggestions: list } : m)) });
    if (chatRef.current.id === chatId) {
      const next = apply(chatRef.current);
      setCurrent(next);
      if (next.created_at) persist(next, true);
    } else {
      chatApi.get(chatId).then((c) => chatApi.save(apply(c))).catch((e) => setSendError(t("Could not save the suggested replies of another chat: {why}", { why: errorText(e) })));
    }
  }, [persist, setCurrent]);

  const onSuggestDoneRef = useRef<(e: JobDoneEvent) => void>(() => {});
  onSuggestDoneRef.current = (e: JobDoneEvent) => {
    const run = suggestRef.current;
    if (!run) return;
    if (run.id === null) { earlySuggestRef.current.push(e); return; }
    if (run.id !== e.job) return;
    suggestRef.current = null;
    setSuggesting(null);
    // A failed or unparsable answer shows no suggestions; the reply itself is untouched.
    const list = e.ok ? parseSuggestionValue(e.value) : [];
    if (list.length === 0) return;
    if (run.more) {
      const have = chatRef.current.id === run.chatId ? chatRef.current.messages.find((m) => m.id === run.msgId)?.suggestions ?? [] : [];
      storeSuggestions(run.chatId, run.msgId, mergeSuggestions(have, list));
    } else {
      storeSuggestions(run.chatId, run.msgId, list);
    }
  };

  /** End the running reply: fold in the streamed text and the stats or error, then store it. */
  const finish = useCallback((patch: Partial<StoredMessage>) => {
    const j = jobRef.current;
    if (!j) return;
    jobRef.current = null;
    setJob(null);
    const buf = bufRef.current;
    if (j.context && patch.stats !== null) {
      const tools = patch.stats?.context?.tools;
      const toolsFull = patch.stats?.context?.tools_full;
      patch = { ...patch, stats: { ...(patch.stats ?? NO_STATS), context: { ...j.context, ...(tools ? { tools } : {}), ...(toolsFull ? { tools_full: toolsFull } : {}) } } };
    }
    const apply = (c: SavedChat): SavedChat => ({ ...c, messages: c.messages.map((m) => (m.id === j.msgId ? { ...m, content: buf.content, reasoning: buf.reasoning, ...patch } : m)) });
    if (chatRef.current.id === j.chatId) {
      const next = apply(chatRef.current);
      setCurrent(next);
      persist(next);
      // Suggested replies are asked after the reply, never instead of it.
      if (!patch.error && patch.stats?.finish_reason !== "cancelled" && buf.content.trim()) afterReplyRef.current(next, j.msgId);
    } else {
      // The reply finished in a chat that is not open: save it there, trying once more before
      // saying so (a lost reply must never be silent).
      const saveThere = () => chatApi.get(j.chatId).then((c) => persist(apply(c)));
      saveThere()
        .catch(() => new Promise((r) => setTimeout(r, 1000)).then(saveThere))
        .catch((e) => setSendError(t("A reply in another chat could not be saved: {why}", { why: errorText(e) })));
    }
  }, [persist, setCurrent]);

  // Stream events, subscribed once.
  useEffect(() => {
    let unsubDelta: (() => void) | null = null;
    let unsubDone: (() => void) | null = null;
    let disposed = false;
    api.onChatDelta((e: ChatDelta) => onChatDeltaRef.current(e)).then((fn) => { if (disposed) fn(); else unsubDelta = fn; });
    api.onJobDone((e: JobDoneEvent) => {
      if (e.kind === "suggest") { onSuggestDoneRef.current(e); return; }
      onChatDoneRef.current(e);
    }).then((fn) => { if (disposed) fn(); else unsubDone = fn; });
    let unsubTools: (() => void) | null = null;
    let unsubToolsDone: (() => void) | null = null;
    toolsApi.onEvent((e: ToolsEvent) => {
      const j = jobRef.current;
      if (!j || j.kind !== "tools") return;
      if (j.id === null) { earlyToolsRef.current.push(e); return; }
      if (j.id === e.job) onToolEventRef.current(e);
    }).then((fn) => { if (disposed) fn(); else unsubTools = fn; }).catch(() => { /* no tool events outside the app */ });
    toolsApi.onDone((d: ToolsDone) => {
      const j = jobRef.current;
      if (!j || j.kind !== "tools") return;
      if (j.id === null) { earlyToolsRef.current.push(d); return; }
      if (j.id === d.job) onToolDoneRef.current(d);
    }).then((fn) => { if (disposed) fn(); else unsubToolsDone = fn; }).catch(() => { /* no tool events outside the app */ });
    return () => { disposed = true; unsubDelta?.(); unsubDone?.(); unsubTools?.(); unsubToolsDone?.(); };
  }, []);

  const onChatDeltaRef = useRef<(e: ChatDelta) => void>(() => {});
  onChatDeltaRef.current = (e: ChatDelta) => {
      const j = jobRef.current;
      if (!j || j.kind === "tools") return;
      if (j.id === null) { earlyChatRef.current.push({ delta: e }); return; }
      if (j.id !== e.job) return;
      bufRef.current = { content: bufRef.current.content + e.content, reasoning: bufRef.current.reasoning + e.reasoning };
      const { content, reasoning } = bufRef.current;
      updateMessage(j.chatId, j.msgId, (m) => ({ ...m, content, reasoning }));
      // Keep what has streamed so far on disk, so closing Anvil mid-reply loses little.
      if (chatRef.current.id === j.chatId && Date.now() - lastSaveRef.current > STREAM_SAVE_MS) persist(chatRef.current, true);
  };
  const onChatDoneRef = useRef<(e: JobDoneEvent) => void>(() => {});
  onChatDoneRef.current = (e: JobDoneEvent) => {
    const j = jobRef.current;
    if (e.kind !== "chat" || !j || j.kind === "tools") return;
    if (j.id === null) { earlyChatRef.current.push({ done: e }); return; }
    if (j.id !== e.job) return;
    const stats = e.ok ? parseStats(e.value) : null;
    // The start of the answer was thinking (a lone </think> came later): move it over.
    const moved = stats?.moved_to_reasoning ?? 0;
    if (moved > 0) {
      const chars = Array.from(bufRef.current.content);
      bufRef.current = { content: chars.slice(moved).join(""), reasoning: chars.slice(0, moved).join("") + bufRef.current.reasoning };
    }
    finish(e.ok ? { stats } : { error: e.message });
  };

  // A step of a tool run: the model's text of that step, or a tool call, decision or result.
  const onToolEventRef = useRef<(e: ToolsEvent) => void>(() => {});
  onToolEventRef.current = (e: ToolsEvent) => {
    const j = jobRef.current;
    if (!j) return;
    if (e.status) setToolStatus(e.status);
    const ev = e.event;
    if (!ev) return;
    if (ev.type === "assistant") {
      bufRef.current = { content: ev.content, reasoning: ev.reasoning };
    } else if (ev.type !== "finished") {
      toolEventsRef.current = [...toolEventsRef.current, ev];
    }
    const { content, reasoning } = bufRef.current;
    const calls = toolEventsRef.current;
    updateMessage(j.chatId, j.msgId, (m) => ({ ...m, content, reasoning, tool_calls: calls }));
  };
  const onToolDoneRef = useRef<(d: ToolsDone) => void>(() => {});
  onToolDoneRef.current = (d: ToolsDone) => {
    setToolStatus(null);
    const calls = toolEventsRef.current;
    if (d.ok && d.outcome) {
      const answer = d.outcome.answer || bufRef.current.content;
      bufRef.current = { ...bufRef.current, content: answer };
      const note = d.outcome.reason === "max_steps" ? t("Stopped after {steps} steps (the tool step limit) before a final answer.", { steps: d.outcome.steps }) : null;
      const tools = d.outcome.tool_tokens ?? 0;
      const full = d.outcome.full_tool_tokens ?? 0;
      finish({ tool_calls: calls, error: note, ...(d.outcome.turns?.length ? { tool_turns: d.outcome.turns } : {}), ...(tools > 0 && jobRef.current?.context ? { stats: { ...NO_STATS, context: { ...jobRef.current.context, tools, ...(full > tools ? { tools_full: full } : {}) } } } : {}) });
    } else {
      finish({ tool_calls: calls, error: d.message });
    }
  };

  const pendingDecisions = useRef(new Set<string>());
  const decideTool = useCallback((callId: string, allow: boolean) => {
    const j = jobRef.current;
    if (!j || j.kind !== "tools" || j.id === null) return;
    const key = `${j.id}:${callId}`;
    if (pendingDecisions.current.has(key)) return;
    pendingDecisions.current.add(key);
    void toolsApi.agentApprove(j.id, callId, allow).then(ok => {
      if (!ok) throw new Error(t("Check the waiting call and retry, or stop the run."));
    }).catch(e => {
      if (jobRef.current === j) notify({ tone: "bad", title: t("Tool decision unconfirmed"), text: errorText(e) });
    }).finally(() => pendingDecisions.current.delete(key));
  }, [notify]);

  /** Ask for a reply to a chat whose last message is the user's. */
  const startReply = (base: SavedChat, sending = false, again: { versions?: AnswerVersion[]; by?: OtherModel } = {}) => {
    const asked = again.by ?? { engineUrl, model, context, remote: currentEngine?.models.some((m) => m.id === model && m.remote) ?? false };
    if (!asked.engineUrl || !asked.model || jobRef.current) return;
    ++openSeq.current;
    const baseFolder = library.folders.find((f) => f.id === base.folder_id) ?? null;
    const s = effectiveSettings(base.settings, baseFolder?.settings);
    const servers = chatToolServers(base.settings.tools, toolServers, skills);
    const p = planRequest(base.messages, s, activeMemories(library.memories, base.folder_id), asked.context, { toolTurns: servers.length > 0 });
    if (p.overflow) {
      setSendError(t("This message is longer than the model's context allows with the current max tokens. Lower the max tokens in the chat settings or shorten the message."));
      return;
    }
    if (sending) {
      clearDraft();
      setAttachError(null);
    }
    trimBookmarks(base.id, base.messages);
    setSendError(null);
    cancelSuggestions();
    const x = effectiveExtras(base.settings, baseFolder?.settings, presetViewRef.current?.defaults);
    const reply: StoredMessage = { id: newId(), role: "assistant", content: "", reasoning: "", attachments: [], model: asked.model, stats: null, error: null, created_at: nowIso(), pace: !x.delivery && x.pace > 0 ? x.pace : null, ...(again.versions?.length ? { versions: again.versions } : {}) };
    // Whole-message delivery hides the reply until it is written and its delay has passed; the
    // text is still saved as it streams. Otherwise a reading pace reveals it as it arrives.
    setPaced(x.delivery ? { msgId: reply.id, tps: 0, delivery: x.delivery } : x.pace > 0 ? { msgId: reply.id, tps: x.pace } : null);
    const next: SavedChat = { ...base, messages: [...base.messages, reply] };
    stickRef.current = true;
    setCurrent(next);
    persist(next);
    bufRef.current = { content: "", reasoning: "" };
    if (servers.length > 0) {
      const tools = base.settings.tools as ChatTools;
      const running: RunningJob = { id: null, chatId: next.id, msgId: reply.id, kind: "tools", context: p.breakdown };
      toolEventsRef.current = [];
      earlyToolsRef.current = [];
      jobRef.current = running;
      setJob(running);
      setToolStatus(t("Starting tools"));
      toolsApi.agentRun({
        base_url: asked.engineUrl,
        model: asked.model,
        tools_revision: toolsRevision,
        remote_model: asked.remote,
        messages: withSkill(p.messages, skills.find((x) => x.id === tools.skill) ?? null),
        servers,
        thinking: s.thinking,
        max_tokens: p.replyTokens,
        temperature: s.temperature,
        max_steps: tools.max_steps ?? null,
        context_tokens: asked.context,
        chat_id: next.id,
        loadout: tools.loadout ?? null,
        skills: skillOffers(tools, servers, skills),
      })
        .then((id) => {
          if (jobRef.current !== running) { void toolsApi.agentCancel(id).catch(() => {}); return; }
          running.id = id;
          setJob({ ...running });
          const early = earlyToolsRef.current.filter((x) => x.job === id);
          earlyToolsRef.current = [];
          for (const x of early) {
            if ("ok" in x) onToolDoneRef.current(x);
            else onToolEventRef.current(x);
          }
        })
        .catch((e) => {
          if (jobRef.current !== running) return;
          setToolStatus(null);
          finish({ error: errorText(e) });
        });
      return;
    }
    const running: RunningJob = { id: null, chatId: next.id, msgId: reply.id, context: p.breakdown };
    earlyChatRef.current = [];
    jobRef.current = running;
    setJob(running);
    chatApi.stream({ base_url: asked.engineUrl, model: asked.model, messages: p.messages, thinking: s.thinking, max_tokens: p.replyTokens, temperature: s.temperature, ...(x.top_p != null ? { top_p: x.top_p } : {}) })
      .then((id) => {
        // Stopped (or replaced) before the id came back: end the job that is still running.
        if (jobRef.current !== running) { void api.jobCancel(id).catch(() => {}); return; }
        running.id = id;
        setJob({ ...running });
        const early = earlyChatRef.current;
        earlyChatRef.current = [];
        for (const x of early) {
          if ("delta" in x) { if (x.delta.job === id) onChatDeltaRef.current(x.delta); }
          else if (x.done.job === id) onChatDoneRef.current(x.done);
        }
      })
      .catch((e) => {
        if (jobRef.current !== running) return;
        finish({ error: errorText(e) });
      });
  };

  requestSuggestionsRef.current = (c: SavedChat, msgId: string, force = false, more = false) => {
    const cFolder = library.folders.find((f) => f.id === c.folder_id) ?? null;
    const x = effectiveExtras(c.settings, cFolder?.settings, presetViewRef.current?.defaults);
    if ((!x.suggestions && !force) || !engineUrl || !model) return;
    const idx = c.messages.findIndex((m) => m.id === msgId);
    if (idx < 0 || c.messages[idx].role !== "assistant" || !c.messages[idx].content.trim()) return;
    cancelSuggestions();
    const s = effectiveSettings(c.settings, cFolder?.settings);
    const p = planRequest(c.messages.slice(0, idx + 1), s, activeMemories(library.memories, c.folder_id), context);
    const run: SuggestRun = { id: null, chatId: c.id, msgId, cancelled: false, more };
    suggestRef.current = run;
    earlySuggestRef.current = [];
    setSuggesting({ chatId: c.id, msgId, more });
    // "More" passes the ones already shown so the model suggests different ones.
    const exclude = more ? c.messages[idx].suggestions ?? [] : [];
    chatApi.suggest({ base_url: engineUrl, model, messages: textOnly(p.messages), options: x.suggest_options, exclude })
      .then((id) => {
        if (run.cancelled) { void api.jobCancel(id).catch(() => {}); return; }
        run.id = id;
        const early = earlySuggestRef.current.find((e) => e.job === id);
        earlySuggestRef.current = [];
        if (early) onSuggestDoneRef.current(early);
      })
      .catch(() => {
        if (suggestRef.current !== run) return;
        suggestRef.current = null;
        setSuggesting(null);
      });
  };

  // The longest attached text, when the message does not fit the model's context with it.
  const longest = attachments.reduce((best, a, i) => (a.kind === "text" && a.data.length > (attachments[best]?.data.length ?? 0) ? i : best), -1);
  const tooLong = plan.overflow && longest >= 0 ? { index: longest, file: attachments[longest], room: roomForAttachment(draft, longest, eff, memories, context) ?? 0 } : null;

  // Pictures alone can be too many as well: how many of the first ones fit.
  const pictures = attachments.filter((a) => a.kind === "image");
  const tooManyPictures = plan.overflow && longest < 0 && pictures.length > 0 && context !== null;
  let picturesThatFit = pictures.length;
  if (tooManyPictures) {
    let over = plan.promptTokens + plan.reserve - context;
    while (picturesThatFit > 0 && over > 0) over -= imageTokens(pictures[--picturesThatFit].data);
  }
  const keepPictures = (n: number) => setAttachments((prev) => prev.filter((a) => a.kind !== "image" || pictures.indexOf(a) < n));

  const notes = useDocumentNotes({
    long: tooLong, attachments, baseUrl: engineUrl, model, context, question: input, busy,
    replace: (file, read) => setAttachments((prev) => prev.map((a) => (a === file ? read : a))),
    failed: (why) => setAttachError(why || null),
  });

  const visionBlocked = attachments.some((a) => a.kind === "image") && caps?.vision === false;
  const waitingFor = attachments.length === 0 ? needsText(input) : undefined;
  const canSend = !waitingFor && (!!input.trim() || attachments.length > 0) && !!engineUrl && !!model && !busy && !visionBlocked && !vision.loading && !reading && !notes.reading && !tooLong && !tooManyPictures;

  const send = () => {
    if (!canSend) return;
    void sendText(input.trim());
  };

  /** Send a message: what is typed, or a suggested reply that was clicked. */
  const sendText = async (text: string) => {
    if (!engineUrl || !model || busy || reading || notes.reading || visionBlocked || vision.loading || (!text && attachments.length === 0)) return;
    const source = chat.settings.source_folder;
    let parts: ChatAttachment[] = [];
    if (source && text) {
      const origin = chatRef.current.id;
      const generation = composition.current;
      const room = roomForAttachment({ content: text, attachments: [...attachments, { kind: "text", name: "", mime: "", data: "" }] }, attachments.length, eff, memories, context);
      setAttachError(null);
      try {
        parts = [await partsFor(source, text, chatRef.current.messages.slice(0, editingId ? Math.max(0, chatRef.current.messages.findIndex((m) => m.id === editingId)) : undefined), room, setReading)];
      } catch (e) {
        if (origin === chatRef.current.id) setAttachError(fromData(errorText(e)));
        return;
      } finally {
        setReading(null);
      }
      // Another chat or draft was opened meanwhile, or the folder was taken off: nothing is sent.
      if (origin !== chatRef.current.id || generation !== composition.current || chatRef.current.settings.source_folder !== source) return;
    }
    const userMsg: StoredMessage = { id: newId(), role: "user", content: text, reasoning: "", attachments: [...attachments, ...parts], model: null, stats: null, error: null, created_at: nowIso() };
    let base = chatRef.current;
    if (editingId) {
      const idx = base.messages.findIndex((m) => m.id === editingId);
      if (idx >= 0) base = { ...base, messages: base.messages.slice(0, idx) };
    }
    const unnamed = base.title === "New chat" || looksLikePath(base.title);
    const title = base.messages.length === 0 && unnamed ? titleFrom(titleText(text, attachments[0]?.name)) : base.title;
    startReply({ ...base, title, messages: [...base.messages, userMsg] }, true);
  };

  // Through a ref, so the memoized messages keep one stable callback.
  const regenerateRef = useRef<(by?: OtherModel) => void>(() => {});
  regenerateRef.current = (by) => {
    const c = chatRef.current;
    if (jobRef.current) return;
    let last = -1;
    c.messages.forEach((m, i) => { if (m.role === "user") last = i; });
    if (last < 0) return;
    // What was answered before stays, one click away.
    startReply({ ...c, messages: c.messages.slice(0, last + 1) }, false, { versions: keptAnswers(c.messages[c.messages.length - 1]), by });
  };
  const regenerate = useCallback(() => regenerateRef.current(), []);

  /** The same message to another model, for this answer only: the chat keeps its own model. */
  const askRef = useRef<(engine: EngineStatus, id: string) => void>(() => undefined);
  askRef.current = async (engine, id) => {
    const c = chatRef.current;
    const found = engine.models.find((m) => m.id === id);
    setSendError(null);
    const can = await chatApi.modelCaps(engine.base_url, engine.kind, id).catch(() => null);
    if (chatRef.current !== c || jobRef.current) return;
    if (can?.vision === false && c.messages.some((m) => m.attachments.some((a) => a.kind === "image"))) {
      setSendError(t("{model} does not read images, and this chat has some.", { model: modelLabel(id) }));
      return;
    }
    regenerateRef.current({ engineUrl: engine.base_url, model: id, context: can?.context_length || found?.context_length || null, remote: found?.remote ?? false });
  };
  const others = useMemo<MenuEntry[]>(() => {
    const all = engines.flatMap((e) => e.models.filter((m) => !m.embedding && (m.loaded || loadsOnDemand(e)) && !(e.base_url === engineUrl && m.id === model)).map((m) => ({ e, m })));
    const twice = (x: string) => all.filter((o) => modelLabel(o.m.id) === x).length > 1;
    return all.sort((a, b) => Number(b.m.loaded) - Number(a.m.loaded)).map(({ e, m }) => {
      const name = modelLabel(m.id);
      const label = twice(name) ? `${m.id} · ${ENGINE_NAMES[e.kind]} ${e.base_url.replace(/^https?:\/\//, "")}` : name;
      return { label: m.remote ? t("{model} (hosted)", { model: label }) : m.loaded ? label : t("{model} (loads first)", { model: label }), onSelect: () => askRef.current(e, m.id) };
    });
  }, [engines, engineUrl, model]);

  const pickAnswer = useCallback((m: StoredMessage, i: number) => {
    if (jobRef.current) return;
    const c = chatRef.current;
    const next = { ...c, messages: c.messages.map((x) => (x.id === m.id ? showAnswer(x, i) : x)) };
    setCurrent(next);
    persist(next);
  }, [persist, setCurrent]);

  const edit = useCallback((m: StoredMessage) => {
    if (jobRef.current) return;
    ++composition.current;
    // Its parts of the folder were for the old words; sending picks new ones.
    editDraft({ ...m, attachments: m.attachments.filter((a) => !a.from_folder) });
    inputRef.current?.focus();
  }, [editDraft]);

  const stop = useCallback(() => {
    setPaced(null);
    const j = jobRef.current;
    if (!j) return;
    if (j.id != null) {
      void (j.kind === "tools" ? toolsApi.agentCancel(j.id) : api.jobCancel(j.id));
      return;
    }
    // No job id yet: end the reply here; the id, when it comes, is cancelled on arrival.
    setToolStatus(null);
    finish({ stats: { ttft_s: null, seconds: 0, completion_tokens: null, tokens_per_s: null, finish_reason: "cancelled" } });
  }, [finish]);

  const changeSettings = (patch: Partial<ChatSettings>) => {
    const cur = chatRef.current;
    const next = { ...cur, settings: { ...cur.settings, ...patch } };
    setCurrent(next);
    if (next.created_at) persist(next);
  };

  const setFolder = (folderId: string | null) => {
    const cur = chatRef.current;
    const next = { ...cur, folder_id: folderId };
    setCurrent(next);
    if (next.created_at) persist(next);
  };

  const newChat = useCallback((folderId: string | null) => {
    cancelSuggestions();
    setPaced(null);
    const blank = blankChat(folderId);
    const view = presetViewRef.current;
    const start = view?.presets.find((p) => p.id === view.defaults.new_chat_preset);
    setCurrent(start ? { ...blank, settings: applyPreset(blank.settings, start) } : blank);
    lastChat.set(null);
    setRenaming(null);
    setSendError(null);
    setAttachError(null);
    setShowList(false);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  }, [setCurrent, cancelSuggestions]);

  // Opened with an engine and model chosen (Home's Chat action): the open chat when it is still
  // empty, otherwise a new one, on that model.
  useEffect(() => {
    const on = () => {
      const pick = parseModelIntent(takeIntent("chat"));
      if (!pick) return;
      const cur = chatRef.current;
      if (cur.created_at || cur.messages.length) newChat(null);
      const base = chatRef.current;
      setCurrent({ ...base, settings: { ...base.settings, engine_url: pick.engine_url, model: pick.model } });
    };
    on();
    window.addEventListener(INTENT_EVENT, on);
    return () => window.removeEventListener(INTENT_EVENT, on);
  }, [newChat, setCurrent]);

  const showChat = (c: SavedChat) => {
    if (chatRef.current.id !== c.id) {
      cancelSuggestions();
      setPaced(null);
    }
    setCurrent(c);
    lastChat.set(c.created_at ? c.id : null);
    setRenaming(null);
    setSendError(null);
    setAttachError(null);
    setShowList(false);
    stickRef.current = true;
  };

  const openChat = async (id: string) => {
    const seq = ++openSeq.current;
    try {
      const term = queryRef.current.trim();
      const match = term && summaries.some(s => s.id === id && s.snippet);
      if (id === chatRef.current.id) {
        setShowList(false);
        if (match) setThreadFind(term);
        return;
      }
      const c = peekDraft(id)?.blank ?? await chatApi.get(id);
      if (seq !== openSeq.current) return;
      if (!c || c.id !== id) throw new Error(t("The saved chat could not be found."));
      showChat(c);
      if (match && term === queryRef.current.trim()) setThreadFind(term);
    } catch (e) {
      if (seq === openSeq.current) notify({ tone: "bad", title: t("Could not open the chat"), text: errorText(e) });
    }
  };

  const branchAt = branchId ? chat.messages.findIndex(m => m.id === branchId) : -1;
  const canBranch = !!chat.created_at && !busy && !paced;
  const originalId = index.parents.get(chat.id);
  const links = useMemo(() => relatives(chat.id, index.parents), [chat.id, index.parents]);
  const createBranch = async (title: string, revise: boolean) => {
    if (!canBranch || branchAt < 0 || chatRef.current.id !== chat.id || jobRef.current || pacedRef.current) {
      throw new Error(t("Wait for the current reply to finish and choose a message again."));
    }
    const id = newId();
    if (id === chat.id || summaries.some(s => s.id === id) || peekDraft(id)) throw new Error(t("Please try again with a fresh chat ID."));
    const seq = ++openSeq.current;
    const prompt = revise ? chat.messages[branchAt] : null;
    const saved = await chatApi.save({
      ...chat, id, title, pinned: false, created_at: "", updated_at: "",
      messages: chat.messages.slice(0, branchAt + (revise ? 0 : 1)),
    });
    if (saved?.id !== id) throw new Error(t("Could not confirm the new chat ID."));
    index.recordBranch(id, chat.id);
    if (prompt) putDraft(id, { input: prompt.content, attachments: prompt.attachments, editingId: null });
    refreshList();
    if (seq === openSeq.current && chatRef.current.id === chat.id) showChat(saved);
    else notify({ tone: "ok", title: t("Branch saved"), text: displayTitle(saved.title) });
  };

  /** Change a stored chat (the open one, or another by id). */
  const changeChat = (id: string, fn: (c: SavedChat) => SavedChat) => {
    if (chatRef.current.id === id) {
      const next = fn(chatRef.current);
      setCurrent(next);
      if (next.created_at) persist(next);
      return;
    }
    chatApi.get(id).then((c) => chatApi.save(fn(c))).then(() => refreshList()).catch((e) => notify({ tone: "bad", title: t("Could not change the chat"), text: errorText(e) }));
  };

  const exportChats = (ids: string[] | null, format: "markdown" | "json") => {
    chatApi.exportChats(ids, format)
      .then((o) => {
        notify({ tone: "ok", title: o.chats === 1 ? t("Exported 1 chat") : t("Exported {chats} chats", { chats: o.chats }), text: o.path });
        void chatApi.revealFile(o.path).catch(() => {});
      })
      .catch((e) => notify({ tone: "bad", title: t("Export failed"), text: errorText(e) }));
  };

  const importFile = async (file: File) => {
    try {
      const out = await chatApi.importChats(await file.text());
      notify({ tone: "ok", title: out.chats === 1 ? t("Imported 1 chat") : t("Imported {chats} chats", { chats: out.chats }), text: [out.folders ? t("folders: {count}", { count: out.folders }) : null, out.memories ? t("memories: {count}", { count: out.memories }) : null, out.renamed ? t("given a new id so nothing was overwritten: {renamed}", { renamed: out.renamed }) : null].filter(Boolean).join(", ") || undefined });
      refreshList();
      setLibrary(await chatApi.library());
    } catch (e) {
      notify({ tone: "bad", title: t("Import failed"), text: errorText(e) });
    }
  };

  const addFiles = async (files: File[]) => {
    setAttachError(null);
    const origin = chatRef.current.id;
    const generation = composition.current;
    const stillHere = () => generation === composition.current && origin === chatRef.current.id;
    for (const f of files) {
      if (documentKind(f)) setReading(f.name);
      try {
        let scanned: number[] = [];
        const { read, pages } = await readAttachment(f, (p) => { scanned = p; }).then((a) => ({ read: [a], pages: 1 }), async (e) => {
          if (!(e instanceof ScannedPdf)) throw e;
          const scan = await readScan(f);
          return { read: scan.attachments, pages: scan.pages };
        });
        if (!stillHere()) {
          notify({ tone: "warn", title: t("Attachment skipped"), text: t("The open draft changed while the file was being read.") });
          return;
        }
        setAttachments((prev) => [...prev, ...read]);
        setHalfScans((prev) => [...prev.filter((h) => h.file.name !== f.name), ...(scanned.length > 0 ? [{ file: f, pages: scanned }] : [])]);
        if (pages > read.length) notify({ tone: "warn", title: t("Only the first {n} pages are attached", { n: read.length }), text: t("{name} is a scan of {pages} pages. Split it to ask about the others.", { name: f.name, pages }) });
      } catch (e) {
        if (stillHere()) setAttachError(errorText(e));
      } finally {
        setReading(null);
      }
    }
  };

  // Once the pictures are there, or the file is not, there is nothing left to say.
  const halfScan = halfScans.find((h) => attachments.some((a) => a.kind === "text" && a.name === h.file.name));
  const addScannedPages = async ({ file, pages }: { file: File; pages: number[] }) => {
    const origin = chatRef.current.id;
    const generation = composition.current;
    setAttachError(null);
    setReading(file.name);
    try {
      const { attachments: read } = await readScan(file, pages);
      if (generation !== composition.current || origin !== chatRef.current.id) return;
      setAttachments((prev) => [...prev, ...read]);
      setHalfScans((prev) => prev.filter((h) => h.file !== file));
    } catch (e) {
      setAttachError(errorText(e));
    } finally {
      setReading(null);
    }
  };

  const listActions: ChatListActions = {
    open: openChat,
    discardDraft: id => {
      if (window.confirm(t("Discard this unsent draft and any attached files?"))) putDraft(id);
    },
    newChat,
    rename: (id, title) => changeChat(id, (c) => ({ ...c, title })),
    togglePin: (s) => changeChat(s.id, (c) => ({ ...c, pinned: !c.pinned })),
    move: (s) => setMoveTarget(s),
    exportOne: (id, format) => exportChats([id], format),
    remove: (s) => setDeleteTarget(s),
    removeFolderChats: (f) => setFolderDelete(f),
    newFolder: () => setLibraryOpen({ tab: "folders", folder: { id: "", name: "", settings: {}, created_at: "" } }),
    editFolder: (f) => setLibraryOpen({ tab: "folders", folder: f }),
    exportAll: (format) => exportChats(null, format),
    importFile: () => importRef.current?.click(),
    openLibrary: () => setLibraryOpen({ tab: "folders", folder: null }),
  };

  const toggleSide = useCallback(() => {
    setShowSide((v) => {
      try { window.localStorage.setItem(SIDE_KEY, v ? "0" : "1"); } catch { /* storage unavailable */ }
      return !v;
    });
  }, []);

  const toggleFocus = useCallback(() => {
    setFocus((v) => {
      focusMode.set(!v);
      return !v;
    });
  }, []);

  const toggleHeader = (key: keyof HeaderControls) => {
    setHeader((h) => {
      const next = { ...h, [key]: !h[key] };
      headerControls.set(next);
      return next;
    });
  };

  /** Only successful deletions close a chat or contribute an Undo action. */
  const deleteChats = async (ids: string[], label: string) => {
    const copies: { chat: SavedChat; restore: () => void }[] = [];
    let failed: unknown = null;
    for (const id of ids) {
      try {
        const c = chatRef.current.id === id ? chatRef.current : await chatApi.get(id);
        if (!c || c.id !== id || jobRef.current?.chatId === id) throw new Error(t("The chat is unavailable or still replying."));
        if (!await chatApi.remove(id)) throw new Error(t("The chat was already removed."));
        const draft = peekDraft(id);
        const restoreIndex = index.forget(id);
        if (draft) putDraft(id);
        copies.push({ chat: c, restore: () => { restoreIndex?.(); if (draft && !peekDraft(id)) putDraft(id, draft); } });
      } catch (e) {
        failed = e;
      }
    }
    const wasOpen = copies.some(copy => copy.chat.id === chatRef.current.id);
    if (wasOpen) newChat(null);
    refreshList();
    if (failed) notify({ tone: "bad", title: t("Could not delete every chat"), text: errorText(failed) });
    if (copies.length === 0) return;
    const blankId = chatRef.current.id;
    notify({
      tone: "info",
      title: copies.length === ids.length ? label : t("Deleted {copies} of {ids} chats", { copies: copies.length, ids: ids.length }),
      duration: 10000,
      action: {
        label: t("Undo"),
        onClick: () => {
          void Promise.allSettled(copies.map(async ({ chat, restore }) => {
            const saved = await chatApi.save(chat);
            restore();
            if (wasOpen && copies.length === 1 && chatRef.current.id === blankId &&
              !chatRef.current.created_at && !chatRef.current.messages.length && !peekDraft(blankId)) {
              setCurrent(saved);
              lastChat.set(saved.id);
            }
          })).then(outcomes => {
            refreshList();
            const failure = outcomes.find(result => result.status === "rejected");
            if (failure) notify({ tone: "bad", title: t("Could not restore every chat"), text: errorText(failure.reason) });
          });
        },
      },
    });
  };

  /** Delete one message from the open chat, with Undo. */
  const deleteMessage = useCallback((m: StoredMessage) => {
    if (jobRef.current) return;
    const before = chatRef.current;
    const pos = before.messages.findIndex(x => x.id === m.id);
    if (pos < 0) return;
    const next = { ...before, messages: before.messages.filter((x) => x.id !== m.id) };
    trimBookmarks(before.id, next.messages);
    setCurrent(next);
    if (next.created_at) persist(next);
    if (editingId === m.id) clearDraft();
    notify({
      tone: "info",
      title: m.role === "user" ? t("Message deleted") : t("Reply deleted"),
      duration: 8000,
      action: {
        label: t("Undo"),
        onClick: () => {
          const current = chatRef.current;
          if (current.id !== before.id || current.messages.some(x => x.id === m.id)) return;
          const messages = current.messages.slice();
          messages.splice(pos, 0, m);
          const restored = { ...current, messages };
          setCurrent(restored);
          if (bookmarks?.has(m.id)) toggleBookmark(current.id, m.id);
          if (current.created_at) persist(restored);
        },
      },
    });
  }, [editingId, clearDraft, notify, persist, setCurrent, bookmarks, toggleBookmark, trimBookmarks]);

  const renameCurrent = (title: string) => {
    const t = title.trim();
    setRenaming(null);
    if (!t || t === chatRef.current.title) return;
    changeChat(chatRef.current.id, (c) => ({ ...c, title: t }));
  };

  /** Ask the loaded model for a short title. */
  const nameWithModel = () => {
    const c = chatRef.current;
    const firstUser = c.messages.find((m) => m.role === "user")?.content ?? "";
    const firstReply = c.messages.find((m) => m.role === "assistant")?.content ?? "";
    if (!engineUrl || !model || !firstUser.trim()) return;
    setNaming(true);
    chatApi.suggestTitle(engineUrl, model, firstUser, firstReply)
      .then((name) => { if (chatRef.current.id === c.id) changeChat(c.id, (x) => ({ ...x, title: name })); })
      .catch((e) => notify({ tone: "bad", title: t("The model did not name the chat"), text: errorText(e) }))
      .finally(() => setNaming(false));
  };

  const endPace = useCallback((id: string) => setPaced((p) => (p?.msgId === id ? null : p)), []);
  const followReveal = useCallback(() => {
    const el = threadRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, []);

  // Chat shortcuts. Dialogs stop Escape themselves, so it only reaches here when none is open.
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    if (!activeRef.current) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (document.querySelector(".overlay, .drawer-layer")) return;
    if (mod && e.shiftKey && key === "o") { e.preventDefault(); newChat(chatRef.current.folder_id); }
    else if (mod && e.shiftKey && key === "f") { e.preventDefault(); setShowList(true); window.setTimeout(() => searchRef.current?.focus(), 0); }
    else if (mod && key === "f" && chatRef.current.messages.length) {
      e.preventDefault();
      if (threadFind === null) setThreadFind("");
      else findRef.current?.select();
    }
    else if (mod && e.shiftKey && key === "g") { e.preventDefault(); regenerate(); }
    else if (mod && e.shiftKey && key === "s") { e.preventDefault(); toggleSide(); }
    else if (mod && e.shiftKey && key === "m") { e.preventDefault(); toggleFocus(); }
    else if (key === "Escape" && jobRef.current) { e.preventDefault(); stop(); }
    else if (key === "Escape" && pacedRef.current) { e.preventDefault(); setPaced(null); }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const lastReplyIdx = chat.messages.reduce((acc, m, i) => (m.role === "assistant" ? i : acc), -1);
  const comparedAt = comparing ? chat.messages.findIndex((m) => m.id === comparing) : -1;
  const compared = comparedAt >= 0 ? chat.messages[comparedAt] : null;
  const noEngine = detected && engines.length === 0 && !detectError;
  const noModel = !!currentEngine && loaded.length === 0 && !model;
  const showStart = chat.messages.length === 0 && !vision.loading && (noEngine || noModel);
  const openEngines = onNavigate ? () => onNavigate("engines") : undefined;
  const engineFound = async () => (await detect()).length > 0;
  const modelLoaded = async () => (await detect()).some((e) => e.base_url === engineUrl && e.models.some((m) => m.loaded && !m.embedding));

  const imageNotice = vision.notice ?? (attachments.some((a) => a.kind === "image") && model ? (
    caps?.vision === false ? (
      <Notice tone="warn">{currentEngine ? t("{model} does not read images ({kind} reports it as text only).", { model, kind: ENGINE_NAMES[currentEngine.kind] }) : t("{model} does not read images.", { model })}{" "}{t("Pick a model that reads images, or remove the picture.")}</Notice>
    ) : caps?.vision == null ? (
      <Notice tone="info">{t("Anvil cannot tell whether {model} reads images. If it does not, the engine answers with an error.", { model })}</Notice>
    ) : null
  ) : null);

  const picturesNotice = (
    <>
      {tooManyPictures && (
        <Notice tone="warn">
          {t("The pictures need more room than this model has: it can hold {context} tokens with the reply.", { context: num(context) })}{" "}
          {picturesThatFit > 0
            ? <button type="button" className="link-button" onClick={() => keepPictures(picturesThatFit)}>{picturesThatFit === 1 ? t("Keep the first one") : t("Keep the first {n}", { n: picturesThatFit })}</button>
            : t("Load the model with a longer context, or lower the max tokens in the chat settings.")}
        </Notice>
      )}
      {pictures.length > 1 && <p className="small muted">{t("{n} pictures attached.", { n: pictures.length })}{" "}<button type="button" className="link-button" onClick={() => keepPictures(0)}>{t("Remove all pictures")}</button></p>}
    </>
  );

  const cut = tooLong && tooLong.room > 0 ? keepStart(tooLong.file.data, tooLong.room) : "";
  const replaceLong = (data: string) => { setAttachError(null); setAttachments((prev) => prev.map((a, i) => (i === tooLong?.index ? { ...a, data } : a))); };
  const keepAboutQuestion = () => {
    const part = tooLong && keepRelevant(tooLong.file.data, input, tooLong.room);
    if (part) replaceLong(part);
    else setAttachError(t("No part of {name} that fits has the words of your question. Use words the document uses, or keep its start.", { name: tooLong?.file.name ?? "" }));
  };
  const jobNotice = (chat.messages.length === 0 ? jobOf(input) : undefined) && (
    <p className="small muted" role="status">{waitingFor ? t(waitingFor.hint) : t("Small models make mistakes. Read the answer before you use it.")}</p>
  );
  const documentNotice = reading ? (
    <p className="small muted" role="status">{t("Reading {reading}…", { reading })}</p>
  ) : notes.reading ? notes.notice : tooLong ? (
    <Notice tone="warn">
      {t("{name} is too long for this model: about {tokens} tokens, and it can hold {context} with the reply.", { name: tooLong.file.name, tokens: num(estimateTokens(tooLong.file.data)), context: num(context ?? 0) })}{" "}
      {cut ? (
        <>
          {input.trim()
            ? <button type="button" className="link-button" onClick={keepAboutQuestion}>{t("Keep the parts about my question")}</button>
            : t("Write your question first to keep the parts about it.")}{" "}
          <button type="button" className="link-button" onClick={() => replaceLong(cut)}>
            {pageCount(cut) > 0 ? t("Keep the first {cut} of {data}", { cut: pageCount(cut), data: pagesLabel(tooLong.file.data) }) : t("Keep the start that fits")}
          </button>{" "}
          {notes.offer}
        </>
      ) : t("Load the model with a longer context, or lower the max tokens in the chat settings.")}
    </Notice>
  ) : plan.droppedFiles.length > 0 ? (
    <Notice tone="info">{plan.droppedFiles.length > 2
      ? t("The conversation is longer than the model can hold, so it no longer sees {slice} and {droppedFiles} more.", { slice: plan.droppedFiles.slice(0, 2).join(", "), droppedFiles: plan.droppedFiles.length - 2 })
      : t("The conversation is longer than the model can hold, so it no longer sees {droppedFiles}.", { droppedFiles: plan.droppedFiles.join(", ") })}{" "}{t("To ask more about it, attach it again or start a new chat.")}</Notice>
  ) : null;

  const scannedNotice = halfScan && !reading ? (
    <Notice tone="info">
      {halfScan.pages.length > MAX_SCAN_PAGES
        ? t("More than {n} pages of {name} are pictures, so the model does not get what they say.", { n: MAX_SCAN_PAGES, name: halfScan.file.name })
        : halfScan.pages.length === 1
          ? t("Page {page} of {name} is a picture, so the model does not get what it says.", { page: halfScan.pages[0], name: halfScan.file.name })
          : t("Pages {pages} of {name} are pictures, so the model does not get what they say.", { pages: halfScan.pages.join(", "), name: halfScan.file.name })}{" "}
      <button type="button" className="link-button" onClick={() => void addScannedPages(halfScan)}>
        {halfScan.pages.length > MAX_SCAN_PAGES ? t("Attach the first {n} as pictures", { n: MAX_SCAN_PAGES }) : halfScan.pages.length === 1 ? t("Attach it as a picture") : t("Attach them as pictures")}
      </button>
    </Notice>
  ) : null;

  const applyPresetToChat = (p: ChatPreset) => changeSettings(applyPreset(chatRef.current.settings, p));
  const lastMsg = chat.messages[chat.messages.length - 1];
  const suggestionsFor = lastMsg?.role === "assistant" && extras.suggestions && !busy && paced?.msgId !== lastMsg.id ? lastMsg : null;
  const sendSuggestion = extras.suggest_send && !editingId && !input && !attachments.length;
  const addSuggestion = (text: string) => {
    setInput(input ? input + "\n\n" + text : text);
    inputRef.current?.focus();
  };

  const startJob = (job: ChatJob) => {
    const next = withJob(job, input);
    setInput(next.text);
    if (job.file && attachments.length === 0) fileRef.current?.click();
    // After React has put the text in the box.
    window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(next.caret, next.caret);
    }, 0);
  };

  const avatars = resolveAvatars(library.avatars, chat.settings.avatars);
  const shownTitle = displayTitle(chat.title);
  const hasUserMessage = chat.messages.some((m) => m.role === "user");
  const sideOpen = showSide && !focus;
  // Search runs over saved chat files, which can contain text awaiting a paced reveal.
  const hideSnippet = paced || streamingHere ? chat.id : null;
  const listed = useMemo(() => hideSnippet
    ? summaries.map(s => s.id === hideSnippet && s.snippet ? { ...s, snippet: null } : s)
    : summaries, [hideSnippet, summaries]);
  const askDeleteCurrent = () => setDeleteTarget({ id: chat.id, title: chat.title, folder_id: chat.folder_id, pinned: chat.pinned, created_at: chat.created_at, updated_at: chat.updated_at, messages: chat.messages.length, model: null, snippet: null });
  const chatMenu: MenuEntry[] = [
    { label: t("Rename"), icon: "pencil", onSelect: () => setRenaming(shownTitle) },
    { label: naming ? t("Naming...") : t("Name with the model"), icon: "sparkles", disabled: naming || !model || !hasUserMessage, onSelect: nameWithModel },
    { label: chat.pinned ? t("Unpin") : t("Pin to top"), icon: "pin", disabled: !chat.created_at, onSelect: () => changeChat(chat.id, (c) => ({ ...c, pinned: !c.pinned })) },
    { label: t("Branch this chat"), icon: "layers", disabled: !lastMsg || !canBranch, onSelect: () => setBranchId(lastMsg.id) },
    ...(links.length ? [{ label: t("Compare branches"), icon: "layers" as const, disabled: !canBranch, onSelect: () => setReviewBranches(true) }] : []),
    ...(originalId ? [{ label: t("Open original chat"), icon: "link" as const, onSelect: () => void openChat(originalId) }] : []),
    { label: t("Export as Markdown"), icon: "download", disabled: !chat.created_at, onSelect: () => exportChats([chat.id], "markdown") },
    { label: index.archived.has(chat.id) ? t("Restore from archive") : t("Archive chat"), icon: "folder", disabled: !chat.created_at, onSelect: () => index.toggleArchive(chat.id) },
    { label: t("Delete chat"), icon: "trash", danger: true, disabled: !chat.created_at || streamingHere, onSelect: askDeleteCurrent },
  ];
  const headerMenu: MenuEntry[] = [
    { label: header.engine ? t("Hide the engine picker") : t("Show the engine picker"), icon: "engine", onSelect: () => toggleHeader("engine") },
    { label: header.model ? t("Hide the model picker") : t("Show the model picker"), icon: "models", onSelect: () => toggleHeader("model") },
    { label: header.library ? t("Hide Folders and memories") : t("Show Folders and memories"), icon: "layers", onSelect: () => toggleHeader("library") },
    { label: header.settings ? t("Hide the Chat settings button") : t("Show the Chat settings button"), icon: "settings", onSelect: () => toggleHeader("settings") },
  ];

  const presetPicker = <PresetPicker presets={presetView?.presets ?? []} current={currentPreset(presetView, chat.settings)?.id ?? null} onPick={applyPresetToChat} />;
  return (
    <div className={`page page-fill chat-page${focus ? " focus" : ""}`} hidden={!active}>
      {!focus && (
        <PageHeader
          title={t("Chat")}
          actions={
            <>
              <Button icon="sidebar" className="show-narrow" title={t("Chats")} aria-expanded={showList} onClick={() => setShowList((v) => !v)}>{t("Chats")}</Button>
              {header.library && <Button icon="layers" title={t("Folders and memories")} onClick={() => setLibraryOpen({ tab: "folders", folder: null })}>{t("Folders and memories")}</Button>}
              {header.settings && <Button icon="settings" aria-pressed={showSide} onClick={toggleSide} title={t("Show or hide chat settings (Ctrl+Shift+S)")}>{t("Chat settings")}</Button>}
              <Button icon="monitor" aria-pressed={false} onClick={toggleFocus} title={t("Focus mode: only the conversation (Ctrl+Shift+M)")}>{t("Focus")}</Button>
              <Menu label={t("Customize the chat header")} icon="more" items={headerMenu} />
            </>
          }
        />
      )}
      {focus && <h1 className="sr-only">{t("Chat")}</h1>}

      {detectError && <Notice tone="error">{detectError}</Notice>}

      <div className={`chat-layout${sideOpen ? " with-side" : ""}${showList ? " list-open" : ""}${focus ? " focus" : ""}`}>
        {!focus && (
          <ChatList chats={listed} index={index} folders={library.folders} query={query} onQuery={setQuery}
            currentId={chat.created_at ? chat.id : null} streamingId={job?.chatId ?? null} actions={listActions}
            drafts={drafts} activeId={chat.id} searchRef={searchRef} />
        )}

        <section
          className={`chat-main${dragOver ? " drag-over" : ""}`}
          aria-label={t("Conversation")}
          onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragOver(true); } }}
          onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(false); }}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const files = Array.from(e.dataTransfer.files ?? []);
            if (files.length) void addFiles(files);
          }}
        >
          <div className="chat-titlebar">
            <div className="chat-title">
              {renaming !== null ? (
                <input
                  className="chat-title-input"
                  aria-label={t("Chat title")}
                  value={renaming}
                  autoFocus
                  onChange={(e) => setRenaming(e.target.value)}
                  onBlur={() => renameCurrent(renaming)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") renameCurrent(renaming);
                    if (e.key === "Escape") { e.stopPropagation(); setRenaming(null); }
                  }}
                />
              ) : (
                <button type="button" className="chat-title-button" onClick={() => setRenaming(shownTitle)} title={t("Rename this chat")}>
                  <strong className="truncate">{shownTitle}</strong>
                  <Icon name="pencil" size={12} className="chat-title-pencil" />
                </button>
              )}
              {index.archived.has(chat.id) && <span className="chip">{t("Archived")}</span>}
              {folder && <span className="chip"><Icon name="folder" size={12} /> {folder.name}</span>}
              <span className="chat-title-actions">
                {focus && model && <span className="chip subtle" title={model}>{modelLabel(model)}</span>}
                {!!chat.messages.length && <Button variant="ghost" size="sm" icon="search" aria-label={t("Find in this chat")} title={t("Find in this chat (Ctrl+F)")}
                  aria-expanded={threadFind !== null} onClick={() => threadFind === null ? setThreadFind("") : closeNavigator()} />}
                <Button variant="ghost" size="sm" icon="plus" aria-label={t("New chat")} title={t("New chat (Ctrl+Shift+O)")} onClick={() => newChat(chatRef.current.folder_id)} />
                {chat.created_at && <Button variant="ghost" size="sm" icon="trash" aria-label={t("Delete this chat")} title={t("Delete this chat")} disabled={streamingHere} onClick={askDeleteCurrent} />}
                <Button variant="ghost" size="sm" icon="monitor" aria-label={focus ? t("Leave focus mode") : t("Focus mode")} aria-pressed={focus} title={focus ? t("Leave focus mode (Ctrl+Shift+M)") : t("Focus mode: only the conversation (Ctrl+Shift+M)")} onClick={toggleFocus} />
                <Menu label={t("Chat actions")} items={chatMenu} />
              </span>
            </div>
            {!focus && header.engine && (
              <label className="compact-select">
                <span>{t("Engine")}</span>
                <select aria-label={t("Engine")} value={engineUrl} onChange={(e) => changeSettings({ engine_url: e.target.value, model: null })} disabled={engines.length === 0}>
                  {engines.map((e) => <option key={e.base_url} value={e.base_url}>{ENGINE_NAMES[e.kind]} · {e.base_url.replace(/^https?:\/\//, "")}</option>)}
                </select>
              </label>
            )}
            {!focus && header.model && (
              <label className="compact-select model-select">
                <span>{t("Model")}</span>
                <select aria-label={t("Model")} value={model} onChange={(e) => changeSettings({ model: e.target.value })} disabled={loaded.length + onDemand.length === 0} title={model}>
                  {!model && <option value="">{t("Pick a model")}</option>}
                  <ModelOptions models={loaded} onDemand={onDemand} />
                </select>
              </label>
            )}
          </div>

          {threadFind !== null && (
            <ThreadNavigator key={chat.id + ":" + threadFind} messages={chat.messages} bookmarks={bookmarks}
              hiddenId={streamingHere ? job?.msgId : paced?.msgId}
              initial={threadFind} findRef={findRef} onJump={jumpToMessage} onClose={closeNavigator}
              onQuote={text => {
                setInput((input ? input + "\n\n" : "") + "> " + text.split("\n").join("\n> ") + "\n\n");
                closeNavigator();
              }}
            />
          )}

          <div
            className="chat-thread"
            ref={threadRef}
            aria-live="polite"
            aria-label={t("Conversation messages")}
            role="log"
            onScroll={(e) => {
              const el = e.currentTarget;
              stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
            }}
          >
            {showStart && noEngine && <StartEngine onStarted={engineFound} onOpenEngines={openEngines} />}
            {showStart && !noEngine && noModel && currentEngine && <LoadModel engine={currentEngine} onLoaded={modelLoaded} onPick={(id) => changeSettings({ model: id })} onOpenEngines={openEngines} />}
            {chat.messages.length === 0 && !showStart && (
              <div className="chat-empty">
                <span className="empty-icon"><Icon name="chat" size={22} /></span>
                <p className="empty-title">{t("Start the conversation")}</p>
                <ForNewcomers><p className="muted">{t("Pick a job or a question, or write your own. You can change the text before you send it. Chat history is saved on this PC.")}</p></ForNewcomers>
                <div className="suggestions jobs" role="group" aria-label={t("Everyday jobs")}>
                  {CHAT_JOBS.map((job) => (
                    <button key={job.id} type="button" className="suggestion" onClick={() => startJob(job)}><Icon name={job.icon} size={14} />{t(job.label)}</button>
                  ))}
                </div>
                {showBasics && (
                  <div className="suggestions">
                    {FIRST_PROMPTS.map((s) => (
                      <button key={s} type="button" className="suggestion" onClick={() => addSuggestion(t(s))}>{t(s)}</button>
                    ))}
                  </div>
                )}
                {presetPicker}
              </div>
            )}
            {chat.messages.map((m, i) => (
              <MessageView
                key={chat.id + ":" + m.id}
                m={m}
                streaming={streamingHere && job?.msgId === m.id}
                isLastReply={i === lastReplyIdx}
                disabled={busy}
                avatar={avatars[m.role]}
                matched={m.id === threadTarget}
                bookmarked={bookmarks?.has(m.id)}
                onBookmark={bookmark}
                onBranch={setBranchId}
                canBranch={canBranch}
                onEdit={edit}
                onRegenerate={regenerate}
                onDelete={deleteMessage}
                onDecide={decideTool}
                others={m.role === "assistant" && i === chat.messages.length - 1 ? others : undefined}
                onAnswer={i === chat.messages.length - 1 ? pickAnswer : undefined}
                onCompare={setComparing}
                pace={paced?.msgId === m.id ? paced.tps : 0}
                delivery={paced?.msgId === m.id ? paced.delivery ?? null : null}
                split={m.role === "assistant" && !!extras.delivery?.split}
                onPaceDone={endPace}
                onShowAll={endPace}
                onReveal={followReveal}
              />
            ))}
          </div>

          {dragOver && <div className="drop-hint" aria-hidden="true"><Icon name="paperclip" size={20} />{" "}{t("Drop images, documents or text files to attach")}</div>}

          {chat.messages.length > 0 && (noEngine || noModel) && (
            <Notice tone="warn">
              {noEngine ? t("No engine is running.") : currentEngine ? t("{kind} has no model loaded.", { kind: ENGINE_NAMES[currentEngine.kind] }) : t("The engine has no model loaded.")}{" "}
              <button type="button" className="link-button" onClick={() => setStartOpen(true)}>{noEngine ? t("Start one") : t("Load one")}</button>
            </Notice>
          )}
          {toolStatus && streamingHere && <p className="tools-status" role="status"><Icon name="wrench" size={12} /> {toolStatus}</p>}
          {toolsOn && toolSupport?.supported === false && <Notice tone="warn"><>{t("Tools are on for this chat.")}</> {toolSupport.note}</Notice>}
          {index.temporary && <Notice tone="warn">{t("Local storage is unavailable. Archive, bookmark and branch links will last only in this window.")}</Notice>}
          {sendError && <Notice tone="error">{sendError}</Notice>}
          {suggestionsFor && (
            <ReplySuggestions
              suggestions={suggestionsFor.suggestions ?? []}
              loading={suggesting?.msgId === suggestionsFor.id}
              sends={sendSuggestion}
              onPick={sendSuggestion ? (text) => void sendText(text) : addSuggestion}
              onCancel={cancelSuggestions}
              onRefresh={() => requestSuggestionsRef.current(chatRef.current, suggestionsFor.id, true)}
              onMore={() => requestSuggestionsRef.current(chatRef.current, suggestionsFor.id, true, true)}
              onEdit={addSuggestion}
              more={suggesting?.msgId === suggestionsFor.id && !!suggesting?.more}
              onHide={() => storeSuggestions(chat.id, suggestionsFor.id, [])}
            />
          )}
          {attachError && <Notice tone="error">{attachError}</Notice>}

          <Composer
            value={input}
            onChange={setInput}
            attachments={attachments}
            onRemoveAttachment={(i) => setAttachments((prev) => prev.filter((_, j) => j !== i))}
            onFiles={(f) => void addFiles(f)}
            onSend={send}
            onStop={stop}
            canSend={canSend}
            busy={streamingHere}
            placeholder={model ? t("Message {model}", { model: modelLabel(model) }) : engines.length === 0 ? t("Start an engine to chat") : t("Load a model to chat")}
            notice={<>{imageNotice}{picturesNotice}{scannedNotice}{documentNotice}{jobNotice}</>}
            locked={!!reading && !!chat.settings.source_folder}
            source={(
              <SourceFolderBar
                path={chat.settings.source_folder ?? null}
                away={engineUrl ? sentTo(engineUrl, currentEngine?.models.some((m) => m.id === model && m.remote) ?? false) : null}
                explain={!chat.messages.some((m) => m.attachments.some((a) => a.from_folder))}
                onChange={(path) => changeSettings({ source_folder: path })}
              />
            )}
            editing={editingId !== null}
            onCancelEdit={clearDraft}
            onArrowUp={() => {
              const lastUser = [...chatRef.current.messages].reverse().find((m) => m.role === "user");
              if (lastUser) edit(lastUser);
            }}
            inputRef={inputRef}
            fileRef={fileRef}
          />
        </section>

        {sideOpen && (
          <ChatSettingsPanel
            settings={chat.settings}
            folder={folder}
            folders={library.folders}
            folderId={chat.folder_id}
            effective={eff}
            engine={currentEngine}
            model={model}
            loaded={loaded}
            caps={caps}
            plan={plan}
            memoriesActive={memories.length}
            onChange={changeSettings}
            onFolder={setFolder}
            onClose={toggleSide}
            setup={<SetupCard view={presetView} settings={chat.settings} onApply={applyPresetToChat} onSaveAs={() => setPresetsOpen({ draft: presetFromSettings(chat.settings, "") })} onManage={() => setPresetsOpen({ draft: null })} />}
            reading={<ReadingCard settings={chat.settings} extras={extras} defaults={presetView?.defaults ?? null} onChange={changeSettings} />}
            tools={
              <ChatToolsCard
                tools={chat.settings.tools}
                enabled={toolServers}
                skills={skills}
                support={toolSupport}
                onChange={(t) => changeSettings({ tools: t })}
              />
            }
          />
        )}
      </div>

      <input ref={importRef} type="file" accept=".json,application/json" hidden data-testid="import-input" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void importFile(f); }} />

      {compared && (
        <CompareAnswers m={compared} question={chat.messages[comparedAt - 1]?.content ?? ""} onClose={() => setComparing(null)}
          onUse={!busy && comparedAt === chat.messages.length - 1 ? (i) => { pickAnswer(compared, i); setComparing(null); } : undefined} />
      )}
      {libraryOpen && (
        <LibraryPanel
          library={library}
          models={[...loaded, ...onDemand].map((m) => m.id)}
          initialTab={libraryOpen.tab}
          initialFolder={libraryOpen.folder}
          onChange={(lib) => { setLibrary(lib); refreshList(); }}
          onClose={() => setLibraryOpen(null)}
        />
      )}

      {presetsOpen && presetView && (
        <PresetsModal view={presetView} onView={setPresetView} onApply={applyPresetToChat} initialDraft={presetsOpen.draft} onClose={() => setPresetsOpen(null)} />
      )}

      {reviewBranches && links.length > 0 && canBranch && (
        <BranchReview chat={chat} links={links} summaries={summaries} onOpen={showChat} onClose={() => setReviewBranches(false)} />
      )}

      {branchAt >= 0 && (
        <BranchDialog chat={chat} at={branchAt} onCreate={createBranch} onClose={() => setBranchId(null)} />
      )}

      {deleteTarget && (
        <Modal
          title={t("Delete this chat?")}
          onClose={() => setDeleteTarget(null)}
          footer={
            <>
              <Button onClick={() => setDeleteTarget(null)}>{t("Keep it")}</Button>
              <Button
                variant="danger"
                icon="trash"
                onClick={() => {
                  const target = deleteTarget;
                  setDeleteTarget(null);
                  void deleteChats([target.id], t("Deleted \"{title}\"", { title: displayTitle(target.title) }));
                }}
              >
                {t("Delete chat")}
              </Button>
            </>
          }
        >
          <p><strong>{displayTitle(deleteTarget.title)}</strong> {deleteTarget.messages === 1 ? t("and its message are removed from this PC.") : t("and its {messages} messages are removed from this PC.", { messages: deleteTarget.messages })}{" "}{t("You can undo it for a few seconds afterwards; export it first to keep a copy for good.")}</p>
          {drafts.has(deleteTarget.id) && <p>{t("This also removes the unsent draft in this window.")}</p>}
        </Modal>
      )}

      {folderDelete && (() => {
        const folderChats = summaries.filter(c => c.folder_id === folderDelete.id);
        const ids = folderChats.filter(c => !index.archived.has(c.id)).map(c => c.id);
        const held = ids.length < folderChats.length;
        return (
          <Modal
            title={held ? t("Delete every unarchived chat in {name}?", { name: folderDelete.name }) : t("Delete every chat in {name}?", { name: folderDelete.name })}
            onClose={() => setFolderDelete(null)}
            footer={
              <>
                <Button onClick={() => setFolderDelete(null)}>{t("Keep them")}</Button>
                <Button
                  variant="danger"
                  icon="trash"
                  disabled={ids.length === 0 || (!!job && ids.includes(job.chatId))}
                  onClick={() => {
                    const f = folderDelete;
                    setFolderDelete(null);
                    void deleteChats(ids, ids.length === 1 ? t("Deleted 1 chat in {name}", { name: f.name }) : t("Deleted {ids} chats in {name}", { ids: ids.length, name: f.name }));
                  }}
                >
                  {ids.length === 1 ? t("Delete 1 chat") : t("Delete {ids} chats", { ids: ids.length })}
                </Button>
              </>
            }
          >
            <p>{ids.length === 1 ? rich("The chat in {folder} is removed from this PC.", { folder: <strong>{folderDelete.name}</strong> }) : rich("The {count} chats in {folder} are removed from this PC.", { count: ids.length, folder: <strong>{folderDelete.name}</strong> })} {held && <>{t("Archived chats stay.")}</>}{" "}{t("The folder, its settings and its memories stay. You can undo it for a few seconds afterwards.")}</p>
            {ids.some(id => drafts.has(id)) && <p>{t("This also removes unsent drafts for these chats.")}</p>}
          </Modal>
        );
      })()}

      {moveTarget && (
        <Modal title={t("Move \"{title}\"", { title: displayTitle(moveTarget.title) })} onClose={() => setMoveTarget(null)}>
          <div className="stack">
            {[{ id: null as string | null, name: t("No folder") }, ...library.folders].map((f) => (
              <Button
                key={f.id ?? "none"}
                icon="folder"
                variant={moveTarget.folder_id === f.id ? "primary" : "secondary"}
                onClick={() => {
                  changeChat(moveTarget.id, (c) => ({ ...c, folder_id: f.id }));
                  setMoveTarget(null);
                }}
              >
                {f.name}
              </Button>
            ))}
            {library.folders.length === 0 && <p className="small muted">{t("No folders yet. Create one under Folders and memories.")}</p>}
          </div>
        </Modal>
      )}

      {startOpen && (
        <Modal title={noEngine ? t("Start an engine") : t("Load a model")} onClose={() => setStartOpen(false)} width={560}>
          {noEngine ? (
            <StartEngine onStarted={async () => { const ok = await engineFound(); if (ok) setStartOpen(false); return ok; }} onOpenEngines={openEngines} />
          ) : currentEngine ? (
            <LoadModel engine={currentEngine} onLoaded={async () => { const ok = await modelLoaded(); if (ok) setStartOpen(false); return ok; }} onPick={(id) => { changeSettings({ model: id }); setStartOpen(false); }} onOpenEngines={openEngines} />
          ) : null}
        </Modal>
      )}
    </div>
  );
}
