import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api, chatApi, ENGINE_NAMES, toolsApi,
  type ChatAttachment, type ChatDelta, type ChatFolder, type ChatLibrary, type ChatSettings, type ChatStats, type ChatSummary,
  type EngineStatus, type JobDoneEvent, type ModelCaps, type SavedChat, type StoredMessage,
  type ChatTools, type LoopEvent, type RichMessage, type Skill, type ToolSupport, type ToolsDone, type ToolsEvent,
} from "../lib/api";
import { activeMemories, effectiveSettings, newId, planRequest, titleFrom } from "../lib/chatPrompt";
import { readAttachment } from "../lib/attachments";
import { errorText } from "../lib/format";
import { Button, Icon, Modal, Notice, PageHeader, useToast } from "../components/ui";
import { ChatList, type ChatListActions } from "../components/chat/ChatList";
import { ChatSettingsPanel, ModelOptions } from "../components/chat/ChatSettingsPanel";
import { Composer } from "../components/chat/Composer";
import { LibraryPanel, type LibraryTab } from "../components/chat/LibraryPanel";
import { MessageView } from "../components/chat/MessageView";
import { LoadModel, StartEngine } from "../components/chat/StartEngine";
import { ChatToolsCard, chatToolServers, type EnabledServer } from "../components/tools/ChatToolsCard";

const STARTERS = [
  "Explain KV cache quantization in two sentences.",
  "Write a Python function that parses a GGUF header.",
  "Compare flash attention and plain attention in a table.",
];

const SIDE_KEY = "anvil.chat.side";
const ON_DEMAND = new Set(["ollama", "llamaswap"]);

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
      return { ttft_s: num(p.ttft_s), seconds: num(p.seconds) ?? 0, completion_tokens: num(p.completion_tokens), tokens_per_s: num(p.tokens_per_s), finish_reason: typeof p.finish_reason === "string" ? p.finish_reason : null };
    }
  } catch { /* not JSON stats */ }
  return null;
}

interface RunningJob {
  id: number | null;
  chatId: string;
  msgId: string;
  /** "tools": a tool-loop run (toolsApi.agentRun) instead of a plain stream. */
  kind?: "chat" | "tools";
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

export default function Chat({ onNavigate }: { onNavigate?: (page: "engines") => void }) {
  const notify = useToast();
  const [engines, setEngines] = useState<EngineStatus[]>([]);
  const [detected, setDetected] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [summaries, setSummaries] = useState<ChatSummary[]>([]);
  const [query, setQuery] = useState("");
  const [library, setLibrary] = useState<ChatLibrary>({ folders: [], memories: [] });
  const [chat, setChat] = useState<SavedChat>(() => blankChat(null));
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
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
  const [toolServers, setToolServers] = useState<EnabledServer[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [toolSupport, setToolSupport] = useState<ToolSupport | null>(null);
  const [toolStatus, setToolStatus] = useState<string | null>(null);
  const toolEventsRef = useRef<LoopEvent[]>([]);
  const earlyToolsRef = useRef<(ToolsEvent | ToolsDone)[]>([]);

  const chatRef = useRef(chat);
  const jobRef = useRef<RunningJob | null>(null);
  const bufRef = useRef({ content: "", reasoning: "" });
  const queryRef = useRef(query);
  queryRef.current = query;
  const threadRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const importRef = useRef<HTMLInputElement | null>(null);
  const stickRef = useRef(true);

  const setCurrent = useCallback((next: SavedChat) => {
    chatRef.current = next;
    setChat(next);
  }, []);

  const refreshList = useCallback((q?: string) => {
    chatApi.list((q ?? queryRef.current).trim() || null).then(setSummaries).catch(() => {});
  }, []);

  /** Store a chat; the stored dates and title flow back into the open chat without touching its messages. */
  const persist = useCallback((c: SavedChat) => {
    chatApi.save(c)
      .then((saved) => {
        if (chatRef.current.id === saved.id) {
          const cur = chatRef.current;
          setCurrent({ ...cur, created_at: saved.created_at, updated_at: saved.updated_at });
        }
        refreshList();
      })
      .catch((e) => setSendError(`Could not save this chat: ${errorText(e)}`));
  }, [refreshList, setCurrent]);

  const detect = useCallback(async (): Promise<EngineStatus[]> => {
    try {
      const list = await api.enginesDetect();
      const running = list.filter((e) => e.running);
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

  // Engines, chats and the library on mount.
  useEffect(() => {
    void detect();
    refreshList("");
    chatApi.library().then(setLibrary).catch(() => {});
    // Tools enabled on the Tools page, and the skills (both optional: chat works without them).
    toolsApi.view()
      .then((v) => setToolServers(v.config.servers.filter((s) => s.enabled).map((s) => {
        const e = v.catalog.servers.find((x) => x.id === s.id);
        return { id: s.id, name: e?.name ?? s.custom?.name ?? s.id, network: e?.network ?? s.custom?.network ?? "internet" };
      })))
      .catch(() => {});
    toolsApi.skills().then((v) => setSkills(v.skills)).catch(() => {});
  }, [detect, refreshList]);

  // Search as the user types.
  useEffect(() => {
    const t = window.setTimeout(() => refreshList(query), 180);
    return () => window.clearTimeout(t);
  }, [query, refreshList]);

  const folder = library.folders.find((f) => f.id === chat.folder_id) ?? null;
  const eff = effectiveSettings(chat.settings, folder?.settings);
  const engineUrl = eff.engine_url && engines.some((e) => e.base_url === eff.engine_url) ? eff.engine_url : engines[0]?.base_url ?? "";
  const currentEngine = engines.find((e) => e.base_url === engineUrl) ?? null;
  const loaded = useMemo(() => (currentEngine?.models ?? []).filter((m) => m.loaded && !m.embedding), [currentEngine]);
  const onDemand = useMemo(() => (currentEngine && ON_DEMAND.has(currentEngine.kind) ? currentEngine.models.filter((m) => !m.loaded && !m.embedding) : []), [currentEngine]);
  const model = eff.model && [...loaded, ...onDemand].some((m) => m.id === eff.model) ? eff.model : loaded[0]?.id ?? "";
  const memories = activeMemories(library.memories, chat.folder_id);
  const context = caps?.context_length ?? loaded.find((m) => m.id === model)?.context_length ?? null;
  const busy = job !== null;
  const streamingHere = job !== null && job.chatId === chat.id;

  // What the model can do: images and its loaded context.
  useEffect(() => {
    setCaps(null);
    if (!currentEngine || !model) return;
    let cancelled = false;
    chatApi.modelCaps(currentEngine.base_url, currentEngine.kind, model).then((c) => { if (!cancelled) setCaps(c); }).catch(() => {});
    return () => { cancelled = true; };
  }, [currentEngine, model]);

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

  const updateMessage = useCallback((chatId: string, msgId: string, fn: (m: StoredMessage) => StoredMessage) => {
    if (chatRef.current.id !== chatId) return;
    const cur = chatRef.current;
    setCurrent({ ...cur, messages: cur.messages.map((m) => (m.id === msgId ? fn(m) : m)) });
  }, [setCurrent]);

  /** End the running reply: fold in the streamed text and the stats or error, then store it. */
  const finish = useCallback((patch: Partial<StoredMessage>) => {
    const j = jobRef.current;
    if (!j) return;
    jobRef.current = null;
    setJob(null);
    const buf = bufRef.current;
    const apply = (c: SavedChat): SavedChat => ({ ...c, messages: c.messages.map((m) => (m.id === j.msgId ? { ...m, content: buf.content, reasoning: buf.reasoning, ...patch } : m)) });
    if (chatRef.current.id === j.chatId) {
      const next = apply(chatRef.current);
      setCurrent(next);
      persist(next);
    } else {
      chatApi.get(j.chatId).then((c) => persist(apply(c))).catch(() => {});
    }
  }, [persist, setCurrent]);

  // Stream events, subscribed once.
  useEffect(() => {
    let unsubDelta: (() => void) | null = null;
    let unsubDone: (() => void) | null = null;
    let disposed = false;
    api.onChatDelta((e: ChatDelta) => {
      const j = jobRef.current;
      if (!j || j.id !== e.job) return;
      bufRef.current = { content: bufRef.current.content + e.content, reasoning: bufRef.current.reasoning + e.reasoning };
      const { content, reasoning } = bufRef.current;
      updateMessage(j.chatId, j.msgId, (m) => ({ ...m, content, reasoning }));
    }).then((fn) => { if (disposed) fn(); else unsubDelta = fn; });
    api.onJobDone((e: JobDoneEvent) => {
      const j = jobRef.current;
      if (e.kind !== "chat" || !j || j.id !== e.job) return;
      finish(e.ok ? { stats: parseStats(e.value) } : { error: e.message });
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
  }, [finish, updateMessage]);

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
      const note = d.outcome.reason === "max_steps" ? `Stopped after ${d.outcome.steps} steps (the tool step limit) before a final answer.` : null;
      finish({ tool_calls: calls, error: note });
    } else {
      finish({ tool_calls: calls, error: d.message });
    }
  };

  const decideTool = useCallback((callId: string, allow: boolean) => {
    const j = jobRef.current;
    if (!j || j.kind !== "tools" || j.id === null) return;
    toolEventsRef.current = [...toolEventsRef.current, { type: "decision", id: callId, approved: allow, automatic: false }];
    const calls = toolEventsRef.current;
    updateMessage(j.chatId, j.msgId, (m) => ({ ...m, tool_calls: calls }));
    void toolsApi.agentApprove(j.id, callId, allow);
  }, [updateMessage]);

  /** Ask for a reply to a chat whose last message is the user's. */
  const startReply = (base: SavedChat) => {
    if (!engineUrl || !model || jobRef.current) return;
    const baseFolder = library.folders.find((f) => f.id === base.folder_id) ?? null;
    const s = effectiveSettings(base.settings, baseFolder?.settings);
    const p = planRequest(base.messages, s, activeMemories(library.memories, base.folder_id), context);
    if (p.overflow) {
      setSendError("This message is longer than the model's context allows with the current max tokens. Lower the max tokens in the chat settings or shorten the message.");
      setCurrent(base);
      return;
    }
    setSendError(null);
    const reply: StoredMessage = { id: newId(), role: "assistant", content: "", reasoning: "", attachments: [], model, stats: null, error: null, created_at: nowIso() };
    const next: SavedChat = { ...base, messages: [...base.messages, reply] };
    stickRef.current = true;
    setCurrent(next);
    persist(next);
    bufRef.current = { content: "", reasoning: "" };
    const servers = chatToolServers(base.settings.tools, toolServers, skills);
    if (servers.length > 0) {
      const t = base.settings.tools as ChatTools;
      const running: RunningJob = { id: null, chatId: next.id, msgId: reply.id, kind: "tools" };
      toolEventsRef.current = [];
      earlyToolsRef.current = [];
      jobRef.current = running;
      setJob(running);
      setToolStatus("Starting tools");
      toolsApi.agentRun({
        base_url: engineUrl,
        model,
        messages: withSkill(p.messages, skills.find((x) => x.id === t.skill) ?? null),
        servers,
        thinking: s.thinking,
        max_tokens: s.max_tokens,
        temperature: s.temperature,
        max_steps: t.max_steps ?? null,
      })
        .then((id) => {
          if (jobRef.current !== running) return;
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
    const running: RunningJob = { id: null, chatId: next.id, msgId: reply.id };
    jobRef.current = running;
    setJob(running);
    chatApi.stream({ base_url: engineUrl, model, messages: p.messages, thinking: s.thinking, max_tokens: s.max_tokens, temperature: s.temperature })
      .then((id) => {
        if (jobRef.current !== running) return;
        running.id = id;
        setJob({ ...running });
      })
      .catch((e) => {
        if (jobRef.current !== running) return;
        finish({ error: errorText(e) });
      });
  };

  const visionBlocked = attachments.some((a) => a.kind === "image") && caps?.vision === false;
  const canSend = (!!input.trim() || attachments.length > 0) && !!engineUrl && !!model && !busy && !visionBlocked;

  const send = () => {
    if (!canSend) return;
    const text = input.trim();
    const userMsg: StoredMessage = { id: newId(), role: "user", content: text, reasoning: "", attachments, model: null, stats: null, error: null, created_at: nowIso() };
    let base = chatRef.current;
    if (editingId) {
      const idx = base.messages.findIndex((m) => m.id === editingId);
      if (idx >= 0) base = { ...base, messages: base.messages.slice(0, idx) };
    }
    const title = base.messages.length === 0 && base.title === "New chat" ? titleFrom(text || attachments[0]?.name || "") : base.title;
    setInput("");
    setAttachments([]);
    setAttachError(null);
    setEditingId(null);
    startReply({ ...base, title, messages: [...base.messages, userMsg] });
  };

  // Through a ref, so the memoized messages keep one stable callback.
  const regenerateRef = useRef<() => void>(() => {});
  regenerateRef.current = () => {
    const c = chatRef.current;
    if (jobRef.current) return;
    let last = -1;
    c.messages.forEach((m, i) => { if (m.role === "user") last = i; });
    if (last < 0) return;
    startReply({ ...c, messages: c.messages.slice(0, last + 1) });
  };
  const regenerate = useCallback(() => regenerateRef.current(), []);

  const edit = useCallback((m: StoredMessage) => {
    if (jobRef.current) return;
    setEditingId(m.id);
    setInput(m.content);
    setAttachments(m.attachments);
    inputRef.current?.focus();
  }, []);

  const stop = useCallback(() => {
    const j = jobRef.current;
    if (j?.id != null) void (j.kind === "tools" ? toolsApi.agentCancel(j.id) : api.jobCancel(j.id));
  }, []);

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
    setCurrent(blankChat(folderId));
    setInput("");
    setAttachments([]);
    setEditingId(null);
    setSendError(null);
    setAttachError(null);
    setShowList(false);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  }, [setCurrent]);

  const openChat = (id: string) => {
    chatApi.get(id)
      .then((c) => {
        setCurrent(c);
        setEditingId(null);
        setInput("");
        setAttachments([]);
        setSendError(null);
        setShowList(false);
        stickRef.current = true;
      })
      .catch((e) => notify({ tone: "bad", title: "Could not open the chat", text: errorText(e) }));
  };

  /** Change a stored chat (the open one, or another by id). */
  const changeChat = (id: string, fn: (c: SavedChat) => SavedChat) => {
    if (chatRef.current.id === id) {
      const next = fn(chatRef.current);
      setCurrent(next);
      if (next.created_at) persist(next);
      return;
    }
    chatApi.get(id).then((c) => chatApi.save(fn(c))).then(() => refreshList()).catch((e) => notify({ tone: "bad", title: "Could not change the chat", text: errorText(e) }));
  };

  const exportChats = (ids: string[] | null, format: "markdown" | "json") => {
    chatApi.exportChats(ids, format)
      .then((o) => {
        notify({ tone: "ok", title: `Exported ${o.chats} chat${o.chats === 1 ? "" : "s"}`, text: o.path });
        void chatApi.revealFile(o.path).catch(() => {});
      })
      .catch((e) => notify({ tone: "bad", title: "Export failed", text: errorText(e) }));
  };

  const importFile = async (file: File) => {
    try {
      const out = await chatApi.importChats(await file.text());
      notify({ tone: "ok", title: `Imported ${out.chats} chat${out.chats === 1 ? "" : "s"}`, text: [out.folders ? `${out.folders} folders` : null, out.memories ? `${out.memories} memories` : null, out.renamed ? `${out.renamed} got a new id, nothing was overwritten` : null].filter(Boolean).join(", ") || undefined });
      refreshList();
      setLibrary(await chatApi.library());
    } catch (e) {
      notify({ tone: "bad", title: "Import failed", text: errorText(e) });
    }
  };

  const addFiles = async (files: File[]) => {
    setAttachError(null);
    for (const f of files) {
      try {
        const a = await readAttachment(f);
        setAttachments((prev) => [...prev, a]);
      } catch (e) {
        setAttachError(errorText(e));
      }
    }
  };

  const listActions: ChatListActions = {
    open: openChat,
    newChat,
    rename: (id, title) => changeChat(id, (c) => ({ ...c, title })),
    togglePin: (s) => changeChat(s.id, (c) => ({ ...c, pinned: !c.pinned })),
    move: (s) => setMoveTarget(s),
    exportOne: (id, format) => exportChats([id], format),
    remove: (s) => setDeleteTarget(s),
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

  // Chat shortcuts. Dialogs stop Escape themselves, so it only reaches here when none is open.
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (document.querySelector(".overlay, .drawer-layer")) return;
    if (mod && e.shiftKey && key === "o") { e.preventDefault(); newChat(chatRef.current.folder_id); }
    else if (mod && e.shiftKey && key === "f") { e.preventDefault(); setShowList(true); window.setTimeout(() => searchRef.current?.focus(), 0); }
    else if (mod && e.shiftKey && key === "g") { e.preventDefault(); regenerate(); }
    else if (mod && e.shiftKey && key === "s") { e.preventDefault(); toggleSide(); }
    else if (key === "Escape" && jobRef.current) { e.preventDefault(); stop(); }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const lastReplyIdx = chat.messages.reduce((acc, m, i) => (m.role === "assistant" ? i : acc), -1);
  const noEngine = detected && engines.length === 0 && !detectError;
  const noModel = !!currentEngine && loaded.length === 0 && !model;
  const showStart = chat.messages.length === 0 && (noEngine || noModel);
  const openEngines = onNavigate ? () => onNavigate("engines") : undefined;
  const engineFound = async () => (await detect()).length > 0;
  const modelLoaded = async () => (await detect()).some((e) => e.base_url === engineUrl && e.models.some((m) => m.loaded && !m.embedding));

  const imageNotice = attachments.some((a) => a.kind === "image") && model ? (
    caps?.vision === false ? (
      <Notice tone="warn">{model} does not read images{currentEngine ? ` (${ENGINE_NAMES[currentEngine.kind]} reports it as text only)` : ""}. Pick a vision model, or remove the image.</Notice>
    ) : caps?.vision == null ? (
      <Notice tone="info">Anvil cannot tell whether {model} reads images. If it does not, the engine answers with an error.</Notice>
    ) : null
  ) : null;

  return (
    <div className="page page-fill chat-page">
      <PageHeader
        eyebrow="Run"
        title="Chat"
        actions={
          <>
            <Button icon="sidebar" className="show-narrow" aria-expanded={showList} onClick={() => setShowList((v) => !v)}>Chats</Button>
            <Button icon="layers" onClick={() => setLibraryOpen({ tab: "folders", folder: null })}>Folders and memories</Button>
            <Button icon="settings" aria-pressed={showSide} onClick={toggleSide} title="Show or hide chat settings (Ctrl+Shift+S)">Chat settings</Button>
          </>
        }
      />

      {detectError && <Notice tone="error">{detectError}</Notice>}

      <div className={`chat-layout${showSide ? " with-side" : ""}${showList ? " list-open" : ""}`}>
        <ChatList chats={summaries} folders={library.folders} query={query} onQuery={setQuery} currentId={chat.created_at ? chat.id : null} streamingId={job?.chatId ?? null} actions={listActions} searchRef={searchRef} />

        <section
          className={`chat-main${dragOver ? " drag-over" : ""}`}
          aria-label="Conversation"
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
              <strong className="truncate">{chat.title}</strong>
              {folder && <span className="chip"><Icon name="folder" size={12} /> {folder.name}</span>}
            </div>
            <label className="compact-select">
              <span>Engine</span>
              <select aria-label="Engine" value={engineUrl} onChange={(e) => changeSettings({ engine_url: e.target.value, model: null })} disabled={engines.length === 0}>
                {engines.map((e) => <option key={e.base_url} value={e.base_url}>{ENGINE_NAMES[e.kind]} · {e.base_url.replace(/^https?:\/\//, "")}</option>)}
              </select>
            </label>
            <label className="compact-select model-select">
              <span>Model</span>
              <select aria-label="Model" value={model} onChange={(e) => changeSettings({ model: e.target.value })} disabled={loaded.length + onDemand.length === 0}>
                <ModelOptions models={loaded} onDemand={onDemand} />
              </select>
            </label>
          </div>

          <div
            className="chat-thread"
            ref={threadRef}
            aria-live="polite"
            aria-label="Conversation messages"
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
                <p className="empty-title">Start the conversation</p>
                <p className="muted">Replies render as Markdown, with speed for every reply. Chats are saved on this PC only.</p>
                <div className="suggestions">
                  {STARTERS.map((s) => (
                    <button key={s} type="button" className="suggestion" onClick={() => { setInput(s); inputRef.current?.focus(); }}>{s}</button>
                  ))}
                </div>
              </div>
            )}
            {chat.messages.map((m, i) => (
              <MessageView
                key={m.id}
                m={m}
                streaming={streamingHere && job?.msgId === m.id}
                isLastReply={i === lastReplyIdx}
                disabled={busy}
                onEdit={edit}
                onRegenerate={regenerate}
                onDecide={decideTool}
              />
            ))}
          </div>

          {dragOver && <div className="drop-hint" aria-hidden="true"><Icon name="paperclip" size={20} /> Drop images or text files to attach</div>}

          {chat.messages.length > 0 && (noEngine || noModel) && (
            <Notice tone="warn">
              {noEngine ? "No engine is running." : `${currentEngine ? ENGINE_NAMES[currentEngine.kind] : "The engine"} has no model loaded.`}{" "}
              <button type="button" className="link-button" onClick={() => setStartOpen(true)}>{noEngine ? "Start one" : "Load one"}</button>
            </Notice>
          )}
          {toolStatus && streamingHere && <p className="tools-status" role="status"><Icon name="wrench" size={12} /> {toolStatus}</p>}
          {toolsOn && toolSupport?.supported === false && <Notice tone="warn">Tools are on for this chat. {toolSupport.note}</Notice>}
          {sendError && <Notice tone="error">{sendError}</Notice>}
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
            placeholder={model ? `Message ${model}` : engines.length === 0 ? "Start an engine to chat" : "Load a model to chat"}
            notice={imageNotice}
            editing={editingId !== null}
            onCancelEdit={() => { setEditingId(null); setInput(""); setAttachments([]); }}
            onArrowUp={() => {
              const lastUser = [...chatRef.current.messages].reverse().find((m) => m.role === "user");
              if (lastUser) edit(lastUser);
            }}
            inputRef={inputRef}
          />
        </section>

        {showSide && (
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

      {deleteTarget && (
        <Modal
          title="Delete this chat?"
          onClose={() => setDeleteTarget(null)}
          footer={
            <>
              <Button onClick={() => setDeleteTarget(null)}>Keep it</Button>
              <Button
                variant="danger"
                icon="trash"
                onClick={() => {
                  const target = deleteTarget;
                  setDeleteTarget(null);
                  chatApi.remove(target.id)
                    .then(() => {
                      if (chatRef.current.id === target.id) newChat(null);
                      refreshList();
                    })
                    .catch((e) => notify({ tone: "bad", title: "Could not delete the chat", text: errorText(e) }));
                }}
              >
                Delete chat
              </Button>
            </>
          }
        >
          <p><strong>{deleteTarget.title}</strong> and its {deleteTarget.messages} message{deleteTarget.messages === 1 ? "" : "s"} are removed from this PC. This cannot be undone; export it first to keep a copy.</p>
        </Modal>
      )}

      {moveTarget && (
        <Modal title={`Move "${moveTarget.title}"`} onClose={() => setMoveTarget(null)}>
          <div className="stack">
            {[{ id: null as string | null, name: "No folder" }, ...library.folders].map((f) => (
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
            {library.folders.length === 0 && <p className="small muted">No folders yet. Create one under Folders and memories.</p>}
          </div>
        </Modal>
      )}

      {startOpen && (
        <Modal title={noEngine ? "Start an engine" : "Load a model"} onClose={() => setStartOpen(false)} width={560}>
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
