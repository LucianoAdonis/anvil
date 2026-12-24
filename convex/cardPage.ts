// What a short card link says and shows. Pure: no Convex imports, so it is tested in vitest.
//
//   /c/<slug>         a page with the card's own preview (title, speeds, picture) that sends a
//                     person on to the card page, where the card flips
//   /c/<slug>.png     the front as a picture, 1200 by 630, the size chats and feeds preview
//   /c/<slug>/embed   the flipping card alone, for an iframe
import { CARD_EMBED, cardUrl, decodeCard, encodeCard, figure, spokenBack, spokenFront, type Card } from "../src/lib/card";
import { CARD_H, CARD_W, drawFront, PAINT } from "../src/lib/cardFace";
import { drawSvg } from "./svgCanvas";

export const PICTURE_W = 1200;
export const PICTURE_H = 630;
/** Longest card text kept: five long rows of Japanese, percent-encoded, still fit. */
export const MAX_CARD = 12_000;
/** The picture of a card that could not be drawn. */
export const GENERAL_PICTURE = "https://anvil.neorgon.com/screenshots/site-card-og.png";

const SLUG_LENGTH = 10;
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

export function newSlug(random: () => Uint8Array = () => crypto.getRandomValues(new Uint8Array(16))): string {
  let out = "";
  while (out.length < SLUG_LENGTH) {
    // Bytes past the last whole multiple would favour the first letters.
    for (const b of random()) if (b < 256 - (256 % LETTERS.length) && out.length < SLUG_LENGTH) out += LETTERS[b % LETTERS.length];
  }
  return out;
}

export interface CardRoute { slug: string; kind: "page" | "picture" | "embed" }

export function cardRoute(pathname: string): CardRoute | null {
  const m = /^\/c\/([A-Za-z0-9]{10})(\.png|\/embed)?$/.exec(pathname);
  return m ? { slug: m[1], kind: m[2] === ".png" ? "picture" : m[2] ? "embed" : "page" } : null;
}

/** The card in a request, written back in its one canonical form, or why it is refused. */
export function readCard(raw: unknown): { ok: true; card: Card; text: string } | { ok: false; error: string } {
  if (typeof raw !== "string" || raw.length > MAX_CARD) return { ok: false, error: `card: must be text of at most ${MAX_CARD} characters` };
  const card = decodeCard(raw);
  if (!card) return { ok: false, error: "card: a required part is missing or not valid" };
  const words = [card.model, card.quant, card.engine, card.suite, card.machine, card.cpu, card.os, card.owner, ...card.rows.flatMap((r) => [r.label, r.detail])];
  for (const w of words) {
    if (!w) continue;
    if (/:\/\/|\bwww\./i.test(w)) return { ok: false, error: "card: links are not allowed on a card" };
    if (w.includes("\\") || /^([/~]|[A-Za-z]:\/)/.test(w)) return { ok: false, error: "card: file paths are not allowed on a card" };
  }
  return { ok: true, card, text: encodeCard(card) };
}

/** The front centred on its own colour, so the edges do not show. */
export function pictureSvg(card: Card): string {
  const scale = PICTURE_H / CARD_H;
  const left = (PICTURE_W - CARD_W * scale) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${PICTURE_W}" height="${PICTURE_H}"><rect width="100%" height="100%" fill="${PAINT[card.look][0].ground}"/><g transform="translate(${left} 0) scale(${scale})">${drawSvg((ctx) => drawFront(ctx, card))}</g></svg>`;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Where a person or a frame goes: the site's page with the card after the "#" and, so that it
 *  copies the short link and not the long one, the short link too. */
export function cardTarget(card: Card, short: string, embed: boolean): string {
  return cardUrl(card, { short, page: embed ? CARD_EMBED : undefined });
}

/** The page behind a short link. Previewers read the tags and do not run the script; a person's
 *  browser goes on to the card. */
export function linkPage(card: Card, short: string, hasPicture: boolean): string {
  const title = card.rows.length ? `${card.model} on ${card.machine}` : `${card.model}: ${figure(card.tps)} tokens per second on ${card.machine}`;
  const about = `${spokenFront(card)}. ${spokenBack(card)}.`.replace(/\.\./g, ".");
  const picture = hasPicture ? `${short}.png` : GENERAL_PICTURE;
  const target = cardTarget(card, short, false);
  const og = (name: string, value: string) => `<meta property="og:${name}" content="${esc(value)}">`;
  const tw = (name: string, value: string) => `<meta name="twitter:${name}" content="${esc(value)}">`;
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${esc(title)} | Anvil</title>`,
    `<meta name="description" content="${esc(about)}">`,
    // People share these with each other; they are not pages for a search engine to list.
    '<meta name="robots" content="noindex">',
    og("type", "website"), og("site_name", "Anvil"), og("url", short), og("title", title), og("description", about),
    og("image", picture), og("image:width", String(PICTURE_W)), og("image:height", String(PICTURE_H)), og("image:alt", hasPicture ? spokenFront(card) : "An Anvil result card"),
    tw("card", "summary_large_image"), tw("title", title), tw("description", about), tw("image", picture),
    // JSON inside a script: "<" could close the tag.
    `<script>location.replace(${JSON.stringify(target).replace(/</g, "\\u003c")})</script>`,
    `</head><body><p><a href="${esc(target)}">Open the card</a></p></body></html>`,
  ].join("");
}

export const GONE_PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Card not found | Anvil</title></head><body><p>This card does not exist, or the person who made it deleted it.</p><p><a href="https://anvil.neorgon.com/">Anvil</a></p></body></html>';
