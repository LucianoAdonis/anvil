// The embedded card: reads the card after the "#" and shows it, nothing else.
import { cardUrl, decodeCard, mountFlipCard, shortLinkIn } from "../card.js";

let view = null;

function show() {
  if (view) view.destroy();
  view = null;
  const card = decodeCard(location.hash);
  if (!card) {
    document.getElementById("hint").textContent = "This card link is incomplete.";
    return;
  }
  const url = shortLinkIn(location.hash) || cardUrl(card);
  document.getElementById("hint").textContent = "Tap the card to flip it.";
  document.getElementById("open").href = url;
  view = mountFlipCard(document.getElementById("card"), card, url);
}

window.addEventListener("hashchange", show);
show();
