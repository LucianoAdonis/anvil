import type { CommunityRow } from "../../lib/community";
import { TableWrap } from "../ui";
import { t } from "../../lib/i18n";

const number = (n: number, digits = 2) => (Number.isFinite(n) ? n.toFixed(digits) : "n/a");

export default function SharedEvidence({ row }: { row: CommunityRow }) {
  const { quality, agents, scenarios } = row;
  if (!quality && !agents && !scenarios?.length) return null;
  return (
    <div className="stack small">
      {quality && (
        <div>
          <p>
            {quality.version}
            {" · "}
            {t("{questions} questions", { questions: quality.questions })}
            {" · "}
            {t("{mean_latency_s} s per answer", { mean_latency_s: number(quality.mean_latency_s) })}
            {" · "}
            {t("{errors} errors", { errors: quality.errors })}
          </p>
          <TableWrap>
            <table aria-label={t("Quality by category")}>
              <thead>
                <tr>
                  <th>{t("Category")}</th>
                  <th>{t("Correct")}</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(quality.by_category ?? {}).map(([name, score]) => (
                  <tr key={name}>
                    <td>{name}</td>
                    <td>
                      {score.passed} / {score.total}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
      {agents && (
        <div>
          <p>
            {t("{turns} turns per agent", { turns: agents.turns })}
            {" · "}
            {t("{system_tokens} system tokens", { system_tokens: agents.system_tokens })}
            {" · "}
            {t("Times in seconds")}
          </p>
          <TableWrap>
            <table aria-label={t("Agent performance by count")}>
              <thead>
                <tr>
                  <th>{t("Agents")}</th>
                  <th>{t("Total tok/s")}</th>
                  <th>{t("Turn p50")}</th>
                  <th>{t("Turn p95")}</th>
                  <th>{t("Finish")}</th>
                  <th>{t("Fairness")}</th>
                  <th>{t("Cache reuse")}</th>
                  <th>{t("Errors")}</th>
                  <th>{t("Timeouts")}</th>
                </tr>
              </thead>
              <tbody>
                {agents.levels.map((l, i) => (
                  <tr key={i}>
                    <td>{l.agents}</td>
                    <td>{number(l.aggregate_tps, 1)}</td>
                    <td>{number(l.latency_p50_s)}</td>
                    <td>{number(l.latency_p95_s)}</td>
                    <td>{number(l.wall_s)}</td>
                    <td>{number(l.fairness)}</td>
                    <td>{l.cache_reuse_pct == null ? t("Unknown") : `${number(l.cache_reuse_pct, 1)}%`}</td>
                    <td>{l.errors}</td>
                    <td>{l.timeouts}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
      {!!scenarios?.length && (
        <TableWrap>
          <table aria-label={t("Requests by scenario")}>
            <thead>
              <tr>
                <th>{t("Scenario")}</th>
                <th>{t("Parallel")}</th>
                <th>{t("Samples")}</th>
                <th>{t("Prompt tokens")}</th>
                <th>{t("Output cap")}</th>
                <th>{t("First token (s)")}</th>
                <th>{t("Decode tok/s")}</th>
                <th>{t("Issues")}</th>
              </tr>
            </thead>
            <tbody>
              {scenarios.map((s, i) => (
                <tr key={i}>
                  <td>{s.id}</td>
                  <td>{s.concurrency}</td>
                  <td>{s.n}</td>
                  <td>{s.prompt_tokens}</td>
                  <td>{s.max_tokens}</td>
                  <td>{s.n ? number(s.ttft_s) : "n/a"}</td>
                  <td>{s.n ? number(s.decode_tps, 1) : "n/a"}</td>
                  <td>
                    {s.errors === 1 ? t("{errors} error", { errors: s.errors }) : t("{errors} errors", { errors: s.errors })}
                    {" ·"}{" "}
                    {s.ended_early == null ? t("Early endings unknown") : t("{ended_early} early", { ended_early: s.ended_early })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </div>
  );
}
