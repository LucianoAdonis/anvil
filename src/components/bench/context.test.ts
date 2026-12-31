import { describe, it, expect } from "vitest";
import * as f from "../../test/fixtures";
import type { Suite } from "../../lib/api";
import { checkContext, loadContextFor, scenarioContext, suiteContext, tokensText } from "./context";

const quick: Suite = {
  id: "quick",
  name: "Quick",
  description: "",
  scenarios: [
    { id: "chat", description: "", prompt_tokens: 64, max_tokens: 256, concurrency: 1, repeats: 3 },
    { id: "prefill-4k", description: "", prompt_tokens: 4096, max_tokens: 128, concurrency: 1, repeats: 2 },
    { id: "parallel-2", description: "", prompt_tokens: 64, max_tokens: 256, concurrency: 2, repeats: 2 },
  ],
};

describe("suite context", () => {
  it("matches anvil-core's context_needed", () => {
    expect(scenarioContext(quick.scenarios[1])).toBe(Math.floor(((4096 + 128) * 11) / 10));
    expect(suiteContext(quick)).toBe(4646);
    expect(suiteContext({ ...quick, scenarios: [] })).toBe(0);
  });

  it("writes token counts briefly", () => {
    expect(tokensText(64)).toBe("64");
    expect(tokensText(4096)).toBe("4K");
    expect(tokensText(4608)).toBe("4608");
    expect(tokensText(4646)).toBe("4646");
    expect(tokensText(131072)).toBe("128K");
  });

  it("suggests a load context rounded up to 4K, at least 8K", () => {
    expect(loadContextFor(quick)).toBe(8192);
    expect(loadContextFor({ ...quick, scenarios: [{ ...quick.scenarios[1], prompt_tokens: 16384 }] })).toBe(20480);
    expect(loadContextFor(undefined)).toBe(8192);
  });

  it("distinguishes a 4.5K slot from the actual minimum for Quick", () => {
    for (const n of [4500, 4608, 4645, 4646, 8192]) {
      const model = { id: "qa", loaded: true, context_length: n, quantization: null, embedding: false };
      const check = checkContext(quick, model, "llamacpp");
      expect(check.short.length > 0).toBe(n < 4646);
      expect(tokensText(check.needed)).toBe("4646");
    }
  });

  it("flags scenarios that do not fit the loaded context", () => {
    const model = { id: "m", loaded: true, context_length: 4096, quantization: null, embedding: false };
    const c = checkContext(quick, model, "ollama");
    expect(c.loaded).toBe(4096);
    expect(c.short.map((s) => s.id)).toEqual(["prefill-4k"]);
    expect(c.splitNote).toBe(false);
    expect(checkContext(quick, { ...model, context_length: 65536 }, "llamacpp")).toMatchObject({ short: [], splitNote: true });
  });

  it("does not guess when the context is unknown or the model is not loaded", () => {
    const m = f.engines[0].models[1]; // listed, not loaded: context_length is its maximum
    expect(checkContext(quick, m, "lmstudio")).toMatchObject({ loaded: null, short: [] });
    expect(checkContext(quick, undefined, undefined).loaded).toBeNull();
  });
});
