import { msg, rich, t } from "../lib/i18n";
import { FromData, fromData } from "../lib/fromData";
import BudgetPlanner from "../components/builds/BudgetPlanner";
// Your build: what to expect. The tier this PC falls in, what people with similar hardware run and
// how fast (community reports with sources), the most capable model that runs fully on the GPU,
// the most capable one that needs RAM offload, and what an upgrade would unlock. docs/BUILDS.md.
import { useEffect, useState } from "react";
import { api, buildsApi } from "../lib/api";
import type { BuildPick, BuildPlacement, BuildSpeed, BuildView, FitLabel } from "../lib/api";
import type { PageId } from "../App";
import { bytes, errorText } from "../lib/format";
import { Badge, Button, Card, Chip, Icon, Notice, PageHeader, Section, SkeletonCards, Stat, TableWrap, useToast, type Tone } from "../components/ui";
import BuildEvidence, { Source } from "../components/builds/BuildEvidence";
import { HelpTip } from "../components/help/HelpTip";
import { Tip } from "../components/Tip";
import { useExperience } from "../lib/experience";

const FIT: Record<FitLabel, { tone: Tone; text: string }> = {
  fits: { tone: "ok", text: msg("Fits the GPU") },
  tight: { tone: "warn", text: msg("Tight fit") },
  offload: { tone: "warn", text: msg("Needs RAM offload") },
  too_big: { tone: "bad", text: msg("Too big") },
};

const PLACEMENT: Record<BuildPlacement, string> = {
  gpu: msg("All on GPU"),
  moe_offload: msg("Experts in RAM"),
  layer_offload: msg("Layers in RAM"),
  cpu: msg("CPU only"),
  unified: msg("Unified memory"),
};

const BASIS: Record<BuildSpeed["basis"], string> = {
  same_model_this_tier: msg("reported for this model on this tier"),
  same_model_other_tier: msg("reported for this model on other builds"),
  tier_similar_placement: msg("reported for other models in the same placement group on this tier, so only a rough guide"),
};

function tps(n: number): string {
  return n >= 100 ? n.toFixed(0) : n.toFixed(1);
}

function range(lo: number, hi: number): string {
  return lo === hi ? tps(lo) : t("{low} to {high}", { low: tps(lo), high: tps(hi) });
}

function gb(bytesN: number): string {
  return `${Math.round(bytesN / 1024 ** 3)} GB`;
}

function paramsText(p: BuildPick): string {
  if (p.params_b == null) return t("size unknown");
  const total = p.params_b >= 10 ? p.params_b.toFixed(0) : p.params_b.toFixed(1);
  return p.active_params_b != null ? t("{total}B total, {active_params_b}B active (MoE)", { total, active_params_b: p.active_params_b }) : t("{total}B dense", { total });
}

function Speed({ s }: { s: BuildSpeed | null }) {
  if (!s) return <p className="small muted">{t("No community report covers this setup yet.")}</p>;
  const sources = s.reports.slice(0, 3);
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row">
        <Badge tone="accent">{t("Decode {decode_high} tok/s", { decode_high: range(s.decode_low, s.decode_high) })}</Badge>
        {s.prefill_low != null && s.prefill_high != null && <Badge>{t("Prefill {prefill_high} tok/s", { prefill_high: range(s.prefill_low, s.prefill_high) })}</Badge>}
        <Badge title={s.label === "community report" ? t("Not measured by Anvil") : undefined}>{fromData(s.label)}</Badge>
      </div>
      <p className="small muted">
        {t("{basis}. Sources:", { basis: t(BASIS[s.basis]) })}{" "}
        {sources.map((r, i) => (
          <span key={`${r.source_url}-${i}`}>
            {i > 0 && "; "}
            <Source url={r.source_url}>{r.setup.split(",")[0]}, {r.date}</Source>
          </span>
        ))}
        {s.reports.length > sources.length && t("; {sources} more", { sources: s.reports.length - sources.length })}.
      </p>
    </div>
  );
}

const requestKey = (pick: BuildPick) => JSON.stringify([pick.repo, pick.files, pick.file_bytes]);

function PickCard({ title, hint, pick, busy, requested, onDownload, onBenchmark }: {
  title: string;
  hint: string;
  pick: BuildPick | null;
  busy: boolean;
  requested?: string;
  onDownload: (p: BuildPick) => void;
  onBenchmark: (p: BuildPick) => void;
}) {
  const id = `pick-${title.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    // A row: the way it runs and why | the pick, its fit, speed and actions.
    <Card as="article" aria-labelledby={id} className="pick-card">
      <div className="pick-card-what">
        <h2 id={id} className="card-title-sm">{title}</h2>
        <p className="small subtle">{hint}</p>
      </div>
      {!pick ? (
        <p className="small muted">{t("Nothing in the Model Hub fits this way.")}</p>
      ) : (
        <div className="stack" style={{ gap: 10 }}>
          <div>
            <h3>{pick.name}</h3>
            <p className="small muted">{paramsText(pick)}{pick.score != null ? t(" · index {toFixed}", { toFixed: pick.score.toFixed(1) }) : t(" · not scored on the index")}</p>
          </div>
          <div className="chips">
            <Chip accent>{pick.quant}</Chip>
            <Badge>{bytes(pick.bytes)}{pick.files.length > 1 ? t(" in {files} files", { files: pick.files.length }) : ""}</Badge>
            <Badge tone={FIT[pick.fit].tone} dot>{t(FIT[pick.fit].text)}</Badge>
            {pick.gpu_share < 1 && <Badge>{t("About {gpu_share}% in GPU memory", { gpu_share: Math.round(pick.gpu_share * 100) })}</Badge>}
          </div>
          <Speed s={pick.expected} />
          {pick.notes.map((n) => <p className="small" key={n}><FromData text={n} /></p>)}
          <div className="row">
            {pick.downloaded ? (
              <Badge title={t("Verify location, size and completeness in Models.")}>{t("File names found in library")}</Badge>
            ) : requested ? (
              <Badge tone="accent">{t("{requested} · Check Models for progress", { requested })}</Badge>
            ) : (
              <Button size="sm" icon="download" loading={busy} aria-label={t("Download {name} {quant}", { name: pick.name, quant: pick.quant })} onClick={() => onDownload(pick)}>
                {t("Download")}
              </Button>
            )}
            <Button size="sm" variant="ghost" icon="benchmarks" aria-label={t("Benchmark {name}", { name: pick.name })} onClick={() => onBenchmark(pick)}>
              {t("Benchmark this")}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

export default function Builds({ onNavigate }: { onNavigate?: (p: PageId) => void }) {
  const [loaded, setLoaded] = useState<{ tier: string; view: BuildView } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tier, setTier] = useState("");
  const view = loaded?.tier === tier ? loaded.view : null;
  const { showGuidance } = useExperience();
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [requests, setRequests] = useState<Map<string, string>>(new Map());
  const toast = useToast();

  useEffect(() => {
    let live = true;
    buildsApi.buildView(tier || null)
      .then((v) => { if (live) { setLoaded({tier, view:v}); setError(null); } })
      .catch((e) => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [tier]);

  const download = async (p: BuildPick) => {
    const key = requestKey(p);
    if (busy.has(key) || requests.has(key) || !p.files.length) return;
    if (p.fit === "too_big" && !window.confirm(t("{name} exceeds the selected memory estimate. Download anyway?", { name: p.name + " " + p.quant }))) return;
    setBusy((b) => new Set(b).add(key));
    setError(null);
    let accepted = 0;
    let present = 0;
    try {
      // The downloader checks free space against each file. Split weights can be very uneven.
      const sizes = p.file_bytes?.length === p.files.length ? p.file_bytes : p.files.length === 1 ? [p.bytes] : [];
      for (const [i, path] of p.files.entries()) {
        const size = Number.isSafeInteger(sizes[i]) && sizes[i] > 0 ? sizes[i] : null;
        try {
          await api.downloadEnqueue({ repo: p.repo, path, sha256: null, size });
          accepted++;
        } catch (e) {
          if (/already in the library$/.test(errorText(e))) present++;
          else if (!/already in the download queue$/.test(errorText(e))) throw e;
        }
      }
      const note = t("{accepted} requested · {present} already present · {queued} already queued", { accepted, present, queued: p.files.length - accepted - present });
      setRequests((previous) => new Map(previous).set(key, note));
      toast({ tone: "info", title: p.name + " " + p.quant, text: t("{note}. Review transfers on the Models page.", { note }) });
    } catch (e) {
      setError(t("Could not submit the full set for {name}. Requests accepted so far · {accepted}. Review Downloads before retrying. {why}", { name: p.name, accepted, why: errorText(e) }));
    } finally {
      setBusy((b) => { const n = new Set(b); n.delete(key); return n; });
    }
  };

  const benchmark = (p: BuildPick) => {
    toast({ tone: "info", title: t("Load {name} in an engine, then run a suite", { name: p.name }), text: p.fit === "offload" ? t("For offload, start llama.cpp with --n-cpu-moe and a large -ub (4096) so prompts read fast.") : t("Thinking off makes runs comparable.") });
    onNavigate?.("benchmarks");
  };

  const own = view?.tier;
  const plan = view?.plan;
  const pickProps = (p: BuildPick | null) => ({
    pick: p,
    busy: p ? busy.has(requestKey(p)) : false,
    requested: p ? requests.get(requestKey(p)) : undefined,
    onDownload: download,
    onBenchmark: benchmark,
  });

  return (
    <div className="page">
      <PageHeader
        title={t("What runs on my PC")}
        description={showGuidance ? t("What people with hardware like yours run, how fast it goes, and the biggest model you can push to.") : undefined}
        actions={
          <label className="inline">
            {t("Show")}
            <select aria-label={t("Build tier")} value={tier} onChange={(e) => { setError(null); setTier(e.target.value); }}>
              <option value="">{t("This PC")}</option>
              {(loaded?.view.tiers ?? []).map((x) => <option key={x.id} value={x.id}>{fromData(x.name)}</option>)}
            </select>
          </label>
        }
      />

      {error && <Notice tone="error">{error}</Notice>}
      {!view && !error && <SkeletonCards count={3} lines={4} label={t("Matching your hardware")} />}

      {view && own && plan && (
        <div className="stack-lg">
          <Card as="section" aria-labelledby="build-tier">
            <div className="card-head">
              <span className="stat-icon"><Icon name="hardware" size={15} /></span>
              <h2 id="build-tier">{fromData(own.name)}</h2>
              <span style={{ marginLeft: "auto" }}>
                {view.browsing ? <Badge>{t("Browsing another build")}</Badge> : <Badge tone={view.matched.exact ? "ok" : "warn"} dot>{view.matched.exact ? t("Your tier") : t("Nearest tier")}</Badge>}
              </span>
            </div>
            <p><FromData text={own.summary} /></p>
            <p className="small muted">{view.browsing ? t("Planned for a typical {name} machine.", { name: fromData(own.name) }) : <FromData text={view.matched.reason} />}</p>
            <div className="chips" style={{ margin: "8px 0 14px" }}>
              {own.examples.map((x) => <Chip key={x}>{x}</Chip>)}
            </div>
            <div className="grid-tiles">
              <Stat label={t("GPU memory to plan with")} value={gb(view.budget.vram_bytes)} hint={view.machine.kind === "apple" || own.kind === "apple" ? t("Unified memory: the GPU's default share") : undefined} />
              <Stat label={t("RAM for offload")} value={gb(view.budget.ram_bytes)} />
              <Stat label={t("Reports on this tier")} value={own.reports.length} hint={t("Data {version}", { version: view.version })} />
            </div>
            <BudgetPlanner key={`${own.id}:${view.budget.vram_bytes}:${view.budget.ram_bytes}`} view={view} />
          </Card>

          <Tip id="builds:note" title={t("How this page reads these numbers")} generic><FromData text={view.note} /></Tip>

          <Section title={t("Push your limits")} hint={t("Ranked by the Artificial Analysis index; unscored models by size")}>
            <div className="grid-cards">
              <PickCard title={t("Runs fully on the GPU")} hint={t("Highest-ranked pick within the GPU weight budget. Context and runtime overhead can change the fit.")} {...pickProps(plan.full_gpu)} />
              <PickCard
                title={t("With RAM offload")}
                hint={plan.offload_is_step_up ? t("Ranks above the GPU pick. Moving weights to system RAM can reduce speed.") : t("Bigger, but not higher on the index than the GPU pick.")}
                {...pickProps(plan.offload)}
              />
            </div>
          </Section>

          <BuildEvidence view={view} />

          <Section title={t("What people report on this tier")} hint={t("Each row as its reporter measured it, with the source")}>
            <TableWrap>
              <table>
                <thead>
                  <tr>
                    <th>{t("Model")}</th>
                    <th>{t("Setup")}</th>
                    <th>{rich("Placement {help}", { help: <HelpTip term="offload" /> })}</th>
                    <th className="num">{t("Decode tok/s")}</th>
                    <th className="num">{t("Prefill tok/s")}</th>
                    <th>{t("Test")}</th>
                    <th>{t("Source")}</th>
                  </tr>
                </thead>
                <tbody>
                  {own.reports.map((r, i) => (
                    <tr key={`${r.source_url}-${i}`}>
                      <td>
                        <div>{r.model}</div>
                        <div className="small muted">{[r.quant, r.engine].filter(Boolean).join(" · ")}</div>
                      </td>
                      <td className="small" lang="en">{r.setup}{r.flags && <div className="mono small muted">{r.flags}</div>}</td>
                      <td><Badge>{t(PLACEMENT[r.placement])}</Badge></td>
                      <td className="num">{tps(r.decode_tps)}</td>
                      <td className="num">{r.prefill_tps != null ? tps(r.prefill_tps) : "n/a"}</td>
                      <td className="small" lang="en">{r.test}{r.note && <div className="small muted">{r.note}</div>}</td>
                      <td className="small">
                        <Source url={r.source_url} />
                        <div className="muted">{r.date}</div>
                        {!r.verified && <Badge tone="warn">{t("Snippet only")}</Badge>}
                        {r.origin === "reference_pc" && <Badge tone="accent">{t("Anvil reference PC")}</Badge>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
            <ul className="small" aria-label={t("Caveats")} style={{ marginTop: 12 }}>
              {own.caveats.map((c) => (
                <li key={c.text}><FromData text={c.text} /> <Source url={c.source_url}>{t("Source")}</Source></li>
              ))}
            </ul>
          </Section>

          {view.upgrade && (
            <Card as="section" aria-labelledby="build-upgrade">
              <div className="card-head">
                <h2 id="build-upgrade">{t("What an upgrade unlocks: {name}", { name: fromData(view.upgrade.tier.name) })}</h2>
                <span style={{ marginLeft: "auto" }}>
                  <Button size="sm" variant="ghost" onClick={() => setTier(view.upgrade!.tier.id)}>{t("See that build")}</Button>
                </span>
              </div>
              <p className="small muted"><FromData text={view.upgrade.tier.summary} /></p>
              <ul>
                {view.upgrade.unlocks.map((u) => <li key={u}><FromData text={u} /></li>)}
              </ul>
              {view.upgrade.plan.full_gpu?.expected && (
                <p className="small muted">
                  {t("{name} there: decode {decode_high} tok/s ({label}).", { name: view.upgrade.plan.full_gpu.name, decode_high: range(view.upgrade.plan.full_gpu.expected.decode_low, view.upgrade.plan.full_gpu.expected.decode_high), label: view.upgrade.plan.full_gpu.expected.label })}
                </p>
              )}
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
