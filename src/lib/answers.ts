// More than one answer to the same message: asking again, or asking another model, keeps what was
// there. The reply shows one answer, the one the conversation goes on with; the others wait in its
// `versions`. Pure functions, tested in answers.test.ts.
import type { AnswerVersion, StoredMessage } from "./api";

/** Most answers kept for one message, the one shown included (anvil-core refuses more). */
export const MAX_ANSWERS = 8;

function versionOf(m: StoredMessage): AnswerVersion {
  const { id: _id, role: _role, attachments: _attachments, versions: _versions, ...version } = m;
  return version;
}

/** All answers of a reply in the order they were written, and which one is shown. */
export function answersOf(m: StoredMessage): { answers: AnswerVersion[]; shown: number } {
  const current = versionOf(m);
  const answers = [...(m.versions ?? []), current].sort((a, b) => a.created_at.localeCompare(b.created_at));
  return { answers, shown: answers.indexOf(current) };
}

/** The reply with its answer number `i` shown, and the one that was shown kept if it says anything. */
export function showAnswer(m: StoredMessage, i: number): StoredMessage {
  const { answers, shown } = answersOf(m);
  if (i === shown || !answers[i]) return m;
  return { id: m.id, role: m.role, attachments: m.attachments, ...answers[i], versions: answers.filter((a, n) => n !== i && a.content.trim() !== "") };
}

/** What a new reply keeps of the one it replaces. An answer with nothing in it is not worth keeping. */
export function keptAnswers(old: StoredMessage | undefined): AnswerVersion[] {
  if (!old || old.role !== "assistant") return [];
  return answersOf(old).answers.filter((a) => a.content.trim() !== "").slice(-(MAX_ANSWERS - 1));
}
