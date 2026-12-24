import { describe, expect, it } from "vitest";
import { cardUrl, CARD_PAGE, contextText, decodeCard, embedCode, encodeCard, markdownCode, shortLinkIn, figure, LIMIT, memoryText, secondsText, spokenBack, spokenFront, type Card } from "./card";
import { cardFileName, PAINT, tickLayout } from "./cardFace";

const card: Card = {
  model: "Qwen3.6-35B-A3B", quant: "UD-Q4_K_XL", tps: 212.4, ttft: 0.08, prefill: 900, context: 32768,
  engine: "LM Studio 0.3.31", suite: "quick", thinking: "off", noisy: false, day: "2026-11-28",
  machine: "RTX 5090", vramGb: 32, ramGb: 128, unified: false, cpu: "Ryzen 9 9950X3D", os: "Windows", owner: "L & co",
  since: null, rows: [], layout: "bars", look: "graphite", ticks: true,
};

describe("card links", () => {
  it("carry the whole card after the #, and read back the same", () => {
    const url = cardUrl(card);
    expect(url.startsWith(`${CARD_PAGE}#m=`)).toBe(true);
    expect(decodeCard(new URL(url).hash)).toEqual(card);
  });

  it("keeps slots and power coverage together, even at zero watts", () => {
    const sampled = { ...card, slots: 2, power: { meanW: 250, seconds: 3, partial: true } };
    expect(decodeCard(encodeCard(sampled))).toEqual(sampled);
    expect(spokenFront(sampled)).toContain("250 W GPU average");
    expect(spokenBack(sampled)).toContain("2 slots, 250 W GPU average, estimated 0.208 Wh over 3.0 s sampled (gaps excluded)");
    const zero = { ...sampled, power: { meanW: 0, seconds: 1, partial: false } };
    expect(decodeCard(encodeCard(zero))).toEqual(zero);
    expect(encodeCard(card)).not.toContain("run=");
  });

  it("does not present partial or out-of-range metadata as measurements", () => {
    for (const value of ["-1,-1,2,0", "1.1,1,0,0", "x,1,2", "0,NaN,5,1", "999999,44,1e99,1"]) {
      expect(decodeCard(encodeCard(card) + "&run=" + value)).toEqual(card);
    }
  });

  it("read back a card with nothing optional", () => {
    const bare: Card = { ...card, quant: null, ttft: null, prefill: null, context: null, cpu: null, vramGb: null, unified: true, noisy: true, owner: null };
    expect(decodeCard(encodeCard(bare))).toEqual(bare);
  });

  it("refuse links with a required part missing or nonsense in it", () => {
    const change = (k: string, v: string | null) => {
      const p = new URLSearchParams(encodeCard(card));
      if (v == null) p.delete(k);
      else p.set(k, v);
      return decodeCard(p.toString());
    };
    for (const k of ["m", "t", "e", "g", "d"]) expect(change(k, null), k).toBeNull();
    for (const t of ["0", "-3", "NaN", "Infinity", "1e9", "999999999", "12px"]) expect(change("t", t), t).toBeNull();
    for (const d of ["2026-02-31", "yesterday"]) expect(change("d", d), d).toBeNull();
    expect(decodeCard("")).toBeNull();
    expect(decodeCard("#%E0%A4%A")).toBeNull();
  });

  it("bound the text and drop characters that could hide or reorder it", () => {
    const p = new URLSearchParams(encodeCard(card));
    p.set("m", `a\u202Eb\u0000\n${"x".repeat(500)}`);
    p.set("th", "<b>");
    const read = decodeCard(p.toString())!;
    expect(read.model.startsWith("abx")).toBe(true);
    expect(read.model).toHaveLength(LIMIT.model);
    expect(read.thinking).toBe("default");
  });
});

const race: Card = {
  ...card, model: "DeepSeek V4.1 Flash", quant: null, engine: "3 results", ttft: null, prefill: null, context: null, tps: 80, suite: "quick and standard suites", since: "2026-12-21", day: "2026-12-22", layout: "list", look: "steel", ticks: false,
  rows: [{ label: "Basalt", detail: "0.9.0, IQ1_M", tps: 80, noisy: false }, { label: "Magnitude", detail: null, tps: 41.5, noisy: false }, { label: "llama.cpp", detail: "b13525", tps: 18.9, noisy: true }],
};

describe("cards of several results", () => {
  it("travel in the link with their lines, layout and colours", () => {
    expect(decodeCard(encodeCard(race))).toEqual(race);
  });

  it("still open links made before cards had several results", () => {
    const old = "m=Qwen3.5-9B&t=17&e=LM+Studio&s=quick&th=off&d=2026-12-01&g=Apple+M4&r=24&u=1&o=macOS";
    expect(decodeCard(old)).toMatchObject({ model: "Qwen3.5-9B", rows: [], look: "graphite", ticks: true, ramGb: 24 });
  });

  it("refuse a damaged line instead of dropping it, and more lines than fit", () => {
    const broken = new URLSearchParams(encodeCard(race));
    broken.append("i", "fast||Ollama|");
    expect(decodeCard(broken.toString())).toBeNull();
    const many = new URLSearchParams(encodeCard(race));
    for (let i = 0; i < 3; i++) many.append("i", "5||Ollama|");
    expect(decodeCard(many.toString())).toBeNull();
  });

  it("keep a separator typed into a name from breaking the line", () => {
    const odd = { ...race, rows: [{ ...race.rows[0], label: "A|B" }, race.rows[1]] };
    expect(decodeCard(encodeCard(odd))?.rows[0]).toEqual({ ...race.rows[0], label: "A/B" });
  });

  it("say every line, the shared conditions and the days", () => {
    expect(spokenFront(race)).toBe("DeepSeek V4.1 Flash on RTX 5090: Basalt (0.9.0, IQ1_M) 80; Magnitude 42; llama.cpp (b13525) 18.9, noisy run. Tokens per second, one request at a time, thinking off");
    expect(spokenBack(race)).toContain("Quick and standard suites, 21 Dec to 22 Dec 2026");
  });
});

describe("card colours", () => {
  const light = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  it("keep all text at 4.5:1 or better", () => {
    for (const [look, faces] of Object.entries(PAINT)) {
      for (const p of faces) {
        for (const c of [p.ink, p.second]) {
          const [a, b] = [light(c), light(p.ground)].sort((x, y) => y - x);
          expect((a + 0.05) / (b + 0.05), `${look} ${c}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});

describe("card figures", () => {
  it("print like people quote them", () => {
    expect([figure(212.4), figure(17.04), figure(8.26), figure(1480)]).toEqual(["212", "17", "8.3", "1,480"]);
    expect([secondsText(0.08), secondsText(0.999), secondsText(2.34), secondsText(31.4)]).toEqual(["80 ms", "1.0 s", "2.3 s", "31 s"]);
    expect([contextText(32768), contextText(1048576), contextText(512)]).toEqual(["32K", "1M", "512"]);
    expect(memoryText(card)).toBe("32 GiB VRAM");
    expect(memoryText({ ...card, unified: true, ramGb: 24 })).toBe("24 GiB unified memory");
  });

  it("are read out for each side", () => {
    expect(spokenFront(card)).toContain("212 tokens per second");
    expect(spokenBack(card)).toBe("L & co's setup: RTX 5090, 32 GiB VRAM, Ryzen 9 9950X3D, 128 GiB RAM, Windows, Slots unknown, Quick suite, one request at a time, thinking off, 28 Nov 2026");
  });

  it("draw one tick per token, up to four full rows", () => {
    expect(tickLayout(17.04)).toEqual({ rows: 1, perRow: 17, total: 17 });
    expect(tickLayout(212.4)).toEqual({ rows: 2, perRow: 106, total: 212 });
    expect(tickLayout(5000)).toEqual({ rows: 4, perRow: 160, total: 640 });
    expect(tickLayout(0.3).total).toBe(1);
  });

  it("carry their short link, and only one from the community server", () => {
    const short = "https://quiet-owl-1.convex.site/c/AbCdEfGh23";
    const long = cardUrl(card, { short });
    expect(shortLinkIn(new URL(long).hash)).toBe(short);
    expect(decodeCard(new URL(long).hash)).toEqual(card);
    for (const at of ["", "https://bad.example/c/AbCdEfGh23", "https://quiet-owl-1.convex.site.bad.example/c/AbCdEfGh23", "javascript:alert(1)"]) {
      expect(shortLinkIn(`#at=${encodeURIComponent(at)}`)).toBeNull();
    }
  });

  it("come as code for a page and for Markdown", () => {
    const short = "https://quiet-owl-1.convex.site/c/AbCdEfGh23";
    expect(embedCode(short, '"><b>')).toContain(`src="${short}/embed" title="&#34;&#62;&#60;b&#62;"`);
    expect(markdownCode(short, "My [race]")).toBe(`[![My \\[race\\]](${short}.png)](${short})`);
  });

  it("name the picture after the model and the machine", () => {
    expect(cardFileName(card)).toBe("anvil-card-qwen3.6-35b-a3b-rtx-5090.png");
    expect(cardFileName({ ...card, model: "../..", machine: "模型" })).toBe("anvil-card.png");
  });
});
