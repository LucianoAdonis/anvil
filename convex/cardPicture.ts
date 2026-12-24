// Draws a stored card's picture once, when its link is made, and keeps it in file storage.
import { initWasm, Resvg } from "@resvg/resvg-wasm";
// Convex compiles an imported .wasm file and hands over the module. Its bundler only takes a
// relative path here: a package name fails the deploy.
import renderer from "../node_modules/@resvg/resvg-wasm/index_bg.wasm";
import { v } from "convex/values";
import { decodeCard } from "../src/lib/card";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { pictureSvg } from "./cardPage";

let ready: Promise<void> | null = null;

export const draw = internalAction({
  args: { slug: v.string(), card: v.string() },
  handler: async (ctx, { slug, card: text }): Promise<void> => {
    const card = decodeCard(text);
    if (!card) return;
    const svg = pictureSvg(card);
    // A failed start is tried again for the next card, not remembered.
    ready ??= initWasm(renderer).catch((e) => {
      ready = null;
      throw e;
    });
    await ready;
    const image = new Resvg(svg, { font: { loadSystemFonts: false } }).render();
    const picture = await ctx.storage.store(new Blob([new Uint8Array(image.asPng())], { type: "image/png" }));
    await ctx.runMutation(internal.cards.setPicture, { slug, picture });
  },
});
