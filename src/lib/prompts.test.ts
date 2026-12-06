import { describe, expect, it } from "vitest";
import * as f from "../test/fixtures";
import {
  FIELDS,
  TEMPLATES,
  baseName,
  defaultValues,
  fieldOptions,
  profileToml,
  renderPrompt,
  resultText,
  sanitizePrompt,
  type LiveData,
} from "./prompts";

const live: LiveData = {
  engines: f.engines,
  library: f.library,
  profiles: [...f.profiles, { name: "big-llama", engine: "llamacpp", model: "C:/Users/me/Anvil/models/x/Big.gguf", context: 65536, parallel: 1, gpu_layers: 30, thinking: "off", extra: { "n-cpu-moe": 12 } }],
  results: [f.agentResult, ...f.results],
  hardware: f.hardware,
  storage: f.storageView,
  custom: f.promptLibrary.options,
};

const tpl = (id: string) => TEMPLATES.find((t) => t.id === id)!;

describe("prompt builder", () => {
  it("has the seven templates, each with known fields", () => {
    expect(TEMPLATES.map((t) => t.id)).toEqual(["troubleshoot-speed", "choose-model", "multi-agent", "explain-result", "plan-upgrade", "system-prompt", "review-config"]);
    for (const t of TEMPLATES) for (const fid of t.fields) expect(FIELDS[fid]).toBeDefined();
  });

  it("fills dropdowns from live data and custom options first", () => {
    const o = fieldOptions(live);
    expect(o.engine[0]).toMatchObject({ text: "LM Studio", group: "detected" });
    expect(o.engine.some((e) => e.text === "Ollama" && e.group === "built-in")).toBe(true);
    // Engine models, then library files; embeddings, mmproj and extra shards left out.
    expect(o.model.map((m) => m.label)).toEqual(["qwen3.6-35b-a3b (LM Studio)", "inkling-2-mini (LM Studio)", "local-coder (llama.cpp)", "Qwen3.6-UD-Q4_K_XL.gguf"]);
    expect(o.settings[0].text).toContain("context 32K per slot x 4 slots (128K total)");
    expect(o.hardware[0].text).toContain("NVIDIA GeForce RTX 5090 (32 GB VRAM");
    expect(o.storage.length).toBe(f.storageView.drives.length);
    expect(o.goal[0]).toMatchObject({ text: "review pull requests overnight with 4 agents", group: "custom" });
    expect(o.goal.some((g) => g.group === "built-in")).toBe(true);
    expect(o.results[0].label).toContain("2026-11-28");
  });

  it("renders a prompt with the opening sentence, setup and the request", () => {
    const o = fieldOptions(live);
    const t = tpl("multi-agent");
    const v = defaultValues(t, o);
    const md = renderPrompt(t, { ...v, goal: "custom:review pull requests overnight with 4 agents", notes: "Agents run overnight." }, o);
    expect(md.startsWith("# Tune settings for multiple agents\n")).toBe(true);
    expect(md).toContain("I'm running **qwen3.6-35b-a3b** in **LM Studio** with 32K context x 4 slots, thinking off on an NVIDIA GeForce RTX 5090 with 32 GB of VRAM and 128 GB of RAM.");
    expect(md).toContain("My goal is: review pull requests overnight with 4 agents.");
    expect(md).toContain("## My setup");
    expect(md).toContain("| agents | total tok/s |");
    expect(md).toContain("## What was measured on the Anvil author's PC (RTX 5090)");
    expect(md).toContain("## Notes\n\nAgents run overnight.");
    expect(md).toContain("## What I need");
    expect(md).not.toContain("\u2014");
  });

  it("leaves out fields the template does not use and empty ones", () => {
    const o = fieldOptions(live);
    const t = tpl("explain-result");
    const md = renderPrompt(t, { results: o.results[1].id, goal: o.goal[0].id }, o);
    expect(md).not.toContain("## Goal");
    expect(md).not.toContain("## My setup");
    expect(md).toContain("| chat | 1 | 64 | 0.08 s | 900 | 212 | 205 | 0 |");
    expect(md).not.toContain("## What was measured");
  });

  it("never carries paths under the user folder, endpoints or the install id", () => {
    const o = fieldOptions(live);
    const t = tpl("review-config");
    const md = renderPrompt(
      t,
      { settings: "profile:big-llama", config: profileToml(live.profiles![1]) + '\nmodel_path = "C:\\\\Users\\\\Lucia\\\\m.gguf"', notes: "install 7c1e2f9a-aaaa key sk-abcdefghijklmnop1234 at /home/lucia/x" },
      o,
      { secrets: ["7c1e2f9a-aaaa"] },
    );
    expect(md).toContain('model = "Big.gguf"');
    expect(md).toContain("--n-cpu-moe 12");
    expect(md).not.toMatch(/Users[\\/]+(me|Lucia)/i);
    expect(md).not.toContain("loopback");
    expect(md).not.toContain("7c1e2f9a-aaaa");
    expect(md).toContain("install [redacted]");
    expect(md).toContain("[redacted key]");
    expect(md).toContain("at ~/x");
  });

  it("sanitizes paths, keys and tokens", () => {
    expect(sanitizePrompt("C:\\Users\\bob\\a and c:/users/ann/b and C:/Users/Public/c")).toBe("~\\a and ~/b and C:/Users/Public/c");
    expect(sanitizePrompt("/Users/carol/m /home/dan/n x/home/e")).toBe("~/m ~/n x/home/e");
    expect(sanitizePrompt("Authorization: Bearer abcdefghijklmnop hf_ABCDEFGHIJKLMNOPQR")).toBe("Authorization: Bearer [redacted token] [redacted key]");
    expect(sanitizePrompt("task-runner sk-1")).toBe("task-runner sk-1");
  });

  it("describes results without the endpoint", () => {
    const text = resultText(f.agentResult);
    expect(text).toContain("thinking off requested, off observed");
    expect(text).toContain("| 4 | 320 | 2.10 s | 7.90 s | 1.30 | 1 | 88.0% |");
    expect(text).not.toContain(f.agentResult.endpoint);
  });

  it("shortens paths to file names", () => {
    expect(baseName("C:\\a\\b\\m.gguf")).toBe("m.gguf");
    expect(baseName("qwen3:8b")).toBe("qwen3:8b");
  });
});
