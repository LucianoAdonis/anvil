import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { Markdown } from "../components/chat/Markdown";
import { richCopy, writeRich } from "./richCopy";

const copy = (...replies: string[]) => richCopy(render(<div>{replies.map((r, i) => <Markdown key={i} text={r} />)}</div>).container)!;

describe("copying a reply", () => {
  it("keeps headings, lists, links and tables, and nothing of Anvil's", () => {
    const { html, text } = copy("# Plan\n\nA **bold** and\n`code` line\nwith [the site](https://a.example/x).\n\n1. One\n   - inner\n2. Two\n\n| Item | Price |\n|---|--:|\n| Tea | $ 3 |\n\n- [x] done\n- [ ] later");
    expect(html).toContain("<h1>Plan</h1>");
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<a href="https://a.example/x">the site</a>');
    expect(html).toMatch(/<ol>\s*<li>One\s*<ul>\s*<li>inner<\/li>/);
    expect(html).toContain('<td align="right">$ 3</td>');
    expect(html).not.toMatch(/class=|<svg|<button|<input|<div/);
    expect(text).toBe("Plan\n\nA bold and code line with the site (https://a.example/x).\n\n1. One\n   - inner\n2. Two\n\nItem\tPrice\nTea\t$ 3\n\n- ☑ done\n- ☐ later");
  });

  it("copies code as code, without its header", () => {
    const { html, text } = copy("Run:\n\n```sh\nif a < b\n  echo \"hi\"\n```\n\n> Mind\n> this\n\n---\n\nEnd");
    expect(html).toContain("<pre><code>if a &lt; b\n  echo &quot;hi&quot;\n</code></pre>");
    expect(text).toBe("Run:\n\nif a < b\n  echo \"hi\"\n\n> Mind this\n\n---\n\nEnd");
  });

  it("takes every bubble of a reply, and lets no script link or markup through", () => {
    const { html, text } = copy("First, see https://a.example", "<img src=x onerror=alert(1)> [x](javascript:alert(1))");
    expect(text).toBe("First, see https://a.example\n\n<img src=x onerror=alert(1)> x");
    expect(html).toContain("&lt;img");
    expect(html).not.toMatch(/<img|href="javascript/);
    expect(richCopy(document.createElement("div"))).toBeNull();
  });

  describe("on the clipboard", () => {
    afterEach(() => { vi.unstubAllGlobals(); });
    it("falls back to the text where HTML cannot be written", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("ClipboardItem", class { constructor(public items: unknown) {} });
      const write = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { clipboard: { write, writeText } });
      await writeRich({ html: "<p>a</p>", text: "a" });
      expect(Object.keys(write.mock.calls[0][0][0].items)).toEqual(["text/html", "text/plain"]);
      expect(writeText).not.toHaveBeenCalled();
      write.mockRejectedValue(new Error("no"));
      await writeRich({ html: "<p>a</p>", text: "a" });
      expect(writeText).toHaveBeenCalledWith("a");
    });
  });
});
