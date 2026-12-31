// The benchmark queue on the Benchmarks page: runs added from the form, run one after another
// (on any mix of engines), now or from a set time. The queue itself lives in lib/benchQueue.
import { errorText } from "../../lib/format";
import { fromData } from "../../lib/fromData";
import { useEffect, useState } from "react";
import type { RunTypeInfo } from "../../lib/api";
import {
  clearFinished,
  copyRun,
  pauseAfterRun,
  describeItem,
  isQueueActive,
  moveInQueue,
  nextTimeOfDay,
  removeFromQueue,
  resetQueue,
  setCooldown,
  startQueue,
  stopQueue,
  useBenchQueue,
  type QueueItemState,
} from "../../lib/benchQueue";
import { Badge, Button, Card, CardHeader, type Tone } from "../ui";
import QueuePlanner from "./QueuePlanner";
import { HelpTip } from "../help/HelpTip";
import { msg, t } from "../../lib/i18n";

const STATE_TONE: Record<QueueItemState, Tone> = { pending: "neutral", running: "accent", done: "ok", failed: "bad", skipped: "warn", cancelled: "neutral" };
const STATE_LABEL: Record<QueueItemState, string> = { pending: msg("Queued"), running: msg("Running"), done: msg("Done"), failed: msg("Failed"), skipped: msg("Skipped"), cancelled: msg("Stopped") };

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return s < 60 ? `${s} s` : t("{s} min {padStart} s", { s: Math.floor(s / 60), padStart: String(s % 60).padStart(2, "0") });
}

export default function QueueCard({ runTypes, manualRunning, onOpenResult }: { runTypes: RunTypeInfo[]; manualRunning: boolean; onOpenResult: (id: string) => void }) {
  const q = useBenchQueue();
  const [startTime, setStartTime] = useState("");
  const [now, setNow] = useState(Date.now());
  const active = isQueueActive(q);

  useEffect(() => {
    if (q.phase !== "waiting" && q.phase !== "cooldown") return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [q.phase]);

  if (q.items.length === 0) return null;

  const pending = q.items.filter((i) => i.state === "pending").length;
  const finished = q.items.filter((i) => i.state !== "pending" && i.state !== "running").length;
  const engines = new Set(q.items.map((i) => i.engine)).size;
  const startAt = startTime ? nextTimeOfDay(startTime) : null;
  const typeName = (id: string) => { const type = runTypes.find((entry) => entry.id === id); return type ? fromData(type.name) : undefined; };

  let status: React.ReactNode = null;
  if (q.phase === "waiting" && q.startAt) status = <Badge tone="accent" dot>{t("Starts at {startAt}", { startAt: clock(q.startAt) })}</Badge>;
  else if (q.phase === "cooldown" && q.cooldownUntil) status = <Badge tone="accent" dot>{t("Cooling down, next in {cooldownUntil}", { cooldownUntil: countdown(q.cooldownUntil - now) })}</Badge>;
  else if (q.phase === "running") status = <Badge tone="accent" dot>{t("Running")}</Badge>;

  return (
    <Card className="bench-queue" aria-label={t("Queue")}>
      <CardHeader
        title={<>{t("Queue")}{" "}<HelpTip title={t("Queue")}>{t("Runs go one at a time, in this order, on whichever engine each one names. Before each run Anvil checks that its engine still answers and still lists the model. Unavailable targets are skipped. To pause after a skip or failure, enable that option in Plan runs. Keep Anvil open while it runs.")}</HelpTip></>}
        actions={
          <>
            {status}
            <span className="small subtle">{q.items.length === 1 ? engines > 1 ? t("{n} run on {engines} engines", { n: q.items.length, engines }) : t("{n} run", { n: q.items.length }) : engines > 1 ? t("{n} runs on {engines} engines", { n: q.items.length, engines }) : t("{n} runs", { n: q.items.length })}</span>
          </>
        }
      />
      {q.error && <p role="alert">{errorText(q.error)}</p>}
      {!active && pending > 0 && <QueuePlanner plan={q} pending={pending} />}
      {(q.loadedOnly || q.stopOnIssue) && <p className="small subtle">{[q.loadedOnly && t("Loaded models only"), q.stopOnIssue && t("Pause on failure or skip")].filter(Boolean).join(" · ")}</p>}
      <ol className="queue-list">
        {q.items.map((item, idx) => (
          <li key={item.id} className={item.state === "running" ? "running" : undefined}>
            <span className="queue-n num">{idx + 1}</span>
            <div style={{ minWidth: 0 }}>
              <div className="small truncate" style={{ fontWeight: 600 }} title={describeItem(item, typeName(item.runType))}>{describeItem(item, typeName(item.runType))}</div>
              <div className="small subtle truncate" title={item.note ?? undefined}>
                {item.label ? item.note ? `${item.baseUrl}, ${item.label}. ${item.note}` : `${item.baseUrl}, ${item.label}` : item.note ? `${item.baseUrl}. ${item.note}` : item.baseUrl}
              </div>
            </div>
            <div className="row queue-actions">
              <Badge tone={STATE_TONE[item.state]}>{t(STATE_LABEL[item.state])}</Badge>
              {item.resultIds.map((result, index) => (
                <Button key={index} size="sm" variant="ghost" onClick={() => onOpenResult(result)}>
                  {item.resultIds.length > 1 ? t("Open {index}", { index: index + 1 }) : t("Open")}
                </Button>
              ))}
              {!active && <Button size="sm" variant="ghost" aria-label={t("Copy run {idx}", { idx: idx + 1 })} onClick={() => copyRun(item.id)}>{t("Copy")}</Button>}
              {item.state === "pending" && (
                <>
                  <Button size="sm" variant="ghost" aria-label={t("Move run {idx} up", { idx: idx + 1 })} title={t("Move up")} disabled={idx === 0} onClick={() => moveInQueue(item.id, -1)}>↑</Button>
                  <Button size="sm" variant="ghost" aria-label={t("Move run {idx} down", { idx: idx + 1 })} title={t("Move down")} disabled={idx === q.items.length - 1} onClick={() => moveInQueue(item.id, 1)}>↓</Button>
                </>
              )}
              {item.state !== "running" && (
                <Button size="sm" variant="ghost" icon="x" aria-label={t("Remove run {idx}", { idx: idx + 1 })} title={t("Remove from the queue")} onClick={() => removeFromQueue(item.id)} />
              )}
            </div>
          </li>
        ))}
      </ol>
      <div className="queue-controls">
        <label>
          <span>{t("Pause between runs (s)")}{" "}<HelpTip title={t("Pause between runs")}>{t("Time for GPU clocks and temperature to settle, so the next run starts from the same state as the first.")}</HelpTip></span>
          <input type="number" min={0} max={600} value={q.cooldownSec} onChange={(e) => setCooldown(Number(e.target.value))} disabled={active} />
        </label>
        <label>
          {t("Start at (optional)")}
          <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} disabled={active} aria-describedby="queue-start-hint" />
        </label>
        <div className="row" style={{ marginLeft: "auto" }}>
          {finished > 0 && !active && (
            <>
              {q.items.some(i => i.state === "failed" || i.state === "skipped" || i.state === "cancelled") && (
                <Button size="sm" variant="ghost" onClick={resetQueue}>{t("Requeue unfinished")}</Button>
              )}
              <Button size="sm" variant="ghost" onClick={clearFinished}>{t("Clear finished")}</Button>
            </>
          )}
          {q.phase === "running" && pending > 0 && q.items.some(i => i.state === "running") && (
            <Button onClick={() => pauseAfterRun(!q.pauseRequested)}>{q.pauseRequested ? t("Undo pause") : t("Pause after this run")}</Button>
          )}
          {active ? (
            <Button variant="danger" icon="stop" onClick={() => void stopQueue()}>{t("Stop queue")}</Button>
          ) : (
            <Button variant="primary" icon={startAt ? "clock" : "play"} disabled={pending === 0 || manualRunning} onClick={() => { setStartTime(""); void startQueue(startAt); }}>
              {startAt ? t("Run {pending} at {startAt}", { pending, startAt: clock(startAt) }) : t("Run {pending} queued", { pending })}
            </Button>
          )}
        </div>
      </div>
      <p id="queue-start-hint" className="small subtle" style={{ marginTop: 8 }}>
        {manualRunning && !active ? t("The queue can start once the current run finishes. Different thinking states are kept as separate results and never ranked against each other.") : t("Different thinking states are kept as separate results and never ranked against each other.")}
      </p>
    </Card>
  );
}
