// The flip card as a control: a button with a face on each side that turns when pressed. Plain
// DOM with inline styles, so the app (components/bench/CardDialog.tsx) and the web page
// (site/card/) use the same one without sharing a stylesheet.
import { spokenBack, spokenFront, type Card } from "./card";
import { CARD_H, CARD_W, loadCardFonts, paintFace } from "./cardFace";

export interface FlipCard {
  update(card: Card, url: string): void;
  flip(): void;
  destroy(): void;
}

export function mountFlipCard(host: HTMLElement, first: Card, firstUrl: string): FlipCard {
  let card = first;
  let url = firstUrl;
  let back = false;
  let alive = true;

  const button = document.createElement("button");
  button.type = "button";
  Object.assign(button.style, { display: "block", width: "100%", height: "auto", padding: "0", border: "0", background: "none", cursor: "pointer", perspective: "1600px", aspectRatio: `${CARD_W} / ${CARD_H}`, borderRadius: "8px", touchAction: "manipulation" });
  const turner = document.createElement("span");
  Object.assign(turner.style, { display: "block", position: "relative", width: "100%", height: "100%", transformStyle: "preserve-3d" });
  if (!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) turner.style.transition = "transform 620ms cubic-bezier(0.22, 1, 0.36, 1)";
  const faces = (["front", "back"] as const).map((face) => {
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    Object.assign(canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%", borderRadius: "8px", backfaceVisibility: "hidden", transform: face === "back" ? "rotateY(180deg)" : "rotateY(0deg)", boxShadow: "0 0 0 1px rgba(128, 128, 128, 0.35)" });
    canvas.style.setProperty("-webkit-backface-visibility", "hidden");
    turner.append(canvas);
    return { face, canvas };
  });
  button.append(turner);
  host.replaceChildren(button);

  const label = () => button.setAttribute("aria-label", `${back ? spokenBack(card) : spokenFront(card)}. Flip to the ${back ? "result" : "setup"}.`);
  const paint = () => {
    if (!alive) return;
    const width = host.clientWidth || CARD_W / 2;
    const scale = Math.min(3, (width * (window.devicePixelRatio || 1)) / CARD_W);
    for (const { face, canvas } of faces) paintFace(canvas, face, card, url, scale);
    label();
  };
  const flip = () => {
    back = !back;
    turner.style.transform = back ? "rotateY(180deg)" : "rotateY(0deg)";
    label();
  };
  button.addEventListener("click", flip);

  const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(paint);
  resize?.observe(host);
  paint();
  void loadCardFonts().then(paint);

  return {
    update(next, nextUrl) {
      card = next;
      url = nextUrl;
      paint();
    },
    flip,
    destroy() {
      alive = false;
      resize?.disconnect();
      host.replaceChildren();
    },
  };
}
