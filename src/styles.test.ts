import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

describe("styles.css", () => {
  it("stops looping animations under reduced motion instead of running them at 1ms", () => {
    const block = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce) {\n"));
    expect(block).toMatch(/animation-iteration-count:\s*1\s*!important/);
    expect(block).toMatch(/\.dot\.busy[^{]*\{\s*animation:\s*none/);
  });

  it("gives keyboard focus in menus and the palette a ring, not only a tint", () => {
    expect(css).toMatch(/\.menu-item:focus-visible\s*\{\s*box-shadow:\s*inset 0 0 0 2px var\(--focus\)/);
    expect(css).toMatch(/\.palette-item\[aria-selected="true"\]\s*\{[^}]*box-shadow/);
  });
});
