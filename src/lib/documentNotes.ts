// A document that is too long for the model, read whole: the model takes notes on one part after
// another, and the notes take the document's place in the message. Slower than keeping some of its
// pages, but it is the only way to a summary that does not miss the rest.
import { api, chatApi, type ChatStreamRequest } from "./api";
import { inParts } from "./documents";

/** Most text of one part. Small models leave more out the longer a part is. */
const MOST = 12_000;
/** Characters of a token at worst: tables, numbers and languages other than English take more
 *  tokens than the usual four characters each, and a part over the context is refused. */
const DENSE = 2;
/** Tokens of the instructions around a part, with a question of up to `QUESTION` characters. */
const AROUND = 500;
const QUESTION = 600;
const WORDS = { least: 40, most: 220 };

export interface NotesPlan { parts: string[]; words: number; maxTokens: number }

/** How `text` is read by a model with `context` tokens so that its notes fit in `room` characters.
 *  Null when the context is too small to read anything this way. */
export function planNotes(text: string, context: number, room: number): NotesPlan | null {
  const chars = Math.min(MOST, Math.floor((context * 0.8 - AROUND - WORDS.most * 2) * DENSE));
  if (chars < 1000 || room < 1000) return null;
  const parts = inParts(text, chars);
  // A word is about seven characters with its space and the odd line break.
  const words = Math.round(Math.min(WORDS.most, Math.max(WORDS.least, room / parts.length / 8)));
  return { parts, words, maxTokens: words * 3 };
}

/** "pages 3 to 9" of a part, for the line above its notes; empty when it has none marked. */
function pagesOf(part: string): string {
  const all = [...part.matchAll(/^\[(Page|Slide) (\d+)\]$/gm)];
  if (all.length === 0) return "";
  const [word, first] = [all[0][1].toLowerCase(), all[0][2]];
  const last = all[all.length - 1][2];
  return first === last ? `, ${word} ${first}` : `, ${word}s ${first} to ${last}`;
}

export function notesPrompt(name: string, part: string, at: string, words: number, question: string): ChatStreamRequest["messages"] {
  const about = question.trim().slice(0, QUESTION);
  return [
    { role: "system", content: "You take notes on one part of a longer document. Someone else will use your notes without seeing the document." },
    {
      role: "user",
      content: `Part ${at} of ${name}:\n\`\`\`\n${part}\n\`\`\`\n\nWrite notes on this part in at most ${words} words, as short lines. Keep names, dates, amounts, decisions and exceptions exactly as they are written. Write only what the text says, in the language of the text, with no introduction.`
        + (about ? ` The notes will be used for this request, so keep first what helps with it, but do not answer it: "${about}"` : ""),
    },
  ];
}

export type Ask = (messages: ChatStreamRequest["messages"], maxTokens: number) => Promise<string>;

export interface NotesProgress { part: number; parts: number }

/** Notes on all of `text`, at most `room` characters. When there are so many parts that their notes
 *  do not fit, notes are taken on the notes. Null when `text` cannot be read this way. */
export async function takeNotes({ name, text, question, context, room, ask, onPart }: {
  name: string; text: string; question: string; context: number; room: number; ask: Ask; onPart: (p: NotesProgress) => void;
}): Promise<string | null> {
  let source = text;
  for (let round = 0; round < 4; round++) {
    const plan = planNotes(source, context, room - 200);
    if (!plan) return null;
    const { parts, words, maxTokens } = plan;
    const notes: string[] = [];
    for (const [i, part] of parts.entries()) {
      onPart({ part: i + 1, parts: parts.length });
      const at = `${i + 1} of ${parts.length}`;
      const said = (await ask(notesPrompt(name, part, at, words, question), maxTokens)).trim();
      if (said) notes.push(round === 0 ? `[Notes on part ${at}${pagesOf(part)}]\n${said}` : said);
    }
    if (notes.length === 0) return "";
    const all = `These are notes taken on every part of ${name}. The document itself was too long to include.\n\n${notes.join("\n\n")}`;
    if (all.length <= room) return all;
    source = notes.join("\n\n");
  }
  // Notes that do not get shorter: a model that repeats what it is given.
  return null;
}

export class Stopped extends Error {}

/** Asks the engine outside the chat: nothing of it is shown or saved. `stop` ends the one running. */
export function quietly(req: Pick<ChatStreamRequest, "base_url" | "model">): { ask: Ask; stop: () => void } {
  let stopped = false;
  let running: { id: number | null; end: (e: Error) => void } | null = null;
  const ask: Ask = async (messages, max_tokens) => {
    if (stopped) throw new Stopped();
    let answer = "";
    let thought = 0;
    let settle: { done: (s: string) => void; fail: (e: Error) => void };
    const reply = new Promise<string>((done, fail) => { settle = { done, fail }; });
    // Handled below; a stop before that must not count as an unhandled error.
    reply.catch(() => undefined);
    const mine: { id: number | null; end: (e: Error) => void } = { id: null, end: (e) => settle.fail(e) };
    running = mine;
    // A quick engine can finish before the call that started it gives its number.
    type Heard = { job: number; content?: string; reasoning?: string; ok?: boolean; message?: string; value?: string | null };
    const early: Heard[] = [];
    const hear = (e: Heard) => {
      if (mine.id === null) { early.push(e); return; }
      if (e.job !== mine.id) return;
      if (e.ok === undefined) { answer += e.content ?? ""; thought += e.reasoning?.length ?? 0; }
      else if (!e.ok) settle.fail(new Error(e.message));
      else {
        // The start of the answer was thinking after all.
        let moved = 0;
        try { moved = (JSON.parse(e.value ?? "{}") as { moved_to_reasoning?: number }).moved_to_reasoning ?? 0; } catch { /* no stats */ }
        settle.done(moved > 0 ? Array.from(answer).slice(moved).join("") : answer);
      }
    };
    const off = await Promise.all([
      api.onChatDelta((e) => hear({ job: e.job, content: e.content, reasoning: e.reasoning })),
      api.onJobDone((e) => { if (e.kind === "chat") hear({ job: e.job, ok: e.ok, message: e.message, value: e.value }); }),
    ]);
    try {
      if (stopped) throw new Stopped();
      const id = await chatApi.stream({ ...req, messages, thinking: "off", max_tokens, temperature: 0.2 });
      mine.id = id;
      if (stopped) { void api.jobCancel(id).catch(() => undefined); throw new Stopped(); }
      early.splice(0).forEach(hear);
      const said = await reply;
      if (!said.trim() && thought > 0) throw new OnlyThinks();
      return said;
    } finally {
      off.forEach((f) => f());
      if (running === mine) running = null;
    }
  };
  const stop = () => {
    stopped = true;
    if (running?.id != null) void api.jobCancel(running.id).catch(() => undefined);
    running?.end(new Stopped());
  };
  return { ask, stop };
}

/** The model spent all its tokens thinking and wrote nothing. */
export class OnlyThinks extends Error {}
