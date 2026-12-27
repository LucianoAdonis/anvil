import { useEffect, useMemo, useState } from "react";
import { chatApi, type ChatSummary, type SavedChat, type StoredMessage } from "../../lib/api";
import { displayTitle } from "../../lib/chatView";
import { errorText } from "../../lib/format";
import { Button, Modal, Select } from "../ui";

interface Relative {
  id: string;
  relation: string;
}

/** Only direct relatives. No recursion through possibly damaged local links. */
export function relatives(id: string, parents: Map<string, string>) {
  const original = parents.get(id);
  const records = new Map<string, Relative>();
  if (original) records.set(original, { id: original, relation: "Original" });
  for (const [child, parent] of parents) {
    if (child === id || child === original) continue;
    if (parent === id) records.set(child, { id: child, relation: "Branch" });
    if (parent === original) records.set(child, { id: child, relation: "Sibling" });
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
    <Modal title="Compare branches" onClose={onClose} width={900}>
      <Select label="Compare current chat with" value={target} onChange={e => setTarget(e.target.value)}>
        {links.map(({ id, relation }, i) => (
          <option key={id} value={id}>{relation} · {titles.get(id) ?? `Chat ${i + 1}`}</option>
        ))}
      </Select>
      <p className="small subtle">Compare message text and file names at the same position. File contents, reasoning and tool activity are excluded.</p>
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
      if (!result || result.id !== target) throw new Error("The saved chat could not be found.");
      if (current) setRelated(result);
    }).catch(e => { if (current) setError(errorText(e)); });
    return () => { current = false; };
  }, [target, attempt]);

  if (error) return (
    <div className="row">
      <p role="alert">Could not read the related chat. {error}</p>
      <Button onClick={() => { setError(""); setAttempt(attempt + 1); }}>Retry</Button>
    </div>
  );
  if (!related) return <p role="status">Reading chat…</p>;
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
        <strong role="status">{shared} shared {shared === 1 ? "message" : "messages"} at the start</strong>
        <Button size="sm" icon="link" onClick={onOpen}>Open related chat</Button>
      </div>
      {different.length ? (
        <>
          <div className="row">
            <Button size="sm" disabled={at === 0} onClick={() => setAt(at - 1)}>Previous difference</Button>
            <span className="small">{at + 1} of {different.length} · Message {position + 1}</span>
            <Button size="sm" disabled={at === different.length - 1} onClick={() => setAt(at + 1)}>Next difference</Button>
          </div>
          <div className="chat-branch-review" key={position}>
            <Turn label="Current chat" chat={chat} position={position} />
            <Turn label="Related chat" chat={related} position={position} />
          </div>
        </>
      ) : <p>No differences in message text or file names.</p>}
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
        <strong>{m.role === "user" ? "You" : "Assistant"}</strong>
        <p>{m.content || "No message text"}</p>
        {m.attachments.map((file, i) => <span className="chip" key={i}>{file.name}</span>)}
      </> : <p className="subtle">No message here. This chat ends earlier.</p>}
    </section>
  );
}
