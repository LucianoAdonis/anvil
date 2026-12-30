import type { CheckStudyReport, Counts, Exclusion } from "../../lib/checkStudy";
import { Badge, Notice, TableWrap } from "../ui";
import { msg, t } from "../../lib/i18n";

const exclusions: Record<Exclusion, string> = {
  duplicate: msg("Missing or duplicate ID, or repeated time"),
  target: msg("Different engine, model or local endpoint"),
  version: msg("Different version or unsupported source"),
  settings: msg("Different recorded setup or conflicting settings"),
  passes: msg("Different number of code passes"),
  thinking: msg("Different or inconsistent thinking evidence"),
  items: msg("Unknown tasks, duplicate attempts or inconsistent totals"),
  diagnostic: msg("Diagnostic trials hidden"),
  older: msg("Beyond the trial limit"),
};

function OutcomeHead() {
  return <>
    <th scope="col">{t("Passed")}</th><th scope="col">{t("Wrong")}</th><th scope="col">{t("Blank")}</th>
    <th scope="col">{t("Requests failed")}</th><th scope="col">{t("Missing")}</th><th scope="col">{t("Ungraded")}</th>
  </>;
}
function OutcomeCells({ c }: { c: Counts }) {
  return <><td>{c.passed}</td><td>{c.wrong}</td><td>{c.empty}</td>
    <td>{c.failed}</td><td>{c.missing}</td><td>{c.ungraded}</td></>;
}

function TrialHistory({ report: r }: { report: CheckStudyReport }) {
  const skipped = Object.keys(r.skipped) as Exclusion[];
  return <details>
    <summary>{t("Which trials qualified?")}</summary>
    <div className="stack">
      <p>
        {t("Trials use the same local model ID, engine and port, app and check versions, recorded hardware, profile, snapshot, requested and observed thinking, and pass count. The study checks individual records against the task bank. Later trials, undated results and other check types are outside the window.")}
      </p>
      {!!r.trials.length && <TableWrap maxHeight={300}>
        <table aria-label={t("Included trials")}>
          <thead><tr><th scope="col">{t("Trial")}</th><th scope="col">{t("Local time")}</th>
            <th scope="col">{t("Run status")}</th><OutcomeHead /></tr></thead>
          <tbody>{r.trials.map((entry,i) => <tr key={entry.time}>
            <th scope="row">{`T${i+1}`}{entry.anchor ? ` · ${t("selected")}` : ""}</th>
            <td><time dateTime={entry.time}>{new Date(entry.time).toLocaleString()}</time></td>
            <td>{t(entry.validity)} {!entry.clean && <Badge tone="warn">{t("Diagnostic")}</Badge>}</td>
            <OutcomeCells c={entry.counts} />
          </tr>)}</tbody>
        </table>
      </TableWrap>}
      {skipped.length > 0 ? <div>
        <h4>{t("Skipped results")}</h4>
        <ul>{skipped.map(key => <li key={key}>{t(exclusions[key])} · {r.skipped[key]}</li>)}</ul>
        <p className="small muted">{t("One reason per skipped result. Older records past the limit may have further issues.")}</p>
      </div> : <p>{t("No results skipped within this window.")}</p>}
    </div>
  </details>;
}

function ByGroup({ report: r }: { report: CheckStudyReport }) {
  const title = r.kind === "tool" ? t("Tool mode") : r.kind === "code" ? t("Task type") : t("Question category");
  return <section className="stack" aria-label={t("Group results")}>
    <h4>{t("{title} breakdown", { title })}</h4>
    <p className="small muted">
      {t("Attempt counts include all shown trials and passes. The last two columns count items with enough graded trials. Recurring and variable can overlap. A dash means no item qualified.")}
    </p>
    <TableWrap maxHeight={280}>
      <table aria-label={t("Results by group")}>
        <thead><tr><th scope="col">{title}</th><th scope="col">{t("Items")}</th><OutcomeHead />
          <th scope="col">{t("Recurring")}</th><th scope="col">{t("Variable")}</th></tr></thead>
        <tbody>{r.groups.map(g => {
          const eligible = r.rows.filter(row => row.group === g.group && row.pattern !== "insufficient").length;
          return <tr key={g.group}>
            <th scope="row">{g.group}</th><td>{g.tasks}</td><OutcomeCells c={g.counts} />
            <td>{eligible ? t("{recurring} of {eligible}", { recurring: g.recurring, eligible }) : "-"}</td>
            <td>{eligible ? t("{unstable} of {eligible}", { unstable: g.unstable, eligible }) : "-"}</td>
          </tr>;
        })}</tbody>
      </table>
    </TableWrap>
  </section>;
}

function CodePasses({ report: r }: { report: CheckStudyReport }) {
  return <details>
    <summary>{t("Compare code attempts by pass number")}</summary>
    <div className="stack">
      <p>
        {t("Each pass repeats the same tasks. Compare outcomes at each pass position across all shown trials. This breakdown does not establish learning or improvement over time.")}
      </p>
      <TableWrap>
        <table aria-label={t("Code attempts by pass")}>
          <thead><tr><th scope="col">{t("Pass")}</th><OutcomeHead /></tr></thead>
          <tbody>{r.by_pass.map((c,i) => <tr key={i}>
            <th scope="row">{i+1}</th><OutcomeCells c={c} />
          </tr>)}</tbody>
        </table>
      </TableWrap>
    </div>
  </details>;
}

function ToolPairs({ pairs: p }: { pairs: NonNullable<CheckStudyReport["tool_pairs"]> }) {
  return <section aria-label={t("Paired tool outcomes")}>
    <h4>{t("Same task with both tool menus")}</h4>
    <p>
      {t("Each pair follows a single task in one eligible trial, with all tools and with the smaller loadout. The counts describe these tasks only. Different results do not establish which menu caused them.")}
    </p>
    <dl className="bench-readings">
      <div><dt>{t("Passed both")}</dt><dd>{p.both}</dd></div>
      <div><dt>{t("All tools only")}</dt><dd>{p.all_only}</dd></div>
      <div><dt>{t("Loadout only")}</dt><dd>{p.loadout_only}</dd></div>
      <div><dt>{t("Neither")}</dt><dd>{p.neither}</dd></div>
      <div><dt>{t("Excluded")}</dt><dd>{p.excluded}</dd></div>
    </dl>
  </section>;
}

export function StudyOverview({ report: r }: { report: CheckStudyReport }) {
  const eligible = r.trials.filter(entry => entry.clean).length;
  const eligibleItems = r.rows.filter(row => row.pattern !== "insufficient").length;
  const c = r.counts;
  return <>
    {r.preview && <Notice>{t("Browser example with synthetic trials. Open the desktop app to study saved checks.")}</Notice>}
    <section aria-label={t("Trial coverage")}>
      <h4>{t("{eligible} of {n} trials eligible for patterns", { eligible, n: r.trials.length })}</h4>
      <p>
        {t("Thinking requested {requested}", { requested: t(r.requested) })}
        {" · "}
        {t("observed {observed}", { observed: t(r.observed) })}
        {" · "}
        {r.slots == null ? t("slots unknown") : r.reported_slots ? t("slots {slots} (reported)", { slots: r.slots }) : t("slots {slots} (assumed)", { slots: r.slots })}
        {r.kind === "code" ? ` · ${r.passes === 1 ? t("{passes} pass per task", { passes: r.passes }) : t("{passes} passes per task", { passes: r.passes })}` : ""}
      </p>
      <p className="small muted">
        {!r.build_known ? t("Engine build unknown. Matching records cannot confirm identical weights or actual settings. Repeated tasks are not independent samples. These counts describe specific built-in checks and do not measure general model quality.") : t("Matching records cannot confirm identical weights or actual settings. Repeated tasks are not independent samples. These counts describe specific built-in checks and do not measure general model quality.")}
      </p>
      {eligible < 3 && <Notice>{t("Patterns need at least three complete, valid trials with the same recorded setup.")}</Notice>}
      {eligible >= 3 && <p>{t("{eligibleItems} of {n} items have enough graded trials for a pattern.", { eligibleItems, n: r.rows.length })}</p>}
      {eligible < r.trials.length && <p>{t("Diagnostic trials stay in attempt counts. They do not contribute to patterns or tool pairs.")}</p>}
      {!r.trials.some(entry => entry.anchor) && <p>{t("The selected result sets the end date. Its diagnostic trial is hidden.")}</p>}
    </section>
    <TrialHistory report={r} />
    {!!r.trials.length && <>
      {(c.failed > 0 || c.missing > 0 || c.empty > 0 || c.ungraded > 0) && <Notice>
        {[
          c.failed === 0 ? null : c.failed === 1 ? t("{failed} request failed. Check the local server.", { failed: c.failed }) : t("{failed} requests failed. Check the local server.", { failed: c.failed }),
          c.missing === 0 ? null : c.missing === 1 ? t("{missing} attempt has no record. Check for interrupted runs.", { missing: c.missing }) : t("{missing} attempts have no record. Check for interrupted runs.", { missing: c.missing }),
          c.empty === 0 ? null : c.empty === 1 ? t("{empty} quality reply was blank. Review the output cap and template.", { empty: c.empty }) : t("{empty} quality replies were blank. Review the output cap and template.", { empty: c.empty }),
          c.ungraded === 0 ? null : c.ungraded === 1 ? t("{ungraded} attempt had no hidden test count. Check the grader.", { ungraded: c.ungraded }) : t("{ungraded} attempts had no hidden test count. Check the grader.", { ungraded: c.ungraded }),
          t("These outcomes are separate from wrong attempts here. The original score stays unchanged."),
        ].filter(Boolean).join(" ")}
      </Notice>}
      <ByGroup report={r} />
      {r.by_pass.length > 1 && <CodePasses report={r} />}
      {r.tool_pairs && <ToolPairs pairs={r.tool_pairs} />}
    </>}
  </>;
}
