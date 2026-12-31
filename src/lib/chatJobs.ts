// Everyday jobs an empty chat offers. Each one writes its instructions in the message box, where the
// person adds their own text, sees exactly what will be sent and can change it.
import type { IconName } from "../components/ui/Icon";
import { msg, t } from "./i18n";

export interface ChatJob {
  id: string;
  label: string;
  icon: IconName;
  prompt: string;
  /** What is still missing, shown until the person adds it. */
  hint: string;
  /** Opens the file window. */
  file?: boolean;
  /** The person writes first before the last of these in the prompt; at the end when left out. */
  before?: string;
}

const PASTE = msg("Paste your text at the end of the message, then send it.");

export const CHAT_JOBS: ChatJob[] = [
  {
    id: "summarize", label: msg("Summarize a document"), icon: "file", file: true,
    prompt: msg("Summarize this in at most five short points. Then list what I have to do and by when, or say that there is nothing to do."),
    hint: msg("Attach the document with the paperclip, or paste its text at the end of the message."),
  },
  {
    id: "writing", label: msg("Fix my writing"), icon: "pencil", hint: PASTE,
    prompt: msg("Correct the spelling and grammar of the text below. Keep its language, tone and meaning. Answer with the corrected text only."),
  },
  {
    id: "translate", label: msg("Translate a text"), icon: "globe",
    prompt: msg("Translate the text below into Spanish. Answer with the translation only."),
    hint: msg("Paste your text at the end of the message, and change the language if you need another one."),
  },
  {
    id: "reply", label: msg("Answer a message"), icon: "send",
    prompt: msg("Write a short, polite reply to the message below, in the same language.\n\nWhat I want to say: \n\nThe message:"),
    before: "\n\n",
    hint: msg("Write what you want to say, and paste the message you got at the end."),
  },
  {
    id: "explain", label: msg("Explain in plain words"), icon: "lightbulb", hint: PASTE,
    prompt: msg("Explain the text below in plain words, as to someone who has never heard of the subject. Start with one sentence that says what it is about."),
  },
];

const lines = (text: string) => text.split("\n").map((l) => l.trim());

/** The job whose instructions start this text. */
export function jobOf(text: string): ChatJob | undefined {
  return CHAT_JOBS.find((j) => text.trimStart().startsWith(lines(t(j.prompt))[0]));
}

/** What the person wrote: the text without the job's own lines. */
function ownText(job: ChatJob, text: string): string {
  const left = lines(t(job.prompt)).filter(Boolean);
  return text.split("\n").flatMap((line) => {
    if (left.length === 0 || !line.trimStart().startsWith(left[0])) return [line];
    const rest = line.trimStart().slice(left.shift()!.length).trim();
    return rest ? [rest] : [];
  }).join("\n").trim();
}

/** The message box with a job's instructions before what the person had already written. */
export function withJob(job: ChatJob, text: string): { text: string; caret: number } {
  const now = jobOf(text);
  const own = now ? ownText(now, text) : text.trim();
  const prompt = t(job.prompt);
  const start = `${prompt}\n${job.before ? "" : "\n"}`;
  const caret = job.before ? prompt.lastIndexOf(job.before) : start.length + own.length;
  return { text: start + own, caret };
}

/** The job of a text that has only its instructions, with nothing for the model to work on. */
export function needsText(text: string): ChatJob | undefined {
  const job = jobOf(text);
  return job && !ownText(job, text) ? job : undefined;
}

/** What to name a chat after: "Fix my writing: me and laura", not the same instructions each time. */
export function titleText(text: string, file?: string): string {
  const job = jobOf(text);
  const own = (job ? ownText(job, text) : text).trim() || file || "";
  return job ? [t(job.label), own.split("\n")[0]].filter(Boolean).join(": ") : own;
}
