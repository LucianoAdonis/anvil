import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AVATAR, DEFAULT_HEADER, displayTitle, hardBreaks, headerControls, looksLikePath, modelLabel, resolveAvatars, textOn } from "./chatView";

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => { m.delete(k); },
    setItem: (k, v) => { m.set(k, String(v)); },
  };
}

describe("chat view helpers", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("never shows a model path as a chat title", () => {
    expect(looksLikePath("C:\\models\\unsloth\\Qwen3-8B-Q4_K_M.gguf")).toBe(true);
    expect(looksLikePath("lmstudio-community/Qwen3-8B-GGUF")).toBe(true);
    expect(looksLikePath("Compare llama.cpp and vLLM / SGLang")).toBe(false);
    expect(displayTitle("C:\\models\\unsloth\\Qwen3-8B-Q4_K_M.gguf")).toBe("Qwen3-8B-Q4_K_M");
    expect(displayTitle("/home/me/GLM-4.6-UD-Q2_K_XL-00001-of-00003.gguf")).toBe("GLM-4.6-UD-Q2_K_XL");
    expect(displayTitle("  Explain   KV cache ")).toBe("Explain KV cache");
    expect(displayTitle("   ")).toBe("New chat");
  });

  it("shortens model ids for labels", () => {
    expect(modelLabel("qwen3.6-35b-a3b")).toBe("qwen3.6-35b-a3b");
    expect(modelLabel("D:/ai/models/gemma-3-27b-it-Q4_K_M.gguf")).toBe("gemma-3-27b-it-Q4_K_M");
    expect(modelLabel(null)).toBe("");
  });

  it("keeps your line breaks, but not inside code or before lists", () => {
    expect(hardBreaks("one\ntwo")).toBe("one\\\ntwo");
    expect(hardBreaks("para\n\nnext")).toBe("para\n\nnext");
    expect(hardBreaks("```\na\nb\n```")).toBe("```\na\nb\n```");
    expect(hardBreaks("intro\n- a\n- b")).toBe("intro\n- a\n- b");
    expect(hardBreaks("| a |\n| - |")).toBe("| a |\n| - |");
  });

  it("uses a chat's own avatar side, else the app's", () => {
    const app = { user: { kind: "initials" as const, text: "LA", color: "#2f6690", image: "" }, assistant: DEFAULT_AVATAR };
    const chat = { user: DEFAULT_AVATAR, assistant: { kind: "emoji" as const, text: "🤖", color: "", image: "" } };
    expect(resolveAvatars(app, chat)).toEqual({ user: app.user, assistant: chat.assistant });
    expect(resolveAvatars(null, null)).toEqual({ user: DEFAULT_AVATAR, assistant: DEFAULT_AVATAR });
  });

  it("picks readable text on an avatar colour", () => {
    expect(textOn("#ffffff")).toBe("#15191e");
    expect(textOn("#234f70")).toBe("#ffffff");
    expect(textOn("nope")).toBe("#ffffff");
  });

  it("remembers which header controls are shown, ignoring junk", () => {
    vi.stubGlobal("localStorage", memoryStorage());
    expect(headerControls.get()).toEqual(DEFAULT_HEADER);
    headerControls.set({ ...DEFAULT_HEADER, engine: false });
    expect(headerControls.get().engine).toBe(false);
    localStorage.setItem("anvil.chat.header", "{\"model\":\"yes\",\"library\":false}");
    expect(headerControls.get()).toEqual({ ...DEFAULT_HEADER, library: false });
    localStorage.setItem("anvil.chat.header", "not json");
    expect(headerControls.get()).toEqual(DEFAULT_HEADER);
  });
});
