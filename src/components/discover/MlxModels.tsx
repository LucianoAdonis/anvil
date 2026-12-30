// MLX models for Apple Silicon: curated mlx-community builds of the hub models (whole Hugging
// Face repos, not GGUF files), downloaded into the shared models folder under mlx/ and served
// by mlx_lm.server. docs/MLX.md.
import { msg, rich, t } from "../../lib/i18n";
import { useEffect, useState } from "react";
import { engineOpsApi, mlxApi, type FitLabel, type LoadOptions, type MlxDownloadPlan, type MlxSuggestionEntry } from "../../lib/api";
import { bytes, errorText } from "../../lib/format";
import { followOutcome, outcomeLine, refusalAfter, type NoteLine, type Refusal } from "../../lib/startOutcome";
import { LineNote, RefusalNote } from "../engines/StartDecisionNote";
import { Badge, Button, Chip, EmptyState, Notice, SkeletonCards, type Tone } from "../ui";

const FIT_TEXT: Record<FitLabel, { tone: Tone; text: string }> = {
  fits: { tone: "ok", text: msg("Fits this Mac") },
  tight: { tone: "warn", text: msg("Tight fit") },
  offload: { tone: "warn", text: msg("Too big for the GPU share") },
  too_big: { tone: "bad", text: msg("Too big for this Mac") },
};

function thinkingText(state: string): string {
  if (state === "hybrid") return t("thinking can be switched off");
  if (state === "always") return t("always thinks");
  if (state === "effort") return t("reasoning effort levels");
  return t("no thinking");
}

/** Curated MLX downloads with fit, size and bits per weight; Download queues the whole repo. */
export default function MlxModels({ mlxInstalled }: { mlxInstalled: boolean }) {
  const [entries, setEntries] = useState<MlxSuggestionEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessageLine] = useState<NoteLine | null>(null);
  const setMessage = (text: string | null) => setMessageLine(text ? { tone: "success", text, detail: null } : null);
  const [refused, setRefused] = useState<{ path: string; repo: string; refusal: Refusal } | null>(null);
  const [preview, setPreview] = useState<MlxDownloadPlan | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [queued, setQueued] = useState<Set<string>>(new Set());

  async function load() {
    try { setEntries(await mlxApi.suggestions()); setError(null); } catch (e) { setEntries([]); setError(errorText(e)); }
  }
  useEffect(() => { void load(); }, []);

  async function review(repo: string) {
    setBusy(repo); setError(null); setMessage(null);
    try { setPreview(await mlxApi.downloadPlan(repo)); } catch (e) { setError(errorText(e)); } finally { setBusy(null); }
  }

  async function download(repo: string) {
    setBusy(repo); setError(null);
    try {
      const p = await mlxApi.download(repo);
      setPreview(null);
      setQueued((q) => new Set(q).add(repo));
      setMessage(p.queued.length === 0
        ? t("{repo} is already in the models folder.", { repo: p.repo })
        : t("Queued {queued} files of {repo} ({p}) on the Downloads page. It lands in {dest}.", { queued: p.queued.length, repo: p.repo, p: bytes(p.bytes), dest: p.dest }));
    } catch (e) { setError(errorText(e)); } finally { setBusy(null); }
  }

  /** `opts`: "Use port N" or "Replace" after a refused start. */
  async function start(path: string, repo: string, opts: LoadOptions = {}) {
    setBusy(repo); setError(null); setRefused(null);
    try {
      const out = opts.port != null || opts.replace ? await engineOpsApi.load("mlxlm", path, null, opts) : await engineOpsApi.load("mlxlm", path, null);
      const said = outcomeLine(out);
      // Already served: nothing was started and no command ran.
      setMessageLine(out.reused ? said : { tone: "success", text: `${out.message}${out.command ? t(" (ran: {command})", { command: out.command }) : ""}`, detail: said.detail });
      void followOutcome("mlxlm", out);
    } catch (e) {
      const reason = errorText(e);
      // MLX-LM replaces Anvil's own server by default, so a refusal is about somebody else's.
      const refusal = await refusalAfter({ engine: "mlxlm", model: path, port: opts.port ?? null, replace: true }, reason);
      if (refusal) setRefused({ path, repo, refusal });
      else setError(reason);
    } finally { setBusy(null); }
  }

  return (
    <section className="stack" aria-label={t("MLX models")}>
      <p className="small muted">
        {rich("MLX builds from the mlx-community organisation on Hugging Face. Each is a folder of safetensors files, downloaded whole into your models folder under {mlx} and served by MLX-LM ({mlxlmserver}). Sizes are the whole download; bits per weight include the quantization scales.", { mlx: <code>mlx/</code>, mlxlmserver: <code>mlx_lm.server</code> })}
      </p>
      {!mlxInstalled && <Notice tone="info">{t("Install MLX-LM on the Engines page to run these. You can download them first.")}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {message && <LineNote line={message} />}
      {refused && (
        <RefusalNote
          refusal={refused.refusal}
          busy={busy !== null}
          onUsePort={(port) => void start(refused.path, refused.repo, { port })}
          onReplace={() => void start(refused.path, refused.repo, { replace: true })}
        />
      )}
      {preview && (
        <div className="card stack" style={{ gap: 8 }} aria-label={t("MLX download preview")}>
          <div className="cmd" title={t("What Anvil will download")}>
            {t("{skipped} files from huggingface.co/{repo} ({preview}) into {dest}", { skipped: preview.files - preview.skipped, repo: preview.repo, preview: bytes(preview.bytes), dest: preview.dest })}
          </div>
          <div className="row small" style={{ gap: 8 }}>
            {preview.quantization && <Chip>{preview.quantization}</Chip>}
            {preview.fit && <Badge tone={FIT_TEXT[preview.fit].tone}>{t(FIT_TEXT[preview.fit].text)}</Badge>}
            {preview.skipped > 0 && <span className="subtle">{t("{skipped} already there", { skipped: preview.skipped })}</span>}
          </div>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <Button onClick={() => setPreview(null)}>{t("Cancel")}</Button>
            <Button variant="primary" icon="download" loading={busy === preview.repo} onClick={() => void download(preview.repo)}>{t("Start download")}</Button>
          </div>
        </div>
      )}
      {entries === null ? (
        <SkeletonCards count={3} lines={1} label={t("Loading MLX models")} />
      ) : entries.length === 0 ? (
        <EmptyState icon="models" title={t("No MLX models listed")} compact>{t("Refresh the model list on the General tab.")}</EmptyState>
      ) : (
        <ul className="quants" aria-label={t("MLX downloads")}>
          {entries.map(({ suggestion: s, fit, downloaded, partial, path }) => {
            const f = FIT_TEXT[fit];
            return (
              <li className="quant-row" key={s.id} aria-label={`${s.name} ${s.label}`}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="cell-main truncate" title={s.repo}>{s.name} <span className="mono small subtle">{s.repo}</span></div>
                  <div className="row small subtle" style={{ gap: 6 }}>
                    <Chip accent>{s.label}</Chip>
                    <span className="num">{bytes(s.bytes)}</span>
                    <span className="num">{t("{replace} bits per weight", { replace: s.bits_per_weight.toFixed(2).replace(/0$/, "") })}</span>
                    <span>{thinkingText(s.thinking)}</span>
                  </div>
                </div>
                <Badge tone={f.tone}>{t(f.text)}</Badge>
                {downloaded && path ? (
                  <>
                    <Badge tone="ok">{t("Downloaded")}</Badge>
                    {mlxInstalled && (
                      <Button size="sm" icon="play" loading={busy === s.repo} disabled={busy !== null} aria-label={t("Start {repo}", { repo: s.repo })} onClick={() => void start(path, s.repo)}>{t("Start")}</Button>
                    )}
                  </>
                ) : queued.has(s.repo) ? (
                  <Badge tone="accent" dot>{t("Downloading")}</Badge>
                ) : (
                  <Button size="sm" icon="download" loading={busy === s.repo} disabled={busy !== null} aria-label={t("Download {repo}", { repo: s.repo })} onClick={() => void review(s.repo)}>
                    {partial ? t("Resume") : t("Download")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
