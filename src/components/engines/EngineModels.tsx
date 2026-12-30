import { msg, rich, t } from "../../lib/i18n";
import { tokensText } from "../bench/context";
import { useEffect, useRef, useState } from "react";
import { api, engineOpsApi, ENGINE_NAMES, type EngineKind, type EngineLocalModel, type LoadOptions } from "../../lib/api";
import { errorText } from "../../lib/format";
import { followOutcome, outcomeLine, refusalAfter, type NoteLine, type Refusal } from "../../lib/startOutcome";
import { LineNote, RefusalNote } from "./StartDecisionNote";
import { Badge, Button, Chip, Drawer, EmptyState, Notice, ProgressBar, SkeletonCards } from "../ui";

/** Engines whose models Anvil can list, load and unload. */
export const MODEL_OPS_KINDS: EngineKind[] = ["lmstudio", "ollama", "llamacpp", "mlxlm"];

const PULL_HINT: Partial<Record<EngineKind, string>> = {
  lmstudio: msg("A model key or Hugging Face repo, for example qwen/qwen3-4b"),
  ollama: msg("A tag from ollama.com/library, for example qwen3:4b"),
  mlxlm: msg("A Hugging Face MLX repo, for example mlx-community/Qwen3-1.7B-4bit"),
};

/** Engines whose Load starts a server Anvil owns (Start and Stop instead of Load and Unload). */
const STARTS_SERVER: EngineKind[] = ["llamacpp", "mlxlm"];

function gb(bytes: number | null) {
  return bytes == null ? "" : `${(bytes / 1e9).toFixed(1)} GB`;
}

interface PullState { job: number; model: string; downloaded: number | null; total: number | null; status: string }

/** Downloaded models of one engine, with Load, Unload and Start, and a pull box with progress. */
export default function EngineModels({ kind, onClose, onChanged }: { kind: EngineKind; onClose: () => void; onChanged?: () => void }) {
  const [models, setModels] = useState<EngineLocalModel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessageLine] = useState<NoteLine | null>(null);
  const setMessage = (text: string | null) => setMessageLine(text ? { tone: "success", text, detail: null } : null);
  const [refused, setRefused] = useState<{ model: EngineLocalModel; refusal: Refusal } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pullName, setPullName] = useState("");
  const [pullCommand, setPullCommand] = useState<string | null>(null);
  const [pull, setPull] = useState<PullState | null>(null);
  const pullJob = useRef<number | null>(null);
  const name = ENGINE_NAMES[kind];
  const canPull = kind === "lmstudio" || kind === "ollama" || kind === "mlxlm";

  async function load() {
    setError(null);
    try { setModels(await engineOpsApi.localModels(kind)); } catch (e) { setModels([]); setError(errorText(e)); }
  }
  useEffect(() => { void load(); }, [kind]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pull progress arrives as download jobs of type "pull".
  useEffect(() => {
    let offP: (() => void) | undefined;
    let offD: (() => void) | undefined;
    let disposed = false;
    Promise.resolve().then(() => api.onJobProgress((e) => {
      const d = (e.data ?? {}) as Record<string, unknown>;
      if (d.type !== "pull") return;
      setPull((p) => (p && p.job === e.job ? { ...p, downloaded: (d.downloaded as number | null) ?? p.downloaded, total: (d.total as number | null) ?? p.total, status: String(d.status ?? p.status) } : p));
    })).then((fn) => { if (disposed) fn(); else offP = fn; }).catch(() => {});
    Promise.resolve().then(() => api.onJobDone((e) => {
      if (pullJob.current !== e.job) return;
      pullJob.current = null;
      setPull(null);
      if (e.ok) { setMessage(e.message); void load(); onChanged?.(); } else setError(e.message);
    })).then((fn) => { if (disposed) fn(); else offD = fn; }).catch(() => {});
    return () => { disposed = true; offP?.(); offD?.(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function previewPull() {
    setError(null);
    try { setPullCommand(await engineOpsApi.pullCommand(kind, pullName.trim())); } catch (e) { setPullCommand(null); setError(errorText(e)); }
  }

  async function startPull() {
    setError(null); setMessage(null);
    try {
      const job = await engineOpsApi.pull(kind, pullName.trim());
      pullJob.current = job;
      setPull({ job, model: pullName.trim(), downloaded: null, total: null, status: t("Starting") });
      setPullCommand(null);
      setPullName("");
    } catch (e) { setError(errorText(e)); }
  }

  /** `opts`: "Use port N" or "Replace" after a refused start. */
  async function act(m: EngineLocalModel, what: "load" | "unload", opts: LoadOptions = {}) {
    setBusy(m.id); setError(null); setMessage(null); setRefused(null);
    try {
      const retry = opts.port != null || !!opts.replace;
      const out = what === "unload" ? await engineOpsApi.unload(kind, m.loaded_as ?? m.id)
        : retry ? await engineOpsApi.load(kind, m.id, null, opts) : await engineOpsApi.load(kind, m.id, null);
      if (what === "load" && out.reused) {
        // Already served: say that nothing was started, and no command ran.
        setMessageLine(outcomeLine(out));
      } else {
        const said = outcomeLine(out);
        setMessageLine({ tone: "success", text: `${out.message}${out.command ? t(" (ran: {command})", { command: out.command }) : ""}`, detail: what === "load" ? said.detail : null });
      }
      // A server of Anvil's that is starting shows as Starting everywhere until it serves the model.
      if (what === "load") void followOutcome(kind, out);
      await load();
      onChanged?.();
    } catch (e) {
      const reason = errorText(e);
      // MLX-LM replaces Anvil's own server by default; llama.cpp and LM Studio ask first.
      const refusal = what === "load" && STARTS_SERVER.concat("lmstudio").includes(kind)
        ? await refusalAfter({ engine: kind, model: m.id, port: opts.port ?? null, replace: kind === "mlxlm" || !!opts.replace }, reason)
        : null;
      if (refusal) setRefused({ model: m, refusal });
      else setError(reason);
    } finally { setBusy(null); }
  }

  const chat = (models ?? []).filter((m) => !m.embedding);
  const embed = (models ?? []).filter((m) => m.embedding);
  const loadLabel = STARTS_SERVER.includes(kind) ? t("Start") : t("Load");
  const unloadLabel = STARTS_SERVER.includes(kind) ? t("Stop") : t("Unload");

  return (
    <Drawer
      title={t("Models in {name}", { name })}
      subtitle={kind === "llamacpp" ? t("GGUF files in your library; Start runs llama-server with one")
        : kind === "mlxlm" ? t("MLX folders in your models folder (mlx/); Start runs mlx_lm.server with one")
        : t("Downloaded models; load one to chat or benchmark")}
      onClose={onClose}
      width={640}
      actions={<Button size="sm" icon="refresh" onClick={() => void load()}>{t("Refresh")}</Button>}
    >
      <div className="stack">
        {error && <Notice tone="error">{error}</Notice>}
        {message && <LineNote line={message} />}
        {refused && (
          <RefusalNote
            refusal={refused.refusal}
            busy={busy !== null}
            onUsePort={(port) => void act(refused.model, "load", { port })}
            onReplace={() => void act(refused.model, "load", { replace: true })}
          />
        )}

        {canPull && (
          <form className="stack" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); if (pullName.trim()) void previewPull(); }} aria-label={t("Download into {name}", { name })}>
            <label>{kind === "mlxlm" ? t("Download an MLX model") : t("Pull a model")}
              <input type="text" value={pullName} onChange={(e) => { setPullName(e.target.value); setPullCommand(null); }} placeholder={PULL_HINT[kind] && t(PULL_HINT[kind])} spellCheck={false} />
            </label>
            {pullCommand && <div className="cmd" title={t("What Anvil will run")}>{pullCommand}</div>}
            <div className="row" style={{ justifyContent: "flex-end" }}>
              {!pullCommand ? (
                <Button type="submit" icon="download" disabled={!pullName.trim() || !!pull}>{t("Review pull")}</Button>
              ) : (
                <Button variant="primary" icon="download" onClick={() => void startPull()} disabled={!!pull}>{t("Pull {trim}", { trim: pullName.trim() })}</Button>
              )}
            </div>
          </form>
        )}
        {kind === "llamacpp" && <p className="small muted">{t("Download GGUF files on the Discover page or from Models; they show up here.")}</p>}
        {kind === "mlxlm" && <p className="small muted">{t("The whole repo is downloaded on the Downloads page (resumable); Discover lists MLX builds of the hub models. A model shows here once every file is in.")}</p>}

        {pull && (
          <div className="stack" style={{ gap: 6 }} aria-live="polite">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <span className="small">{rich("Pulling {pullmodel}", { pullmodel: <strong>{pull.model}</strong> })}</span>
              <Button size="sm" variant="ghost" onClick={() => { void api.jobCancel(pull.job).catch(() => {}); }}>{t("Cancel")}</Button>
            </div>
            <ProgressBar label={t("Pulling {model}", { model: pull.model })} value={pull.downloaded} max={pull.total ?? 1} />
            <span className="small subtle truncate">{pull.status}{pull.total && pull.downloaded != null && pull.total > 1000 ? ` · ${gb(pull.downloaded)} / ${gb(pull.total)}` : ""}</span>
          </div>
        )}

        {models === null ? (
          <SkeletonCards count={2} lines={1} label={t("Reading {name}'s models", { name })} />
        ) : chat.length === 0 ? (
          <EmptyState icon="models" title={t("No {name} models yet", { name })} compact>
            {kind === "llamacpp" ? t("Download a GGUF file on the Discover page, or add a models folder in Settings.") : canPull ? t("Type a model name above and pull it.") : null}
          </EmptyState>
        ) : (
          <ul className="model-ops-list" aria-label={t("{name} models", { name })}>
            {chat.map((m) => (
              <li key={m.id} className="model-ops-row" aria-label={m.name}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="cell-main truncate" title={m.id}>{m.name}</div>
                  <div className="row small subtle" style={{ gap: 6 }}>
                    {m.quantization && <Chip>{m.quantization}</Chip>}
                    {m.size_bytes != null && <span className="num">{gb(m.size_bytes)}</span>}
                    {m.loaded && m.context_length && <span className="num">{t("{context_length} ctx", { context_length: tokensText(m.context_length) })}</span>}
                    {!STARTS_SERVER.includes(kind) && m.id !== m.name && <span className="mono truncate">{m.id}</span>}
                  </div>
                </div>
                {m.loaded ? <Badge tone="ok" dot>{t("Loaded")}</Badge> : <Badge>{t("On disk")}</Badge>}
                {m.loaded ? (
                  <Button size="sm" variant="danger" icon="stop" loading={busy === m.id} disabled={busy !== null} onClick={() => void act(m, "unload")}>{unloadLabel}</Button>
                ) : (
                  <Button size="sm" icon="play" loading={busy === m.id} disabled={busy !== null} onClick={() => void act(m, "load")}>{loadLabel}</Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {embed.length > 0 && <p className="small subtle">{embed.length === 1 ? t("1 embedding model") : t("{embed} embedding models", { embed: embed.length })}{" "}{t("not shown (they cannot chat).")}</p>}
      </div>
    </Drawer>
  );
}
