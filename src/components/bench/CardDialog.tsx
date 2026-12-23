// "Make a card": one result as a card that flips, to send as a link or a picture. Making it sends
// nothing anywhere; the link itself holds what the card says (lib/card.ts).
import { useEffect, useMemo, useRef, useState } from "react";
import { api, type BenchResult } from "../../lib/api";
import { cardUrl, LIMIT, type Card } from "../../lib/card";
import { cardFileName, cardPng } from "../../lib/cardFace";
import { mountFlipCard, type FlipCard } from "../../lib/flipCard";
import { errorText } from "../../lib/format";
import { Button, Modal, Notice, TextInput } from "../ui";
import { cardFromResult } from "./cardFromResult";

const OWNER_KEY = "anvil.card.owner";

function savedOwner(): string {
  try {
    return window.localStorage.getItem(OWNER_KEY) ?? "";
  } catch {
    return "";
  }
}

type Done = { what: "link" | "image" } | { what: "file"; path: string };

export default function CardDialog({ result, onClose }: { result: BenchResult; onClose: () => void }) {
  const base = useMemo(() => cardFromResult(result), [result]);
  const [owner, setOwner] = useState(savedOwner);
  const [model, setModel] = useState(base?.model ?? "");
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const flipper = useRef<FlipCard | null>(null);

  const card = useMemo<Card | null>(() => base && { ...base, model: model.trim() || base.model, owner: owner.trim() || null }, [base, model, owner]);
  const url = card ? cardUrl(card) : "";

  useEffect(() => {
    if (!card || !host.current) return;
    if (flipper.current) flipper.current.update(card, url);
    else flipper.current = mountFlipCard(host.current, card, url);
  }, [card, url]);
  useEffect(() => () => {
    flipper.current?.destroy();
    flipper.current = null;
  }, []);

  if (!card) return null;

  const run = async (work: () => Promise<Done>) => {
    setError(null);
    setDone(null);
    try {
      setDone(await work());
    } catch (e) {
      setError(errorText(e));
    }
  };
  const copyLink = () => run(async () => {
    await navigator.clipboard.writeText(url);
    return { what: "link" };
  });
  // The picture goes in as a promise: Safari's engine only allows the copy during the click.
  const copyImage = () => run(async () => {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": cardPng(card, url) })]);
    return { what: "image" };
  });
  const saveImage = async () => {
    setSaving(true);
    await run(async () => ({ what: "file", path: await api.exportSave(cardFileName(card), await cardPng(card, url)) }));
    setSaving(false);
  };
  const edit = (set: (v: string) => void) => (v: string) => {
    set(v);
    setDone(null);
  };

  return (
    <Modal
      title="Make a card"
      onClose={onClose}
      width={620}
      footer={
        <>
          <Button icon="download" loading={saving} onClick={() => void saveImage()}>Save image</Button>
          <Button icon="copy" onClick={() => void copyImage()}>Copy image</Button>
          <Button variant="primary" icon="link" onClick={() => void copyLink()} data-autofocus>Copy link</Button>
        </>
      }
    >
      <div className="stack">
        <div ref={host} className="card-stage" />
        <div className="row" style={{ justifyContent: "space-between" }}>
          <span className="small muted">Click the card to turn it over.</span>
          <Button size="sm" variant="ghost" icon="refresh" onClick={() => flipper.current?.flip()}>Flip</Button>
        </div>
        <div className="card-fields">
          <TextInput label="Your name (optional)" value={owner} maxLength={LIMIT.owner} onChange={(e) => {
            edit(setOwner)(e.target.value);
            try {
              window.localStorage.setItem(OWNER_KEY, e.target.value.trim());
            } catch { /* no storage: the name lasts for this card */ }
          }} />
          <TextInput label="Model name on the card" value={model} maxLength={LIMIT.model} onChange={(e) => edit(setModel)(e.target.value)} />
        </div>
        <p className="small muted">The link opens the card in any browser. It holds only what the card shows, and making it uploads nothing. Anyone with the link can read it.</p>
        <div role="status">
          {done?.what === "link" && <Notice tone="success">Link copied. Paste it in a chat.</Notice>}
          {done?.what === "image" && <Notice tone="success">Image copied, both sides in one picture.</Notice>}
          {done?.what === "file" && (
            <Notice tone="success">
              <span>Saved to {done.path}.</span>{" "}
              <Button size="sm" variant="ghost" icon="folder" onClick={() => void api.revealPath(done.path).catch((e) => setError(errorText(e)))}>Show in folder</Button>
            </Notice>
          )}
        </div>
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Modal>
  );
}
