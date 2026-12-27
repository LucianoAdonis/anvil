import { useState } from "react";
import type { SavedChat } from "../../lib/api";
import { displayTitle } from "../../lib/chatView";
import { errorText } from "../../lib/format";
import { Button, Modal, TextInput } from "../ui";

/** A branch writes a separate chat. Revision moves the last prompt to a draft before saving. */
export function BranchDialog({ chat, at, onCreate, onClose }: {
  chat: SavedChat;
  at: number;
  onCreate: (title: string, revise: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(() => Array.from(`Branch of ${displayTitle(chat.title)}`).slice(0, 120).join(""));
  const [revise, setRevise] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = chat.messages[at];
  const count = at + (revise ? 0 : 1);
  async function create() {
    if (busy || !title.trim()) return;
    setBusy(true);
    setError("");
    try {
      await onCreate(title.trim(), revise);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }
  return (
    <Modal title="Branch this chat" onClose={() => { if (!busy) onClose(); }} footer={
      <>
        <Button disabled={busy} onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !title.trim()} onClick={() => void create()}>{busy ? "Saving…" : "Create branch"}</Button>
      </>
    }>
      <TextInput label="Branch title" value={title} onChange={e => setTitle(e.target.value)} data-autofocus maxLength={120} disabled={busy} />
      <p className="small subtle">Selected {selected.role === "user" ? "prompt" : "reply"} · {at + 1} of {chat.messages.length}</p>
      <p className="chat-branch-snippet">{selected.content.slice(0, 180) || selected.attachments[0]?.name || "No text"}{selected.content.length > 180 && "…"}</p>
      {selected.role === "user" && (
        <label className="row">
          <input type="checkbox" checked={revise} onChange={e => setRevise(e.target.checked)} disabled={busy} />
          Revise this prompt in the new draft
        </label>
      )}
      <p>
        Save {count} {count === 1 ? "message" : "messages"} in a new local chat with the same folder and settings.
        Copied messages include their files, reasoning and tool history. The original stays intact. Nothing is sent.
      </p>
      {revise && <p className="small subtle">The selected prompt and its files stay in the new draft only in this window until you send them.</p>}
      {error && <p role="alert">Could not create this branch. {error}</p>}
    </Modal>
  );
}
