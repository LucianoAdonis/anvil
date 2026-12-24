// The shared card page: reads the card after the "#", shows it, and offers to pass it on.
import { cardFileName, cardPng, cardUrl, decodeCard, mountFlipCard, shortLinkIn } from "./card.js";
import { initChrome } from "../simulator/chrome.js";

// Shown when someone opens the page without a card: our own MacBook Air run from the home page.
const SAMPLE = "m=Qwen3.5-9B&t=17&e=LM+Studio&s=quick&th=off&d=2026-12-01&g=Apple+M4&r=24&u=1&o=macOS";

const $ = (id) => document.getElementById(id);
const status = (text) => { $("card-status").textContent = text; };
let card = null;
// What the page passes on: the short link when the card came through one.
let link = "";
let view = null;
let back = false;

function side() {
  $("card-side").textContent = back ? "result again" : "setup behind it";
}

function show() {
  const asked = location.hash.length > 1;
  const read = asked ? decodeCard(location.hash) : null;
  card = read || decodeCard(SAMPLE);
  link = (read && shortLinkIn(location.hash)) || cardUrl(card);
  $("card-problem").hidden = !asked || !!read;
  $("card-problem").textContent = asked && !read ? "This card link is incomplete, so part of it may have been cut off when it was sent. Ask for it again. Below is an example card." : "";
  $("card-source").hidden = !read;
  $("card-power").hidden = !card.power && !card.rows.some((row) => row.power);
  $("card-power").textContent = "Watts average the sampled intervals on one GPU across all workloads. Watt-hours estimate energy over those intervals. CPU and other components are excluded.";
  $("card-title").textContent = !read ? "An example card" : card.owner ? `What ${card.owner}'s computer can run` : "What this computer can run";
  status("");
  if (view) view.destroy();
  back = false;
  side();
  view = mountFlipCard($("card"), card, link);
}

$("card").addEventListener("click", () => { back = !back; side(); });

const touch = window.matchMedia("(pointer: coarse)").matches;
const canShare = touch && typeof navigator.share === "function";
if (canShare) $("card-share").textContent = "Share this card";
$("card-share").addEventListener("click", async () => {
  const url = link;
  try {
    if (canShare) await navigator.share({ title: `${card.model} on ${card.machine}`, url });
    else {
      await navigator.clipboard.writeText(url);
      status("Link copied.");
    }
  } catch (e) {
    if (e?.name !== "AbortError") status("The link could not be copied. Copy it from the address bar.");
  }
});

$("card-save").addEventListener("click", async () => {
  try {
    const url = URL.createObjectURL(await cardPng(card, link));
    const a = document.createElement("a");
    a.href = url;
    a.download = cardFileName(card);
    a.click();
    // Safari reads the file after the click returns.
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    status("Image saved, both sides in one picture.");
  } catch {
    status("The image could not be made in this browser.");
  }
});

window.addEventListener("hashchange", show);
initChrome();
show();
