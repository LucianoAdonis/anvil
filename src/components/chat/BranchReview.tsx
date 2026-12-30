import { useEffect, useMemo, useState } from "react";
import { chatApi, type ChatSummary, type SavedChat, type StoredMessage } from "../../lib/api";
import { displayTitle } from "../../lib/chatView";
import { errorText } from "../../lib/format";
import { Button, Modal, Select } from "../ui";
import { t } from "../../lib/i18n";

interface Relative {
  id: string;
  relation: string;
}

/** Only direct relatives. No recursion through possibly damaged local links. */
export function relatives(id: string, parents: Map<string, string>) {
  const original = parents.get(id);
  const records = new Map<string, Relative>();
  if (original) records.set(original, { id: original, relation: t("Original") });
  for (const [child, parent] of parents) {
    if (child === id || child === original) continue;
    if (parent === id) records.set(child, { id: child, relation: t("Branch") });
    if (parent === original) records.set(child, { id: child, relation: t("Sibling") });
  }
  return [...records.values()];
}

export function BranchReview({ chat, links, summaries, onClose, onOpen }: {
  chat: SavedChat;
  links: Relative[];
  summaries: ChatSummary[];
  onClose: () => void;
  onOpen: (related: SavedChat) => void;
}) {
  const [target, setTarget] = useState(links[0].id);
  const titles = new Map(summaries.map(c => [c.id, displayTitle(c.title)]));
  return (
    <Modal title={t("Compare branches")} onClose={onClose} width={900}>
      <Select label={t("Compare current chat with")} value={target} onChange={e => setTarget(e.target.value)}>
        {links.map(({ id, relation }, i) => (
          <option key={id} value={id}>{relation} · {titles.get(id) ?? t("Chat {i}", { i: i + 1 })}</option>
        ))}
      </Select>
      <p className="small subtle">{t("Compare message text and file names at the same position. File contents, reasoning and tool activity are excluded.")}</p>
      <LoadComparison chat={chat} target={target} key={target} onOpen={onOpen} />
    </Modal>
  );
}

function LoadComparison({ chat, target, onOpen }: { chat: SavedChat; target: string; onOpen: (related: SavedChat) => void }) {
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [related, setRelated] = useState<SavedChat | null>(null);
  useEffect(() => {
    let current = true;
    chatApi.get(target).then(result => {
      if (!result || result.id !== target) throw new Error(t("The saved chat could not be found."));
      if (current) setRelated(result);
    }).catch(e => { if (current) setError(errorText(e)); });
    return () => { current = false; };
  }, [target, attempt]);

  if (error) return (
    <div className="row">
      <p role="alert">{t("Could not read the related chat. {error}", { error })}</p>
      <Button onClick={() => { setError(""); setAttempt(attempt + 1); }}>{t("Retry")}</Button>
    </div>
  );
  if (!related) return <p role="status">{t("Reading chat…")}</p>;
  return <Comparison chat={chat} related={related} onOpen={() => onOpen(related)} />;
}

function sameText(a?: StoredMessage, b?: StoredMessage) {
  return !!a && !!b && a.role === b.role && a.content === b.content && a.attachments.length === b.attachments.length
    && a.attachments.every((file, i) => file.name === b.attachments[i].name);
}

function Comparison({ chat, related, onOpen }: { chat: SavedChat; related: SavedChat; onOpen: () => void }) {
  const [at, setAt] = useState(0);
  const different = useMemo(() => {
    const positions: number[] = [];
    for (let i = 0; i < Math.max(chat.messages.length, related.messages.length); i++) {
      if (!sameText(chat.messages[i], related.messages[i])) positions.push(i);
    }
    return positions;
  }, [chat, related]);
  const shared = different[0] ?? chat.messages.length;
  const position = different[at];
  return (
    <>
      <div className="row">
        <strong role="status">{shared === 1 ? t("{shared} shared message at the start", { shared }) : t("{shared} shared messages at the start", { shared })}</strong>
        <Button size="sm" icon="link" onClick={onOpen}>{t("Open related chat")}</Button>
      </div>
      {different.length ? (
        <>
          <div className="row">
            <Button size="sm" disabled={at === 0} onClick={() => setAt(at - 1)}>{t("Previous difference")}</Button>
            <span className="small">{t("{at} of {n}", { at: at + 1, n: different.length })}{" · "}{t("Message {position}", { position: position + 1 })}</span>
            <Button size="sm" disabled={at === different.length - 1} onClick={() => setAt(at + 1)}>{t("Next difference")}</Button>
          </div>
          <div className="chat-branch-review" key={position}>
            <Turn label={t("Current chat")} chat={chat} position={position} />
            <Turn label={t("Related chat")} chat={related} position={position} />
          </div>
        </>
      ) : <p>{t("No differences in message text or file names.")}</p>}
    </>
  );
}

function Turn({ label, chat, position }: { label: string; chat: SavedChat; position: number }) {
  const m = chat.messages[position];
  return (
    <section aria-label={label}>
      <span className="small subtle">{label}</span>
      <h3>{displayTitle(chat.title)}</h3>
      {m ? <>
        <strong>{m.role === "user" ? t("You") : t("Assistant")}</strong>
        <p>{m.content || t("No message text")}</p>
        {m.attachments.map((file, i) => <span className="chip" key={i}>{file.name}</span>)}
      </> : <p className="subtle">{t("No message here. This chat ends earlier.")}</p>}
    </section>
  );
}
