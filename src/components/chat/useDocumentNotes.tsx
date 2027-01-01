// Reading a whole document that is too long for the model (lib/documentNotes.ts): the offer beside
// the other ways to shorten it, how far it is, and the way to stop it. It lives in Chat and not in
// the notice, so it goes on while the user looks at another page of the app.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ChatAttachment } from "../../lib/api";
import { OnlyThinks, planNotes, quietly, Stopped, takeNotes, type NotesProgress } from "../../lib/documentNotes";
import { errorText } from "../../lib/format";
import { t } from "../../lib/i18n";
import { eta } from "../library/DownloadsPanel";
import { Notice } from "../ui";

interface Reading extends NotesProgress { file: ChatAttachment; left: number | null }

export function useDocumentNotes({ long, attachments, baseUrl, model, context, question, busy, replace, failed }: {
  /** The document that does not fit, and the characters there is room for. */
  long: { file: ChatAttachment; room: number } | null;
  attachments: ChatAttachment[];
  baseUrl: string;
  model: string;
  context: number | null;
  question: string;
  /** A reply is being written: the engine is not given a second job under it. */
  busy: boolean;
  /** Put the notes where the document was. */
  replace: (file: ChatAttachment, notes: ChatAttachment) => void;
  failed: (why: string) => void;
}): { offer: ReactNode; notice: ReactNode; reading: boolean } {
  const [reading, setReading] = useState<Reading | null>(null);
  const run = useRef<{ file: ChatAttachment; stop: () => void } | null>(null);

  const text = long?.file.data;
  const parts = useMemo(() => (text !== undefined && context !== null ? planNotes(text, context, Infinity)?.parts.length ?? 0 : 0), [text, context]);
  const possible = parts > 1 && long !== null && planNotes("", context ?? 0, long.room - 200) !== null;

  // Another chat was opened, the file was taken off or another model picked: nothing waits for it.
  const here = !reading || attachments.includes(reading.file);
  useEffect(() => { if (!here) run.current?.stop(); }, [here]);
  useEffect(() => () => run.current?.stop(), [baseUrl, model]);

  async function start() {
    if (!long || context === null || run.current) return;
    const { file, room } = long;
    const { ask, stop } = quietly({ base_url: baseUrl, model });
    const mine = { file, stop };
    run.current = mine;
    let round = Date.now();
    failed("");
    setReading({ file, part: 1, parts, left: null });
    try {
      const notes = await takeNotes({
        name: file.name, text: file.data, question, context, room, ask,
        onPart: (p) => {
          if (p.part === 1) round = Date.now();
          const each = (Date.now() - round) / 1000 / Math.max(1, p.part - 1);
          setReading({ file, ...p, left: p.part > 1 ? each * (p.parts - p.part + 1) : null });
        },
      });
      if (notes) replace(file, { ...file, name: t("{name} (notes)", { name: file.name }), data: notes });
      else failed(t("The model wrote no notes that fit. Try another model, or keep some of the pages."));
    } catch (e) {
      if (e instanceof OnlyThinks) failed(t("This model spent every answer thinking and wrote no notes. Try one that can answer without thinking."));
      else if (!(e instanceof Stopped)) failed(t("Could not read all of {name}: {why}", { name: file.name, why: errorText(e) }));
    } finally {
      if (run.current === mine) run.current = null;
      setReading(null);
    }
  }

  return {
    reading: reading !== null,
    offer: possible && (
      <button type="button" className="link-button" disabled={busy} title={t("The model takes notes on every part, and the notes are sent in place of the document. Details can get lost.")} onClick={() => void start()}>
        {t("Read all of it in {n} parts", { n: parts })}
      </button>
    ),
    notice: reading && (
      <Notice tone="info">
        <span role="status">{t("Taking notes on {name}: part {part} of {parts}.", { name: reading.file.name, part: reading.part, parts: reading.parts })}</span>{" "}
        {reading.left !== null && <span className="subtle">{eta(reading.left)}</span>}{" "}
        <button type="button" className="link-button" onClick={() => run.current?.stop()}>{t("Stop")}</button>
      </Notice>
    ),
  };
}
