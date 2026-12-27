import type { SimWorkload, WorkloadPlan, WorkloadProjection } from "../../lib/api";
import { Badge, Button, Stat } from "../ui";
import { deadlines, duration } from "./workloadFormat";

type Props = {
  req: SimWorkload;
  projection: WorkloadProjection;
  plan: WorkloadPlan;
  setAnswer: (n: number) => void;
};

function needed(speed: number | null) {
  if (speed === null) return "the other stage already takes the whole target";
  return `${(Math.ceil(speed * 100) / 100).toLocaleString()} tok/s`;
}

export function PlanSummary({ req, projection: p, plan, setAnswer }: Props) {
  const [slow, fast] = p.reply_budget;
  return <>
    <div className="workload-first" role="status">
      <div>
        <h3>First complete reply</h3>
        <strong className="num">{duration(p.first_s)}</strong>
      </div>
      <Badge tone={p.deadline === "within" ? "ok" : "warn"}>{deadlines[p.deadline]}</Badge>
      <div className="small muted">
        <div>Read input · {duration(p.read_s)}</div>
        <div>Think · {duration(p.thinking_s)}</div>
        <div>Write reply · {duration(p.write_s)}</div>
      </div>
    </div>
    <div className="row">
      <span>Visible tokens within {req.deadline_s} s · <strong>{slow.toLocaleString()}{slow !== fast && ` to ${fast.toLocaleString()}`}</strong></span>
      {slow > 0 && slow !== req.answer && <Button size="sm" onClick={() => setAnswer(slow)}>Use {slow.toLocaleString()} tokens at slower rates</Button>}
    </div>
    <p className="small muted">
      First request only. This budget includes time for reading and hidden thinking, with an 8K cap.
      {fast === 0 && " Even the faster rates leave no room for one visible token."}
      {req.conversation && req.turns > 1 && " Longer replies also increase later prompts."}
    </p>
    <details>
      <summary>Speed needed to meet this target</summary>
      <p className="small muted">Change one stage at a time. Each estimate holds the other at its slower rate. Values round up to 0.01 tok/s.</p>
      <p>Reading alone · {needed(p.required_prefill)}</p>
      <p>Writing alone · {needed(p.required_decode)}</p>
    </details>
    {req.turns > 1 && <div className="workload-session stack">
      <h3>{req.conversation ? `${req.turns} conversation turns` : `${req.turns} independent requests`}</h3>
      <div className="workload-totals">
        <Stat label="Full rereads" value={duration(p.total_s)} hint={`${plan.read_tokens.toLocaleString()} input tokens`} />
        <Stat label="Ideal prefix reuse" value={duration(p.reused_s)} hint={`${plan.reusable_tokens.toLocaleString()} input tokens reused`} />
        <Stat label="Potential saving" value={duration(p.saved_s)} hint={`${plan.generated_tokens.toLocaleString()} generated in either case`} />
      </div>
      <p className="small muted">
        Ideal reuse keeps the entire unchanged prefix cached, including prior turns in a conversation. Actual engine support and cache hits vary.
        {!plan.reusable_tokens && " No shared tokens here. Add a prefix to model repeated instructions."}
      </p>
      {req.conversation && <p>
        Last reply with a full reread · <strong>{duration(p.last_s)}</strong> after the prompt grows
        from {(req.prefix + req.prompt).toLocaleString()} to {plan.last_prompt.toLocaleString()} tokens.
      </p>}
    </div>}
    <div className="small muted">
      Peak context · {plan.required_context.toLocaleString()} of 8,192 tokens including output.
      Allow extra room for chat formatting.
    </div>
  </>;
}
