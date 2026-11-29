import { useEffect, useRef, useState } from "react";
import { api, type ChatDelta, type EngineStatus, type JobDoneEvent, type Thinking } from "../lib/api";
import { errorText, seconds, tps } from "../lib/format";

interface Msg {
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  stats?: { ttft_s: number | null; tokens_per_s: number | null } | null;
  error?: string | null;
  job?: number | null;
}

export default function Chat() {
  const [engines, setEngines] = useState<EngineStatus[]>([]);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [engineUrl, setEngineUrl] = useState("");
  const [model, setModel] = useState("");
  const [thinking, setThinking] = useState<Thinking>("off");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<Msg[]>([]);
  const [job, setJob] = useState<number | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const jobRef = useRef<number | null>(null);
  const genRef = useRef(0);
  const threadRef = useRef<HTMLDivElement | null>(null);

  // Keep the latest message in view as it streams in.
  useEffect(() => {
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  // Load running engines on mount.
  useEffect(() => {
    let cancelled = false;
    api.enginesDetect()
      .then((list) => {
        if (cancelled) return;
        const running = list.filter((e) => e.running);
        setEngines(running);
        if (running[0]) {
          setEngineUrl(running[0].base_url);
          const firstModel = running[0].models.find((m) => m.loaded && !m.embedding);
          setModel(firstModel?.id ?? "");
        }
      })
      .catch((e) => { if (!cancelled) setDetectError(errorText(e)); });
    return () => { cancelled = true; };
  }, []);

  // Subscribe to chat deltas and job done once.
  useEffect(() => {
    let unsubDelta: (() => void) | null = null;
    let unsubDone: (() => void) | null = null;
    api.onChatDelta((e: ChatDelta) => {
      if (jobRef.current !== e.job) return;
      setMessages((prev) => prev.map((m) => m.role === "assistant" && m.job === e.job ? { ...m, content: m.content + e.content, reasoning: (m.reasoning ?? "") + e.reasoning } : m));
    }).then((fn) => { unsubDelta = fn; });
    api.onJobDone((e: JobDoneEvent) => {
      if (e.kind !== "chat" || jobRef.current !== e.job) return;
      setMessages((prev) => prev.map((m) => {
        if (m.role !== "assistant" || m.job !== e.job) return m;
        if (!e.ok) return { ...m, error: e.message };
        let stats = null;
        try {
          const parsed = JSON.parse(e.value ?? "null");
          if (parsed && typeof parsed === "object") {
            stats = { ttft_s: typeof parsed.ttft_s === "number" ? parsed.ttft_s : null, tokens_per_s: typeof parsed.tokens_per_s === "number" ? parsed.tokens_per_s : null };
          }
        } catch { /* value is not JSON stats */ }
        return { ...m, stats };
      }));
      jobRef.current = null;
      setJob(null);
    }).then((fn) => { unsubDone = fn; });
    return () => { unsubDelta?.(); unsubDone?.(); };
  }, []);

  const currentEngine = engines.find((e) => e.base_url === engineUrl) ?? null;
  const chatModels = (currentEngine?.models ?? []).filter((m) => m.loaded && !m.embedding);

  // Keep the selected model valid for the current engine.
  useEffect(() => {
    if (chatModels.length === 0) { setModel(""); return; }
    if (!chatModels.some((m) => m.id === model)) setModel(chatModels[0].id);
  }, [engineUrl, chatModels.map((m) => m.id).join("|"), model]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = () => {
    const text = input.trim();
    if (!text || !engineUrl || !model || job !== null) return;
    setSendError(null);
    const myGen = genRef.current;
    const history: { role: "system" | "user" | "assistant"; content: string }[] = [];
    if (systemPrompt.trim()) history.push({ role: "system", content: systemPrompt });
    for (const m of messages) {
      if (m.role === "user" || m.role === "assistant") history.push({ role: m.role, content: m.content });
    }
    history.push({ role: "user", content: text });
    setInput("");
    setMessages((prev) => [...prev, { role: "user", content: text }, { role: "assistant", content: "", reasoning: "", job: null }]);
    api.chatSend({ base_url: engineUrl, model, messages: history, thinking, max_tokens: null })
      .then((id) => {
        if (genRef.current !== myGen) return;
        jobRef.current = id;
        setJob(id);
        setMessages((prev) => prev.map((m) => m.role === "assistant" && m.job === null ? { ...m, job: id } : m));
      })
      .catch((e) => {
        if (genRef.current !== myGen) return;
        setSendError(errorText(e));
        jobRef.current = null;
        setJob(null);
        setMessages((prev) => prev.filter((m) => !(m.role === "assistant" && m.job === null)));
      });
  };

  const stop = () => { if (job !== null) api.jobCancel(job); };

  const newChat = () => {
    genRef.current += 1;
    setMessages([]);
    setInput("");
    setSendError(null);
    jobRef.current = null;
    setJob(null);
  };

  const noEngines = engines.length === 0 && !detectError;

  return (
    <div>
      <h1 className="big">Chat</h1>
      {detectError && <div className="notice error">{detectError}</div>}
      {noEngines && <div className="notice">No engine is running. Start one from the Engines page to chat.</div>}
      {sendError && <div className="notice error">{sendError}</div>}

      <div className="form" style={{ marginTop: 12 }}>
        <label>Engine
          <select value={engineUrl} onChange={(e) => setEngineUrl(e.target.value)} disabled={engines.length === 0}>
            {engines.map((e) => (<option key={e.base_url} value={e.base_url}>{e.kind} · {e.base_url}</option>))}
          </select>
        </label>
        <label>Model
          <select value={model} onChange={(e) => setModel(e.target.value)} disabled={chatModels.length === 0}>
            {chatModels.map((m) => (<option key={m.id} value={m.id}>{m.id}</option>))}
          </select>
        </label>
        <label>Thinking
          <select value={thinking} onChange={(e) => setThinking(e.target.value as Thinking)}>
            <option value="off">off</option>
            <option value="on">on</option>
            <option value="default">default</option>
          </select>
        </label>
      </div>

      <label style={{ display: "block", marginTop: 12 }}>System prompt
        <textarea value={systemPrompt} onChange={(e) => setSystemPrompt(e.target.value)} rows={2} />
      </label>

      <div className="chat-thread" ref={threadRef} style={{ marginTop: 12 }} aria-live="polite">
        {messages.length === 0 && (
          <p className="muted" style={{ textAlign: "center", padding: "18px 0" }}>Start the conversation; your messages will appear here.</p>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`bubble ${m.role === "user" ? "user" : "assistant"}`}>
            <span className="role">{m.role === "user" ? "You" : "Assistant"}</span>
            {m.reasoning && m.reasoning.trim() !== "" && (
              <p className="reasoning">Reasoning: {m.reasoning}</p>
            )}
            <p>{m.content || (job === m.job ? <span className="typing">…</span> : "")}</p>
            {m.stats && (
              <p className="stats num">{tps(m.stats.tokens_per_s)} tok/s · TTFT {seconds(m.stats.ttft_s)}</p>
            )}
            {m.error && <p className="error">{m.error}</p>}
          </div>
        ))}
      </div>

      <div className="toolbar" style={{ marginTop: 12 }}>
        {job !== null && (
          <button type="button" onClick={stop}>Stop</button>
        )}
        <button type="button" onClick={newChat}>New chat</button>
      </div>

      <div className="form" style={{ marginTop: 12, alignItems: "end" }}>
        <label style={{ gridColumn: "span 3" }}>Message
          <textarea value={input} onChange={(e) => setInput(e.target.value)} rows={2} />
        </label>
        <button type="button" className="primary" onClick={send} disabled={!input.trim() || !engineUrl || !model || job !== null || engines.length === 0}>Send</button>
      </div>
    </div>
  );
}
