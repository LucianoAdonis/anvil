import { describe, it, expect } from "vitest";
import { GLOSSARY, glossaryEntry, searchGlossary } from "./glossary";
import { matchShortcut, NUMBERED_PAGES, SHORTCUTS } from "./shortcuts";
import { pickFirstModel, recommendEngine, summarizeMachine } from "./recommend";
import { NETWORK_CALLS, OUTSIDE_WRITES } from "./privacy";
import * as f from "../test/fixtures";
import type { EngineInstall, HardwareInfo, SuggestedEntry } from "./api";

const DASHES = /[\u2013\u2014]/;

describe("glossary", () => {
  it("has unique ids, known categories and related links that resolve", () => {
    const ids = GLOSSARY.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const e of GLOSSARY) {
      for (const r of e.related ?? []) expect(glossaryEntry(r), `${e.id} -> ${r}`).toBeDefined();
      expect(e.short.length).toBeLessThan(220);
    }
  });

  it("covers the terms newcomers ask about", () => {
    for (const id of ["engine", "gguf", "quantization", "context", "kv-cache", "vram", "offload", "moe", "tokens-per-second", "prefill-decode", "thinking", "parallel", "speculative", "embeddings"]) {
      expect(glossaryEntry(id), id).toBeDefined();
    }
  });

  it("finds an entry by its other names", () => {
    expect(searchGlossary("backend")[0].id).toBe("engine");
    expect(searchGlossary("Q4_K_M")[0].id).toBe("quantization");
    expect(searchGlossary("mixture of experts")[0].id).toBe("moe");
    expect(searchGlossary("")).toHaveLength(GLOSSARY.length);
    expect(searchGlossary("zzzz")).toHaveLength(0);
  });

  it("uses no em or en dashes in any copy", () => {
    const text = JSON.stringify([GLOSSARY, NETWORK_CALLS, OUTSIDE_WRITES, SHORTCUTS]);
    expect(DASHES.test(text)).toBe(false);
  });
});

describe("shortcuts", () => {
  const key = (k: string, mods: Partial<KeyboardEvent> = {}, target: EventTarget | null = null) =>
    matchShortcut({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target, ...mods } as KeyboardEvent);

  it("maps keys to actions", () => {
    expect(key("k", { ctrlKey: true })).toEqual({ type: "palette" });
    expect(key("K", { metaKey: true })).toEqual({ type: "palette" });
    expect(key("L", { ctrlKey: true, shiftKey: true })).toEqual({ type: "theme" });
    expect(key(",", { ctrlKey: true })).toEqual({ type: "page", page: "settings" });
    expect(key("1", { ctrlKey: true })).toEqual({ type: "page", page: NUMBERED_PAGES[0] });
    expect(key("9", { ctrlKey: true })).toEqual({ type: "page", page: NUMBERED_PAGES[8] });
    expect(key("F1")).toEqual({ type: "glossary" });
    expect(key("?", { shiftKey: true })).toEqual({ type: "shortcuts" });
    expect(key("a")).toBeNull();
  });

  it("ignores ? while typing", () => {
    const input = document.createElement("input");
    expect(key("?", { shiftKey: true }, input)).toBeNull();
    // Ctrl+K still works from a field.
    expect(key("k", { ctrlKey: true }, input)).toEqual({ type: "palette" });
  });
});

describe("first-run advice", () => {
  const noGpu: HardwareInfo = { ...f.hardware, gpus: [] };
  const lmInstalled = f.installed;
  const nothing: EngineInstall[] = f.installed.map((i) => ({ ...i, installation: { ...i.installation, installed: false, path: null } }));

  it("summarizes the machine in plain words", () => {
    const m = summarizeMachine(f.hardware);
    expect(m.gpuName).toMatch(/RTX 5090/);
    expect(Math.round(m.vramGb)).toBe(32);
    expect(m.verdict).toMatch(/27B to 35B/);
    expect(summarizeMachine(noGpu).verdict).toMatch(/CPU/);
    const mac = summarizeMachine({ ...f.hardware, ram_total_bytes: 64 * 1024 ** 3, gpus: [{ ...f.hardware.gpus[0], name: "Apple M4 Max", vendor: "apple", vram_total_mb: 0 }] });
    expect(mac.unified).toBe(true);
    expect(mac.vramGb).toBe(48);
  });

  it("keeps a running engine, then LM Studio when installed, then llama.cpp", () => {
    expect(recommendEngine(f.hardware, lmInstalled, f.engines)).toMatchObject({ kind: "lmstudio", running: true });
    expect(recommendEngine(f.hardware, lmInstalled, [])).toMatchObject({ kind: "lmstudio", present: true, running: false });
    const r = recommendEngine(noGpu, nothing, []);
    expect(r.kind).toBe("llamacpp");
    expect(r.reason).toMatch(/CPU build/);
  });

  it("picks the largest model that fits, else the closest", () => {
    const e = (id: string, bytes: number, fit: SuggestedEntry["fit"]): SuggestedEntry => ({ model: { ...f.suggested[0].model, id, bytes }, fit, downloaded: false });
    expect(pickFirstModel([e("a", 5, "fits"), e("b", 9, "fits"), e("c", 20, "too_big")])?.model.id).toBe("b");
    expect(pickFirstModel([e("big", 40, "too_big"), e("mid", 20, "offload"), e("t", 30, "tight")])?.model.id).toBe("t");
    expect(pickFirstModel([])).toBeNull();
  });
});
