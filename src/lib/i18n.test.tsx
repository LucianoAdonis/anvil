import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ES } from "./es";
import { ES_DATA } from "./esData";
import { ES_GLOSSARY } from "./esGlossary";
import { GLOSSARY, glossaryEntry, searchGlossary } from "./glossary";
import { getLang, initLang, parseLangChoice, resolveLang, rich, setLang, t } from "./i18n";
import { fromData } from "./fromData";
import { displayTitle } from "./chatView";
import { locale } from "./format";

/** Every text the source passes to t(), rich() or msg(). */
function used(): Set<string> {
  const out = new Set<string>();
  const walk = (dir: string) => {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, f.name);
      if (f.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(f.name) && !/\.test\.|^i18n\.ts$|^es(Data)?\.ts$/.test(f.name)) {
        for (const m of readFileSync(path, "utf8").matchAll(/(?<![\w.])(?:t|rich|msg)\(\s*("(?:[^"\\]|\\.)*")/g)) out.add(JSON.parse(m[1]));
      }
    }
  };
  walk("src");
  return out;
}

/** Shown through t() but written somewhere else: the first models' summaries (Rust), and values. */
const FROM_DATA = [
  ...[...readFileSync("crates/anvil-core/src/library/catalog.rs", "utf8").matchAll(/"([A-Z][^"\n]{40,}\.)"/g)].map((m) => m[1]),
  ...[...readFileSync("crates/anvil-core/src/chat_presets.rs", "utf8").matchAll(/builtin\("\w+", "([^"]+)", "([^"]+)"/g)].flatMap((m) => [m[1], m[2]]),
  // Engine cards: what each engine is, how to connect it and why it suits this PC.
  ...[/(?:tagline: |"#[0-9a-f]{6}",\s*)"([^"]+)"/g, /"(Detect and connect[^"]+)"/g, /=> \(\d+, "([^"]+)"/g]
    .flatMap((re) => [...readFileSync("crates/anvil-core/src/engines/catalog.rs", "utf8").split("#[cfg(test)]")[0].matchAll(re)].map((m) => m[1])),
  "Official CUDA build for your NVIDIA GPU.",
  ...JSON.parse(readFileSync("data/builds.json", "utf8")).tiers.flatMap((x: { name: string; summary: string }) => [x.name, x.summary]),
  JSON.parse(readFileSync("data/builds.json", "utf8")).note,
  ...JSON.parse(readFileSync("data/specialized.json", "utf8")).categories.flatMap((x: { label: string; description: string }) => [x.label, x.description]),
  "valid", "noisy", "invalid", "on", "off", "default", "not recorded", "mixed", "high", "medium", "low", "unknown", "none", "local", "internet", "cloud",
];

const values = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();

beforeEach(() => localStorage.clear());
afterEach(async () => {
  vi.restoreAllMocks();
  await setLang("en");
});

describe("the Spanish dictionary", () => {
  const texts = [...used(), ...FROM_DATA];
  it("has every text the app shows through t()", () => {
    expect(texts.length).toBeGreaterThan(700);
    expect(texts.filter((s) => !(s in ES))).toEqual([]);
  });
  it("has nothing the app no longer uses", () => {
    const known = new Set(texts);
    expect(Object.keys(ES).filter((s) => !known.has(s))).toEqual([]);
  });
  it("keeps every {value}, and has no empty text or em dash", () => {
    expect(Object.entries(ES).filter(([en, es]) => values(en).join() !== values(es).join())).toEqual([]);
    expect(Object.values(ES).filter((s) => !s.trim() || s.includes("\u2014"))).toEqual([]);
  });
});

describe("the Spanish for the Rust side and the bundled data", () => {
  // The same shape on both sides: values become {}, and a plural written as "slot{}" becomes both.
  const shape = (s: string) => s.replace(/\{[\w.:]*\}/g, "{}").replace(/\\"/g, "\"");
  const rust = ["advisor", "preflight", "defaults", "bench/suite", "optimize", "integrations", "presets", "storage/advice", "storage/topology", "tools/skills", "bench/report", "source_folder"].map((f) =>
    readFileSync(`crates/anvil-core/src/${f}.rs`, "utf8").replace(/\r/g, "").split("#[cfg(test)]")[0].replace(/\\\n\s*/g, "")).join("\n");
  const source = shape(rust + readFileSync("data/tools.json", "utf8") + readFileSync("data/simulator.json", "utf8"));
  // Sentences that Rust puts together from two texts, as they come out.
  const joined = [
    ...["likely on CPU lanes", "likely behind the chipset", "attachment unknown"].map((x) => ["for the library: {}", `for the library: {}, ${x}, {} free.`, x]),
    ...[", measured", ", expected; run a read test to measure"].map((x) => ["read{}).", `read${x}).`, x]),
    ["single link{}, shared", "single link ({}), shared", " ({})"], ["single link{}, shared", "single link, shared", ""],
    ["ways{}", "ways ({} each)", " ({} each)"],
  ].map(([piece, whole, part]) => (source.includes(piece) && source.includes(part) ? source.replaceAll(piece, whole) : "")).join("");
  const all = source + joined + source.replace(/([a-z])\{\}(?=[ .])/g, "$1") + source.replace(/([a-z])\{\}(?=[ .])/g, "$1s");
  it("only has sentences that are still in their source", () => {
    expect(Object.keys(ES_DATA).filter((s) => !all.includes(shape(s)))).toEqual([]);
  });
  it("keeps every value, and has no empty text or em dash", () => {
    expect(Object.entries(ES_DATA).filter(([en, es]) => values(en).join() !== values(es).join() || !es.trim() || es.includes("\u2014"))).toEqual([]);
  });
  it("puts a built sentence in Spanish, and leaves an unknown one in English", async () => {
    await setLang("es");
    expect(fromData("Big-Q8_0 needs about 46 GB; the GPU has 32 GB. The rest runs from RAM. 2 memory slots free."))
      .toBe("Big-Q8_0 necesita unos 46 GB; la GPU tiene 32 GB. El resto corre desde la RAM. 2 ranuras de memoria libres.");
    expect(fromData("4 slots: more output in total, but each turn is slower and the context is split 4 ways (32K each); no GPU layers: runs on the CPU, much slower."))
      .toBe("4 slots: más texto en total, pero cada turno es más lento y el contexto se reparte en 4 (32K cada uno); sin capas en GPU: corre en la CPU, mucho más lento.");
    expect(fromData("Something the app does not know.")).toBe("Something the app does not know.");
  });
});

describe("the Spanish glossary", () => {
  it("has every entry, paragraph by paragraph", () => {
    const shape = (id: string, e?: { body: string[]; example?: string }) => [id, e?.body.length, !!e?.example];
    expect(GLOSSARY.map((e) => shape(e.id, ES_GLOSSARY[e.id]))).toEqual(GLOSSARY.map((e) => shape(e.id, e)));
    expect(Object.keys(ES_GLOSSARY)).toHaveLength(GLOSSARY.length);
  });
});

describe("choosing the language", () => {
  it("follows the computer until someone picks one", () => {
    expect(resolveLang("system", ["es-CL", "en"])).toBe("es");
    expect(resolveLang("system", ["fr-FR", "es-ES"])).toBe("es");
    expect(resolveLang("system", ["de-DE"])).toBe("en");
    expect(resolveLang("en", ["es-CL"])).toBe("en");
    expect(parseLangChoice("xx")).toBe("system");
  });
  it("is kept for the next start", async () => {
    await setLang("es");
    expect(document.documentElement.lang).toBe("es");
    await setLang("en");
    localStorage.setItem("anvil.language", "es");
    await initLang();
    expect(getLang()).toBe("es");
  });
});

describe("texts in Spanish", () => {
  beforeEach(() => setLang("es"));
  it("puts values in, and shows English when there is no translation", () => {
    expect(t("Download {name} ({model})", { name: "Qwen", model: "5.3 GiB" })).toBe("Descargar Qwen (5.3 GiB)");
    expect(t("Not translated: {x}", { x: 1 })).toBe("Not translated: 1");
  });
  it("tells two uses of one English word apart", async () => {
    expect([t("Run"), t("Run##noun")]).toEqual(["Ejecutar", "Ejecución"]);
    await setLang("en");
    expect(t("Run##noun")).toBe("Run");
  });
  it("keeps elements in their place", () => {
    render(<p>{rich("{enter} to send", { enter: <kbd>Enter</kbd> })}</p>);
    expect(screen.getByText("Enter").tagName).toBe("KBD");
    expect(screen.getByText("Enter").parentElement).toHaveTextContent("Enter para enviar");
  });
  it("finds a glossary term by its Spanish and its English name", () => {
    expect(glossaryEntry("engine")?.term).toBe("Motor");
    expect(searchGlossary("motor")[0].id).toBe("engine");
    expect(searchGlossary("engine")[0].id).toBe("engine");
    expect(GLOSSARY[0].term).toBe("Engine");
  });
  it("names an untitled chat, which is saved as New chat in every language", () => {
    expect(displayTitle("New chat")).toBe("Chat nuevo");
  });
  it("writes numbers and dates the Spanish way unless the system says which country", () => {
    vi.spyOn(navigator, "language", "get").mockReturnValue("en-US");
    expect(locale()).toBe("es");
    vi.spyOn(navigator, "language", "get").mockReturnValue("es-CL");
    expect(locale()).toBe("es-CL");
  });
});
