import { useEffect, useRef, useState } from "react";
import { api, ENGINE_NAMES, type ChatDelta, type EngineStatus, type JobDoneEvent, type Thinking } from "../lib/api";
import { errorText, seconds, tps } from "../lib/format";
import { Button, Card, CardHeader, Icon, Notice, PageHeader } from "../components/ui";

interface Msg {
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  stats?: { ttft_s: number | null; tokens_per_s: number | null } | null;
  error?: string | null;
  job?: number | null;
}

const STARTERS = [
  "Explain KV cache quantization in two sentences.",
  "Write a Python function that parses a GGUF header.",
  "What does flash attention change?",
];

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
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  // Keep the latest message in view as it streams in.
  useEffect(() => {
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  // Grow the composer with its text, up to the CSS max height.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [input]);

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
    let disposed = false;
    api.onChatDelta((e: ChatDelta) => {
      if (jobRef.current !== e.job) return;
      setMessages((prev) => prev.map((m) => m.role === "assistant" && m.job === e.job ? { ...m, content: m.content + e.content, reasoning: (m.reasoning ?? "") + e.reasoning } : m));
    }).then((fn) => { if (disposed) fn(); else unsubDelta = fn; });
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
    }).then((fn) => { if (disposed) fn(); else unsubDone = fn; });
    return () => { disposed = true; unsubDelta?.(); unsubDone?.(); };
  }, []);

  const currentEngine = engines.find((e) => e.base_url === engineUrl) ?? null;
  const chatModels = (currentEngine?.models ?? []).filter((m) => m.loaded && !m.embedding);

  // Keep the selected model valid for the current engine.
  useEffect(() => {
    if (chatModels.length === 0) { setModel(""); return; }
    if (!chatModels.some((m) => m.id === model)) setModel(chatModels[0].id);
  }, [engineUrl, chatModels.map((m) => m.id).join("|"), model]); // eslint-disable-line react-hooks/exhaustive-deps

  const canSend = !!input.trim() && !!engineUrl && !!model && job === null && engines.length > 0;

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
    <div className="page page-fill">
      <PageHeader
        eyebrow="Run"
        title="Chat"
        actions={
          <div className="chat-toolbar">
            <label>Engine
              <select value={engineUrl} onChange={(e) => setEngineUrl(e.target.value)} disabled={engines.length === 0}>
                {engines.map((e) => (<option key={e.base_url} value={e.base_url}>{ENGINE_NAMES[e.kind]} · {e.base_url.replace(/^https?:\/\//, "")}</option>))}
              </select>
            </label>
            <label style={{ minWidth: 200 }}>Model
              <select value={model} onChange={(e) => setModel(e.target.value)} disabled={chatModels.length === 0}>
                {chatModels.map((m) => (<option key={m.id} value={m.id}>{m.id}</option>))}
              </select>
            </label>
            <label style={{ minWidth: 110 }}>Thinking
              <select value={thinking} onChange={(e) => setThinking(e.target.value as Thinking)}>
                <option value="off">off</option>
                <option value="on">on</option>
                <option value="default">default</option>
              </select>
            </label>
            <Button icon="plus" onClick={newChat}>New chat</Button>
          </div>
        }
      />

      {detectError && <Notice tone="error">{detectError}</Notice>}
      {noEngines && <Notice tone="warn">No engine is running. Start one from the Engines page to chat.</Notice>}
      {sendError && <Notice tone="error">{sendError}</Notice>}

      <div className="chat-layout">
        <div className="chat-main">
          <div className="chat-thread" ref={threadRef} aria-live="polite" aria-label="Conversation" role="log">
            {messages.length === 0 && (
              <div className="chat-empty">
                <span className="empty-icon"><Icon name="chat" size={22} /></span>
                <p className="empty-title">Start the conversation</p>
                <p className="muted">Your messages and the model's replies appear here, with speed for every reply.</p>
                <div className="suggestions">
                  {STARTERS.map((s) => (
                    <button key={s} type="button" className="suggestion" onClick={() => { setInput(s); inputRef.current?.focus(); }}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((m, i) => (
              <div key={i} className={`msg ${m.role}`}>
                <span className={`avatar ${m.role}`} aria-hidden="true">
                  {m.role === "user" ? <Icon name="user" size={15} /> : <Icon name="anvil" size={17} />}
                </span>
                <div className="bubble">
                  <span className="role">{m.role === "user" ? "You" : model || "Assistant"}</span>
                  {m.reasoning && m.reasoning.trim() !== "" && (
                    <details className="reasoning" open>
                      <summary><Icon name="chevronRight" size={12} />Reasoning</summary>
                      <p>{m.reasoning}</p>
                    </details>
                  )}
                  {m.content ? (
                    <p>{m.content}</p>
                  ) : job === m.job && !m.error ? (
                    <span className="typing" role="status" aria-label="Generating"><i /><i /><i /></span>
                  ) : null}
                  {m.stats && (
                    <div className="stats">
                      <span><Icon name="zap" size={12} /> {tps(m.stats.tokens_per_s)} tok/s</span>
                      <span>TTFT {seconds(m.stats.ttft_s)}</span>
                    </div>
                  )}
                  {m.error && <p className="error">{m.error}</p>}
                </div>
              </div>
            ))}
          </div>

          <div className="composer">
            <div className="composer-box">
              <textarea
                ref={inputRef}
                aria-label="Message"
                rows={1}
                value={input}
                placeholder={model ? `Message ${model}` : "Start an engine to chat"}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    if (canSend) send();
                  }
                }}
              />
              {job !== null && (
                <Button type="button" variant="danger" icon="stop" onClick={stop}>Stop</Button>
              )}
              <Button type="button" variant="primary" icon="send" onClick={send} disabled={!canSend}>Send</Button>
            </div>
            <div className="composer-hint">
              <span><kbd>Enter</kbd> to send</span>
              <span><kbd>Shift</kbd> + <kbd>Enter</kbd> for a new line</span>
            </div>
          </div>
        </div>

        <aside className="chat-side" aria-label="Chat settings">
          <Card>
            <CardHeader title="Instructions" />
            <label>System prompt
              <textarea value={systemPrompt} onChange={(e) => setSystemPrompt(e.target.value)} rows={5} placeholder="For example: answer briefly and cite file names." />
              <span className="field-hint">Sent first with every message in this chat.</span>
            </label>
          </Card>
          <Card>
            <CardHeader title="Session" />
            <dl className="dl">
              <dt>Engine</dt>
              <dd>{currentEngine ? ENGINE_NAMES[currentEngine.kind] : "none"}</dd>
              <dt>Thinking</dt>
              <dd>{thinking}</dd>
              <dt>Messages</dt>
              <dd className="num">{messages.length}</dd>
            </dl>
            <p className="small subtle" style={{ marginTop: 12 }}>
              Thinking is off by default, so replies come straight away and speeds compare fairly with benchmarks.
            </p>
          </Card>
        </aside>
      </div>
    </div>
  );
}
