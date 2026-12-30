// "Make a card": one result, or several, as a card that flips, to send as a link or a picture.
// Its maker picks the results, the words, the layout, the colours and what to leave off. Making it
// sends nothing anywhere; the link itself holds what the card says (lib/card.ts). Only the short
// link puts the card online, and it has its own button (CardLinks.tsx).
import { useEffect, useMemo, useRef, useState } from "react";
import { api, ENGINE_NAMES, type BenchResult, type CardLink } from "../../lib/api";
import { cardUrl, decodeCard, encodeCard, figure, powerText, wattsText, LAYOUTS, LIMIT, LOOKS, type Card, type Layout, type Look } from "../../lib/card";
import { cardFileName, cardPng, PAINT } from "../../lib/cardFace";
import { mountFlipCard, type FlipCard } from "../../lib/flipCard";
import { date, errorText } from "../../lib/format";
import CardLinks from "./CardLinks";
import { Button, Modal, Notice, SegmentedControl, TextInput } from "../ui";
import { buildCard, canMakeCard, CARD_PARTS, cardFromResult, cardTitle, joinProblem, lineLabel, PLAIN, type CardChoices, type CardPart } from "./cardFromResult";
import { msg, t } from "../../lib/i18n";

/** Kept between cards: the maker's name and style, never a title or a line's name. */
const STYLE_KEY = "anvil.card.style";
const OWNER_KEY = "anvil.card.owner";

const LOOK_NAMES: Record<Look, string> = { graphite: msg("Graphite"), paper: msg("Paper"), steel: msg("Steel"), copper: msg("Copper") };
const LAYOUT_NAMES: Record<Layout, string> = { bars: msg("Bars"), list: msg("List") };
const PART_NAMES: Record<CardPart, string> = { power: msg("GPU power"), ticks: msg("Token lines"), ttft: msg("First token"), prefill: msg("Reading speed"), context: msg("Context"), cpu: msg("Processor"), ram: msg("Memory (RAM)"), os: msg("System") };
/** Parts of the front, which only a card about one result has. */
const FRONT: CardPart[] = ["ticks", "ttft", "prefill", "context"];

function savedChoices(): CardChoices {
  try {
    const s = JSON.parse(window.localStorage.getItem(STYLE_KEY) ?? "{}") as Partial<CardChoices>;
    return {
      ...PLAIN,
      owner: window.localStorage.getItem(OWNER_KEY) ?? "",
      look: LOOKS.find((x) => x === s.look) ?? PLAIN.look,
      layout: LAYOUTS.find((x) => x === s.layout) ?? PLAIN.layout,
      hidden: CARD_PARTS.filter((p) => s.hidden?.includes?.(p)),
    };
  } catch {
    return PLAIN;
  }
}

function keep(c: CardChoices) {
  try {
    window.localStorage.setItem(OWNER_KEY, c.owner.trim());
    window.localStorage.setItem(STYLE_KEY, JSON.stringify({ look: c.look, layout: c.layout, hidden: c.hidden }));
  } catch { /* no storage: the choices last for this card */ }
}

type Done = { what: "link" | "image" } | { what: "file"; path: string };

export default function CardDialog({ initial, results, onClose }: { initial: BenchResult[]; results: BenchResult[]; onClose: () => void }) {
  const [chosen, setChosen] = useState(initial);
  const [choices, setChoices] = useState(savedChoices);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const operation = useRef(0);
  const host = useRef<HTMLDivElement>(null);
  const flipper = useRef<FlipCard | null>(null);

  // Draw the exact fields a recipient can see, including rounded measurements.
  const card = useMemo<Card | null>(() => {
    const built = buildCard(chosen, choices);
    return built ? decodeCard(new URL(cardUrl(built)).hash) : null;
  }, [chosen, choices]);
  const [links, setLinks] = useState<CardLink[]>([]);
  const text = card ? encodeCard(card) : "";
  const short = links.find((l) => l.card === text);
  // A short link makes a QR code that is easier to scan.
  const url = short?.url ?? (card ? cardUrl(card) : "");
  const hasPower = chosen.some((r) => cardFromResult(r)?.power);
  // The results the card opened with come first, so they are in view in a long list.
  const offered = useMemo(() => {
    const first = new Set(initial.map((r) => r.id));
    const usable = results.filter(canMakeCard);
    return [...usable.filter((r) => first.has(r.id)), ...usable.filter((r) => !first.has(r.id))];
  }, [initial, results]);

  useEffect(() => {
    if (!card || !host.current) {
      flipper.current?.destroy();
      flipper.current = null;
      return;
    }
    if (flipper.current) flipper.current.update(card, url);
    else flipper.current = mountFlipCard(host.current, card, url);
  }, [card, url]);
  useEffect(() => () => {
    flipper.current?.destroy();
    flipper.current = null;
  }, []);

  if (!card) return (
    <Modal title={t("Make a card")} onClose={onClose}>
      <Notice tone="warn">{t("This result or label is missing information needed for a card. Choose another result or restore the original labels.")}</Notice>
      <Button onClick={() => { setChosen(initial); setChoices(savedChoices()); }}>{t("Restore original labels")}</Button>
    </Modal>
  );
  const several = chosen.length > 1;

  // A copy can finish after the user edits the card or hides a measurement.
  // Its confirmation must never describe the new preview.
  const clearFeedback = () => {
    operation.current += 1;
    setDone(null);
    setError(null);
  };
  const change = (next: Partial<CardChoices>) => {
    const all = { ...choices, ...next };
    setChoices(all);
    keep(all);
    clearFeedback();
  };
  const toggle = (r: BenchResult) => {
    setChosen(chosen.some((x) => x.id === r.id) ? chosen.filter((x) => x.id !== r.id) : [...chosen, r]);
    clearFeedback();
  };
  const run = async (work: () => Promise<Done>) => {
    clearFeedback();
    const current = operation.current;
    try {
      const result = await work();
      if (current === operation.current) setDone(result);
    } catch (e) {
      if (current === operation.current) setError(errorText(e));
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

  return (
    <Modal
      title={t("Make a card")}
      onClose={onClose}
      className="modal-wide card-dialog"
      width={1040}
      footer={
        <>
          <Button icon="download" loading={saving} onClick={() => void saveImage()}>{t("Save image")}</Button>
          <Button icon="copy" onClick={() => void copyImage()}>{t("Copy image")}</Button>
          <Button variant="primary" icon="link" onClick={() => void copyLink()} data-autofocus>{t("Copy link")}</Button>
        </>
      }
    >
      <div className="card-maker">
        <div className="card-preview stack">
          <div ref={host} className="card-stage" />
          <div className="row" style={{ justifyContent: "space-between" }}>
            <span className="small muted">{t("Click the card to turn it over.")}</span>
            <Button size="sm" variant="ghost" icon="refresh" onClick={() => flipper.current?.flip()}>{t("Flip")}</Button>
          </div>
          <p className="small muted">{short ? t("Copy link gives the short link. The card is online until you delete it below.") : t("Anyone with the link can read and edit the figures. Making a card uploads nothing.")}</p>
          {url.length > 2953 && <Notice tone="warn">{t("This link is too long for a QR code. Shorten the labels, use Copy link or get a short link.")}</Notice>}
          <div role="status">
            {done?.what === "link" && <Notice tone="success">{t("Link copied. Paste it in a chat.")}</Notice>}
            {done?.what === "image" && <Notice tone="success">{t("Image copied, both sides in one picture.")}</Notice>}
            {done?.what === "file" && (
              <Notice tone="success">
                <span>{t("Saved to {path}.", { path: done.path })}</span>{" "}
                <Button size="sm" variant="ghost" icon="folder" onClick={() => void api.revealPath(done.path).catch((e) => setError(errorText(e)))}>{t("Show in folder")}</Button>
              </Notice>
            )}
          </div>
          {error && <Notice tone="error">{error}</Notice>}
          <CardLinks card={text} title={card.model} links={links} onLinks={setLinks} />
        </div>

        <div className="stack">
          <fieldset className="card-results">
            <legend>{t("Results on the card")}{" · "}{t("tokens per second")}</legend>
            <ul>
              {offered.map((r) => {
                const on = chosen.some((x) => x.id === r.id);
                const problem = on ? null : joinProblem(chosen, r);
                const result = cardFromResult(r);
                const engine = ENGINE_NAMES[r.engine] ?? r.engine;
                return (
                  <li key={r.id}>
                    <label>
                      <input type="checkbox" checked={on} disabled={!!problem || (on && !several)} onChange={() => toggle(r)} />
                      <span className="card-result-name">
                        <span className="truncate" title={r.model}>{r.model}</span>
                        <span className="small subtle">{problem ?? [engine, date(r.created_at), result?.power && t("{meanW} GPU avg", { meanW: wattsText(result.power.meanW) })].filter(Boolean).join(" · ")}</span>
                      </span>
                      <span className="fig">{figure(result?.tps ?? 0)}</span>
                    </label>
                    {on && several && (
                      <input
                        type="text"
                        aria-label={t("Name on the card for {model} on {engine}", { model: r.model, engine })}
                        placeholder={lineLabel(chosen, r)}
                        value={choices.labels[r.id] ?? ""}
                        maxLength={LIMIT.label}
                        onChange={(e) => change({ labels: { ...choices.labels, [r.id]: e.target.value } })}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          </fieldset>
          <div className="card-power">
            <label className="row">
              <input type="checkbox" checked={hasPower && !choices.hidden.includes("power")} disabled={!hasPower}
                onChange={(e) => change({ hidden: e.target.checked ? choices.hidden.filter((x) => x !== "power") : [...choices.hidden, "power"] })} />
              {t("Include GPU power")}
            </label>
            <p className="small muted">{!hasPower
              ? t("No single-GPU power readings for these results. Anvil samples supported NVIDIA GPUs.")
              : choices.hidden.includes("power") ? t("Power readings are omitted from the link and image.")
              : card.power ? t("{power}. Includes other workloads on that GPU.", { power: powerText(card.power) })
              : t("Average draw for each sampled GPU. Missing readings appear as n/a.")}</p>
          </div>
          <div className="card-fields">
            <TextInput label={t("Title")} value={choices.title} placeholder={cardTitle(chosen)} maxLength={LIMIT.model} onChange={(e) => change({ title: e.target.value })} />
            <TextInput label={t("Your name (optional)")} value={choices.owner} maxLength={LIMIT.owner} onChange={(e) => change({ owner: e.target.value })} />
          </div>
          <div className="row card-style">
            <fieldset>
              <legend>{t("Colour")}</legend>
              <div className="card-looks">
                {LOOKS.map((look) => (
                  <button key={look} type="button" aria-label={t(LOOK_NAMES[look])} title={t(LOOK_NAMES[look])} aria-pressed={choices.look === look} onClick={() => change({ look })}>
                    <span style={{ background: PAINT[look][0].ground }} />
                    <span style={{ background: PAINT[look][1].ground }} />
                  </button>
                ))}
              </div>
            </fieldset>
            {several && (
              <fieldset>
                <legend>{t("Layout")}</legend>
                <SegmentedControl label={t("Layout")} value={choices.layout} onChange={(layout) => change({ layout })} options={LAYOUTS.map((id) => ({ id, label: t(LAYOUT_NAMES[id]) }))} />
              </fieldset>
            )}
          </div>
          <fieldset>
            <legend>{t("Show")}</legend>
            <div className="card-parts">
              {CARD_PARTS.filter((p) => p !== "power" && (!several || !FRONT.includes(p))).map((p) => (
                <label key={p}>
                  <input type="checkbox" checked={!choices.hidden.includes(p)} onChange={(e) => change({ hidden: e.target.checked ? choices.hidden.filter((x) => x !== p) : [...choices.hidden, p] })} />
                  {t(PART_NAMES[p])}
                </label>
              ))}
            </div>
          </fieldset>
        </div>
      </div>
    </Modal>
  );
}
