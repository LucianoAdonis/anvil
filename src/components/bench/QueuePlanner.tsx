import { useState } from "react";
import { checkQueue, planRounds, ROUND_LIMIT, setQueuePolicy, type QueueState } from "../../lib/benchQueue";
import { errorText } from "../../lib/format";
import { Button } from "../ui";
import "./queuePlanner.css";
import { t } from "../../lib/i18n";

interface Review {
  plan: QueueState;
  rows?: Awaited<ReturnType<typeof checkQueue>>;
  error?: string;
}

export default function QueuePlanner({ plan, pending }: { plan: QueueState; pending: number }) {
  const [rounds, setRounds] = useState(2);
  const [alternate, setAlternate] = useState(true);
  const [review, setReview] = useState<Review>();
  const [busy, setBusy] = useState(false);
  // Editing or running the queue produces a new snapshot. Never show a stale check.
  const current = review?.plan === plan ? review : undefined;
  const rows = current?.rows;
  const extra = pending * (rounds - 1);
  const canExpand = rounds * pending <= ROUND_LIMIT;

  async function check() {
    setBusy(true);
    setReview(undefined);
    try {
      setReview({ plan, rows: await checkQueue() });
    } catch (e) {
      setReview({ plan, error: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="queue-plan">
      <summary>{t("Plan runs")}</summary>
      <div className="queue-plan-row">
        <label>
          {t("Rounds")}
          <select value={rounds} onChange={(e) => setRounds(Number(e.target.value))}>
            {[2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        {pending > 1 && (
          <label>
            <input type="checkbox" checked={alternate} onChange={(e) => setAlternate(e.target.checked)} />
            {t("Reverse every other round")}
          </label>
        )}
        <Button size="sm" disabled={!canExpand} onClick={() => planRounds(rounds, alternate)}>
          {extra === 1 ? t("Add {extra} run", { extra }) : t("Add {extra} runs", { extra })}
        </Button>
      </div>
      <p className="small subtle">
        {canExpand ? pending > 1 && alternate ? t("Round one includes all {pending} queued runs. This makes {pending2} runs in total. For two targets the order starts A, B, B, A.", { pending, pending2: pending * rounds }) : t("Round one includes all {pending} queued runs. This makes {pending2} runs in total.", { pending, pending2: pending * rounds }) : pending > 1 && alternate ? t("Plan up to {ROUND_LIMIT} runs at a time. For two targets the order starts A, B, B, A.", { ROUND_LIMIT }) : t("Plan up to {ROUND_LIMIT} runs at a time.", { ROUND_LIMIT })}
      </p>
      <div className="queue-plan-row">
        <label>
          <input type="checkbox" checked={plan.loadedOnly} onChange={(e) => setQueuePolicy({ loadedOnly: e.target.checked })} />{" "}
          {t("Require models to be loaded")}
        </label>
        <label>
          <input type="checkbox" checked={plan.stopOnIssue} onChange={(e) => setQueuePolicy({ stopOnIssue: e.target.checked })} />{" "}
          {t("Pause on a failure or skip")}
        </label>
        <Button size="sm" disabled={busy} onClick={() => void check()}>
          {busy ? t("Checking…") : t("Check targets")}
        </Button>
      </div>
      <p className="small subtle">
        {t("Check engine, model and profile availability without running a benchmark. Anvil checks again before each run.")}
      </p>
      {current?.error && <p role="alert">{t("Could not check targets. {error}", { error: current.error })}</p>}
      {rows && (
        <div role="status" className="small">
          <strong>
            {t("{n} of {n2} targets available", { n: rows.filter((r) => r.ready).length, n2: rows.length })}
          </strong>
          {rows.some((row) => !row.ready) && (
            <ul>
              {rows
                .filter((row) => !row.ready)
                .map((row) => (
                  <li key={row.id}>
                    {t("Run {findIndex}. {note}", { findIndex: plan.items.findIndex((i) => i.id === row.id) + 1, note: row.note })}
                  </li>
                ))}
            </ul>
          )}
        </div>
      )}
    </details>
  );
}
