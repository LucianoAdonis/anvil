import type { SimWorkload, WorkloadPlan, WorkloadProjection } from "../../lib/api";
import { Badge, Button, Stat } from "../ui";
import { deadlines, duration } from "./workloadFormat";
import { rich, t } from "../../lib/i18n";

type Props = {
  req: SimWorkload;
  projection: WorkloadProjection;
  plan: WorkloadPlan;
  setAnswer: (n: number) => void;
};

function needed(speed: number | null) {
  if (speed === null) return t("the other stage already takes the whole target");
  return `${(Math.ceil(speed * 100) / 100).toLocaleString()} tok/s`;
}

export function PlanSummary({ req, projection: p, plan, setAnswer }: Props) {
  const [slow, fast] = p.reply_budget;
  return <>
    <div className="workload-first" role="status">
      <div>
        <h3>{t("First complete reply")}</h3>
        <strong className="num">{duration(p.first_s)}</strong>
      </div>
      <Badge tone={p.deadline === "within" ? "ok" : "warn"}>{t(deadlines[p.deadline])}</Badge>
      <div className="small muted">
        <div>{t("Read input")}{" · "}{duration(p.read_s)}</div>
        <div>{t("Think")}{" · "}{duration(p.thinking_s)}</div>
        <div>{t("Write reply")}{" · "}{duration(p.write_s)}</div>
      </div>
    </div>
    <div className="row">
      <span>{t("Visible tokens within {deadline_s} s", { deadline_s: req.deadline_s })}{" · "}<strong>{slow !== fast ? t("{slow} to {fast}", { slow: slow.toLocaleString(), fast: fast.toLocaleString() }) : slow.toLocaleString()}</strong></span>
      {slow > 0 && slow !== req.answer && <Button size="sm" onClick={() => setAnswer(slow)}>{t("Use {slow} tokens at slower rates", { slow: slow.toLocaleString() })}</Button>}
    </div>
    <p className="small muted">
      {fast === 0 ? req.conversation && req.turns > 1 ? t("First request only. This budget includes time for reading and hidden thinking, with an 8K cap. Even the faster rates leave no room for one visible token. Longer replies also increase later prompts.") : t("First request only. This budget includes time for reading and hidden thinking, with an 8K cap. Even the faster rates leave no room for one visible token.") : req.conversation && req.turns > 1 ? t("First request only. This budget includes time for reading and hidden thinking, with an 8K cap. Longer replies also increase later prompts.") : t("First request only. This budget includes time for reading and hidden thinking, with an 8K cap.")}
    </p>
    <details>
      <summary>{t("Speed needed to meet this target")}</summary>
      <p className="small muted">{t("Change one stage at a time. Each estimate holds the other at its slower rate. Values round up to 0.01 tok/s.")}</p>
      <p>{t("Reading alone")}{" · "}{needed(p.required_prefill)}</p>
      <p>{t("Writing alone")}{" · "}{needed(p.required_decode)}</p>
    </details>
    {req.turns > 1 && <div className="workload-session stack">
      <h3>{req.conversation ? t("{turns} conversation turns", { turns: req.turns }) : t("{turns} independent requests", { turns: req.turns })}</h3>
      <div className="workload-totals">
        <Stat label={t("Full rereads")} value={duration(p.total_s)} hint={t("{read_tokens} input tokens", { read_tokens: plan.read_tokens.toLocaleString() })} />
        <Stat label={t("Ideal prefix reuse")} value={duration(p.reused_s)} hint={t("{reusable_tokens} input tokens reused", { reusable_tokens: plan.reusable_tokens.toLocaleString() })} />
        <Stat label={t("Potential saving")} value={duration(p.saved_s)} hint={t("{generated_tokens} generated in either case", { generated_tokens: plan.generated_tokens.toLocaleString() })} />
      </div>
      <p className="small muted">
        {!plan.reusable_tokens ? t("Ideal reuse keeps the entire unchanged prefix cached, including prior turns in a conversation. Actual engine support and cache hits vary. No shared tokens here. Add a prefix to model repeated instructions.") : t("Ideal reuse keeps the entire unchanged prefix cached, including prior turns in a conversation. Actual engine support and cache hits vary.")}
      </p>
      {req.conversation && <p>
        {t("Last reply with a full reread")}
        {" · "}
        {rich("{last_s} after the prompt grows from {prefix} to {last_prompt} tokens.", { last_s: <strong>{duration(p.last_s)}</strong>, prefix: (req.prefix + req.prompt).toLocaleString(), last_prompt: plan.last_prompt.toLocaleString() })}
      </p>}
    </div>}
    <div className="small muted">
      {t("Peak context")}
      {" · "}
      {t("{required_context} of 8,192 tokens including output. Allow extra room for chat formatting.", { required_context: plan.required_context.toLocaleString() })}
    </div>
  </>;
}
