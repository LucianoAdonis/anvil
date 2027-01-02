import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import review from "../../docs/licensing/model-icons.md?raw";
import catalog from "../../data/models.json";
import ModelIcon from "./ModelIcon";

describe("offline model artwork", () => {
  it("draws a distinct Anvil mark for each family in the real catalog", () => {
    const marks = new Map<string, string>();
    const { container, rerender } = render(<ModelIcon name="" />);
    for (const model of [...catalog.models, ...catalog.frontier]) {
      rerender(<ModelIcon name={model.name} size={20} />);
      const svg = container.querySelector("svg")!;
      const family = svg.dataset.family!;
      if ("family" in model) expect(family, model.name).toBe(model.family.toLowerCase());
      expect(family, model.name).not.toBe("unknown");
      expect(svg).toHaveAttribute("aria-hidden", "true");
      expect(svg.querySelector("image, use, script, style, foreignObject, [href]")).toBeNull();
      expect(svg.innerHTML).not.toMatch(/https?:|data:|url\((?!#)/i);

      // Different colors or gradient IDs alone must not count as distinct shapes.
      const shape = [...svg.querySelectorAll("path")].map(p => p.getAttribute("d")).join(" ");
      expect(shape).toBeTruthy();
      if (marks.has(family)) expect(shape).toBe(marks.get(family));
      marks.set(family, shape);
    }
    expect(new Set(marks.values()).size).toBe(marks.size);
    // Every recognized family needs a review row with a source link.
    const reviewed = [...review.matchAll(/^\|\s*([A-Za-z][\w-]*)\s*\|[^|\n]*https:\/\//gm)]
      .map(([, name]) => name.toLowerCase());
    expect(reviewed.sort()).toEqual([...marks.keys()].sort());
  });

  it("keeps gradient references local to each instance at different sizes", () => {
    const { container } = render(<>
      <ModelIcon name="Gemini" size={20} />
      <ModelIcon name="Gemini" size={38} />
    </>);
    const ids = [...container.querySelectorAll("svg")].map((svg, i) => {
      const size = [20, 38][i].toString();
      expect(svg).toHaveAttribute("width", size);
      expect(svg).toHaveAttribute("height", size);
      const id = svg.querySelector("linearGradient")!.id;
      expect(id).toBeTruthy();
      expect(svg.querySelector("path")).toHaveAttribute("fill", "url(#" + id + ")");
      return id;
    });
    expect(new Set(ids).size).toBe(2);
  });

  it.each([
    ["unsloth/Qwen3.6-35B-A3B-GGUF", "qwen"],
    ["mlx-community/gemma-4-e4b-it-4bit", "gemma"],
    ["DeepSeek-R1-Distill-Qwen-7B-Q4_K_M.gguf", "deepseek"],
    ["Meta-Llama-3.1-8B-Instruct", "llama"],
    ["LFM2.5-1.2B-Instruct-Q4_K_M.gguf", "lfm"],
    ["GPT_OSS_20b", "gpt-oss"],
    ["Mixtral-8x7B", "mistral"],
    ["Qwen/not-a-known-model", "unknown"],
    ["philosophy-4", "unknown"],
    ["llamafile", "unknown"],
    ["__proto__", "unknown"],
  ])("recognizes %s without treating publishers as names", (name, family) => {
    const { container } = render(<ModelIcon name={name} />);
    expect(container.querySelector("svg")).toHaveAttribute("data-family", family);
  });

  it("prefers catalog metadata, then the filename, then the repository, without rendering the path", () => {
    const { container, rerender } = render(<ModelIcon family="Llama" name="Qwen" />);
    expect(container.querySelector("svg")).toHaveAttribute("data-family", "llama");
    rerender(<ModelIcon name="my.gguf" repo="org/Phi-4-mini" />);
    expect(container.querySelector("svg")).toHaveAttribute("data-family", "phi");
    rerender(<ModelIcon name="D:\\private\\Gemma\\Qwen3.gguf" repo="org/Phi-4" />);
    expect(container.querySelector("svg")).toHaveAttribute("data-family", "qwen");
    expect(container.innerHTML).not.toContain("private");
  });
});
