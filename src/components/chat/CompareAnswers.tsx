// The answers to one message side by side: which model wrote each, how fast, and the button that
// makes one the answer the conversation goes on with.
import { lazy, Suspense } from "react";
import type { StoredMessage } from "../../lib/api";
import { answersOf } from "../../lib/answers";
import { modelLabel } from "../../lib/chatView";
import { seconds, tps } from "../../lib/format";
import { t } from "../../lib/i18n";
import { Button, Modal } from "../ui";

const Markdown = lazy(() => import("./Markdown"));

export function CompareAnswers({ m, question, onUse, onClose }: {
  m: StoredMessage;
  question: string;
  /** Go on with answer `i`; absent once the conversation went on. */
  onUse?: (i: number) => void;
  onClose: () => void;
}) {
  const { answers, shown } = answersOf(m);
  return (
    <Modal title={t("Compare answers")} onClose={onClose} width={Math.min(1400, 120 + answers.length * 440)} className="compare-answers">
      {question && <p className="compare-question">{question}</p>}
      <div className="compare-columns">
        {answers.map((a, i) => (
          <section key={i} aria-label={t("Answer {n}", { n: i + 1 })} className={i === shown ? "shown" : undefined}>
            <h3 title={a.model ?? undefined}>{modelLabel(a.model) || t("Assistant")}</h3>
            <p className="small muted">
              {a.stats && a.stats.seconds > 0
                ? [`${tps(a.stats.tokens_per_s)} tok/s`, seconds(a.stats.seconds), a.stats.completion_tokens != null && t("{completion_tokens} tokens", { completion_tokens: a.stats.completion_tokens })].filter(Boolean).join(" · ")
                : t("No speed recorded")}
            </p>
            <div className="bubble"><Suspense fallback={<p className="plain-text">{a.content}</p>}><Markdown text={a.content} /></Suspense></div>
            {i === shown
              ? <p className="small muted">{t("The conversation goes on with this answer.")}</p>
              : onUse && <Button size="sm" icon="check" onClick={() => onUse(i)}>{t("Go on with this one")}</Button>}
          </section>
        ))}
      </div>
    </Modal>
  );
}
