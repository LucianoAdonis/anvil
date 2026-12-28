import { useState } from "react";
import { uxApi, type CommandImport } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Button, Modal, Notice } from "../ui";
import { TextArea } from "../ui/Field";

/** Paste a llama-server command and get it back as an unsaved profile. Rust reads it. */
export function CommandImportDialog({ onClose, onRead }: { onClose: () => void; onRead: (read: CommandImport) => void }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);

  async function read() {
    setReading(true);
    setError(null);
    try {
      onRead(await uxApi.profileFromCommand(text));
    } catch (e) {
      setError(errorText(e));
      setReading(false);
    }
  }

  return (
    <Modal
      title="Profile from a command"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="command-import" disabled={!text.trim()} loading={reading}>Read command</Button>
        </>
      }
    >
      <form id="command-import" className="stack" style={{ gap: 12 }} onSubmit={(ev) => { ev.preventDefault(); if (text.trim() && !reading) void read(); }}>
        <TextArea
          label="llama-server command"
          hint="Opens as an unsaved profile. Nothing is run."
          rows={7}
          data-autofocus
          spellCheck={false}
          style={{ fontFamily: "var(--mono)" }}
          placeholder={"llama-server -m ~/models/model.gguf \\\n  -c 32768 -np 2 -ngl 99"}
          value={text}
          onChange={(ev) => { setText(ev.target.value); setError(null); }}
        />
        {error && <Notice tone="error">{error}</Notice>}
      </form>
    </Modal>
  );
}
