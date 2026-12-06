// Storage insights on the Hardware page: one card per physical drive (bus, PCIe link, likely CPU or
// chipset lanes, measured speed), what to do about it, and expected model load times.
import { useEffect, useState } from "react";
import { storageApi } from "../../lib/api";
import type { MovePlan, SpeedKind, SpeedResult, StorageAdviceItem, StorageDrive, StorageView } from "../../lib/api";
import { bytes, errorText } from "../../lib/format";
import { Tip } from "../Tip";
import { tipSlug } from "../../lib/tips";
import { Badge, Button, Card, Icon, Modal, Notice, ProgressBar, Section, Skeleton, TableWrap, type Tone } from "../ui";
import { ForNewcomers } from "../../lib/experience";

const BUS: Record<string, string> = { nvme: "NVMe", sata: "SATA", usb: "USB", sas: "SAS", raid: "RAID", virtual: "Virtual", other: "Other" };
const MEDIA: Record<string, string> = { ssd: "SSD", hdd: "HDD", unknown: "" };

export function gbps(mbps: number): string {
  return mbps >= 1000 ? `${(mbps / 1000).toFixed(1)} GB/s` : `${Math.round(mbps)} MB/s`;
}

export function loadTime(s: number): string {
  if (!Number.isFinite(s)) return "n/a";
  if (s >= 90) return `${(s / 60).toFixed(1)} min`;
  return s >= 10 ? `${Math.round(s)} s` : `${s.toFixed(1)} s`;
}

/** "PCIe 5.0 x4", and whether it runs below what the drive supports. */
export function linkLabel(d: StorageDrive): { text: string; below: boolean; max: string } | null {
  const l = d.link;
  if (!l || l.current_gen == null || l.current_width == null) return null;
  const below = (l.max_gen != null && l.current_gen < l.max_gen) || (l.max_width != null && l.current_width < l.max_width);
  return { text: `PCIe ${l.current_gen}.0 x${l.current_width}`, below, max: l.max_gen != null ? `PCIe ${l.max_gen}.0 x${l.max_width ?? "?"}` : "unknown" };
}

function attachmentBadge(d: StorageDrive): { text: string; tone: Tone } {
  if (d.bus === "usb") return { text: "External USB", tone: "neutral" };
  if (d.attachment === "cpu") return { text: "Likely CPU lanes", tone: "ok" };
  if (d.attachment === "chipset") return { text: "Likely chipset lanes", tone: "accent" };
  return { text: "Lanes unknown", tone: "neutral" };
}


function SpeedRow({ label, result, expected, scale }: { label: string; result: SpeedResult | undefined; expected?: number; scale: number }) {
  // 0, not null: a null value would draw an indeterminate (busy) bar.
  const value = result?.mb_per_s ?? expected ?? 0;
  return (
    <div className="stack" style={{ gap: 4 }}>
      <div className="row small" style={{ justifyContent: "space-between" }}>
        <span style={{ fontWeight: 600 }}>{label}</span>
        <span className="num muted">
          {result ? (
            <>
              <strong style={{ color: "var(--text)" }}>{gbps(result.mb_per_s)}</strong> measured{result.cache_bypassed ? "" : " (OS cache not bypassed)"}
            </>
          ) : expected != null ? (
            `about ${gbps(expected)} expected`
          ) : (
            "not measured"
          )}
        </span>
      </div>
      <ProgressBar label={`${label} speed`} value={value} max={scale} tone={result ? "ok" : undefined} />
    </div>
  );
}

function MovePlanModal({ plan, libraryDir, onClose }: { plan: MovePlan; libraryDir: string; onClose: () => void }) {
  const faster = plan.saves_s >= 0;
  return (
    <Modal title={`Move the library to ${plan.to_mount}`} onClose={onClose} width={640} footer={<Button onClick={onClose}>Close</Button>}>
      <div className="stack">
        <Notice tone={faster ? "info" : "warn"}>
          {faster
            ? `Each load of the largest model would take about ${loadTime(plan.saves_s)} less.`
            : `This drive is slower: each load of the largest model would take about ${loadTime(-plan.saves_s)} more. Move only for space.`}{" "}
          Anvil only lists the steps; it does not move files.
        </Notice>
        <div className="small muted">
          From <span className="mono">{libraryDir}</span> to <span className="mono">{plan.target_dir}</span> ({bytes(plan.bytes)} of model files).
        </div>
        <ol className="stack" style={{ gap: 8, paddingLeft: 20, margin: 0 }}>
          {plan.steps.map((s, i) => (
            <li key={i} className="small" style={{ overflowWrap: "anywhere" }}>{s}</li>
          ))}
        </ol>
      </div>
    </Modal>
  );
}

function DriveCard({ d, view, busy, onTest, onPlan }: {
  d: StorageDrive;
  view: StorageView;
  busy: string | null;
  onTest: (d: StorageDrive, kind: SpeedKind) => void;
  onPlan: (p: MovePlan) => void;
}) {
  const rank = view.advice.ranking.find((r) => r.drive_id === d.id);
  const read = view.speeds.find((s) => s.drive_id === d.id && s.kind === "read");
  const write = view.speeds.find((s) => s.drive_id === d.id && s.kind === "write");
  const link = linkLabel(d);
  const att = attachmentBadge(d);
  const mounts = d.volumes.map((v) => v.mount.replace(/\\$/, "")).join(" ");
  const free = d.volumes.reduce((a, v) => a + v.free_bytes, 0);
  const total = d.volumes.reduce((a, v) => a + v.total_bytes, 0);
  const label = d.volumes.find((v) => v.label)?.label;
  const isBest = view.advice.best === d.id;
  const holdsLibrary = view.library_mount != null && d.volumes.some((v) => v.mount.toLowerCase() === view.library_mount!.toLowerCase());
  const plan = view.advice.move_plans.find((p) => p.to_drive_id === d.id);
  const scale = Math.max(16000, ...view.advice.ranking.map((r) => r.read_mbps));
  const ceiling = d.link?.current_gen && d.link.current_width ? [250, 500, 985, 1969, 3938, 7563][d.link.current_gen - 1] * d.link.current_width : null;
  const firstModel = view.advice.models[0];
  return (
    <Card aria-label={`Drive ${mounts || d.model}`}>
      <div className="card-head">
        <span className="stat-icon" style={{ width: 36, height: 36, borderRadius: 10 }}><Icon name="disk" size={19} /></span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h3 className="truncate"><span className="mono">{mounts || d.id}</span> {d.model}</h3>
          <div className="small muted truncate">
            {[BUS[d.bus], MEDIA[d.media]].filter(Boolean).join(" ")} · {bytes(d.size_bytes)}{label ? ` · ${label}` : ""}
          </div>
        </div>
        {isBest && <Badge tone="ok" dot>Best for models</Badge>}
      </div>

      <div className="row" style={{ marginBottom: 12 }}>
        {link && (
          <Badge tone={link.below ? "warn" : "neutral"} title={link.below ? `Supports ${link.max}` : `Runs at its maximum, ${link.max}`}>
            {link.text}{link.below ? ` of ${link.max.replace("PCIe ", "")}` : ""}
          </Badge>
        )}
        <Badge tone={att.tone} title={d.attachment_basis}>{att.text}</Badge>
        {holdsLibrary && <Badge>Library here</Badge>}
        {d.smr_suspected && <Badge tone="bad" title="Model on public lists of shingled (SMR) drives">SMR suspected</Badge>}
      </div>

      <div className="stack" style={{ gap: 10 }}>
        <SpeedRow label="Read" result={read} expected={rank && !rank.measured ? rank.read_mbps : undefined} scale={scale} />
        <SpeedRow label="Write" result={write} scale={scale} />
        <div className="row small muted" style={{ justifyContent: "space-between" }}>
          <span className="num">{bytes(free)} free of {bytes(total)}</span>
          {ceiling != null && <span className="num">Link ceiling {gbps(ceiling)}</span>}
        </div>
        <ProgressBar label={`${mounts} space used`} value={total - free} max={total || 1} tone={total > 0 && free / total < 0.1 ? "warn" : undefined} />
        {rank && firstModel && (
          <div className="small">
            Loads <span className="mono">{firstModel.name}</span> ({bytes(firstModel.bytes)}) in about <strong className="num">{loadTime(firstModel.loads.find((l) => l.drive_id === d.id)?.seconds ?? rank.load_s)}</strong>
            {rank.measured ? "" : " (estimate)"}
          </div>
        )}
        <div className="small muted">{d.attachment_basis}</div>
        {d.shares_uplink_with.length > 0 && (
          <details className="small">
            <summary>Shares the chipset uplink with {d.shares_uplink_with.length} devices</summary>
            <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
              {d.shares_uplink_with.map((s) => <li key={s}>{s}</li>)}
            </ul>
          </details>
        )}
      </div>

      <div className="row" style={{ marginTop: 14 }}>
        <Button size="sm" icon="gauge" loading={busy === `${d.id}:read`} disabled={busy != null} onClick={() => onTest(d, "read")} title="Reads the largest model file on this drive, read-only, with the OS cache bypassed">
          Test read
        </Button>
        <Button size="sm" variant="ghost" icon="zap" loading={busy === `${d.id}:write`} disabled={busy != null} onClick={() => onTest(d, "write")} title="Writes a 1 GB temporary file in the Anvil folder on this drive, reads it back and deletes it">
          Test write
        </Button>
        {plan && (
          <Button size="sm" variant="ghost" icon="folder" onClick={() => onPlan(plan)}>
            Move library here
          </Button>
        )}
      </div>
    </Card>
  );
}

function AdviceList({ items }: { items: StorageAdviceItem[] }) {
  return (
    <div className="stack" style={{ gap: 8 }}>
      {items.map((a, i) => (
        <Tip key={i} id={`storage:${tipSlug(a.title)}`} title={a.title} tone={a.level === "warn" ? "warn" : "info"}>
          <strong>{a.title}</strong>
          <div className="small" style={{ marginTop: 2 }}>{a.detail}</div>
        </Tip>
      ))}
    </div>
  );
}

export default function StorageSection() {
  const [view, setView] = useState<StorageView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmHdd, setConfirmHdd] = useState<StorageDrive | null>(null);
  const [plan, setPlan] = useState<MovePlan | null>(null);

  const load = async (fresh: boolean) => {
    setLoading(true);
    setError(null);
    try {
      setView(await storageApi.overview(fresh));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(false);
  }, []);

  const runTest = async (d: StorageDrive, kind: SpeedKind, confirmed = false) => {
    if (kind === "write" && d.media === "hdd" && !confirmed) {
      setConfirmHdd(d);
      return;
    }
    setConfirmHdd(null);
    setBusy(`${d.id}:${kind}`);
    setError(null);
    try {
      setView(await storageApi.speedTest(d.id, kind, confirmed));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const models = view?.advice.models ?? [];
  const ranked = view ? view.advice.ranking.map((r) => view.drives.find((d) => d.id === r.drive_id)).filter((d): d is StorageDrive => !!d) : [];

  return (
    <Section
      title="Storage"
      hint="Where models load from"
      actions={<Button size="sm" variant="ghost" icon="refresh" loading={loading} onClick={() => load(true)}>Re-detect</Button>}
    >
      {loading && !view && <Skeleton height={220} style={{ borderRadius: 13 }} />}
      {error && <Notice tone="error">{error}</Notice>}
      {view && (
        <div className="stack-lg">
          <AdviceList items={view.advice.advice} />
          <div className="grid-cards" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(380px, 1fr))" }}>
            {ranked.map((d) => (
              <DriveCard key={d.id} d={d} view={view} busy={busy} onTest={runTest} onPlan={setPlan} />
            ))}
          </div>
          {models.length > 0 && (
            <Card flush>
              <TableWrap>
                <table>
                  <caption className="small muted" style={{ textAlign: "left", padding: "10px 14px" }}>
                    Expected load time per model and drive: disk read plus the engine's own loading work.
                    <ForNewcomers basic>{" "}Generation speed is the same from any drive once the model fits in VRAM and RAM.</ForNewcomers>
                  </caption>
                  <thead>
                    <tr>
                      <th>Model</th>
                      <th className="num">Size</th>
                      {ranked.map((d) => <th key={d.id} className="num">{d.volumes[0]?.mount.replace(/\\$/, "") ?? d.id}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {models.map((m) => (
                      <tr key={m.name}>
                        <td className="mono truncate" style={{ maxWidth: 360 }}>{m.name}{!m.fits_memory && <Badge tone="warn">pages from disk</Badge>}</td>
                        <td className="num">{bytes(m.bytes)}</td>
                        {ranked.map((d) => {
                          const l = m.loads.find((x) => x.drive_id === d.id);
                          return <td key={d.id} className="num">{l ? loadTime(l.seconds) : "n/a"}</td>;
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            </Card>
          )}
        </div>
      )}

      {confirmHdd && (
        <Modal
          title={`Write test on ${confirmHdd.volumes[0]?.mount ?? confirmHdd.model}?`}
          onClose={() => setConfirmHdd(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmHdd(null)}>Cancel</Button>
              <Button variant="primary" onClick={() => runTest(confirmHdd, "write", true)}>Write and delete 1 GB</Button>
            </>
          }
        >
          <p className="small">
            This is a hard drive{confirmHdd.smr_suspected ? " and likely a shingled (SMR) one, which slows down on long writes" : ""}. The test writes a 1 GB temporary
            file in an Anvil folder on it, reads it back and deletes it. Your files are not touched. It takes up to 15 seconds.
          </p>
        </Modal>
      )}
      {plan && view && <MovePlanModal plan={plan} libraryDir={view.library_dir} onClose={() => setPlan(null)} />}
    </Section>
  );
}
