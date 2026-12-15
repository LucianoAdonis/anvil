import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AutoNumber, GpuLayers, Profile } from "../../lib/api";
import { AutoNumberField, GpuLayersField, PerformanceFields, engineTakes, typedValues } from "./TypedFields";

const base: Profile = {
  name: "p", engine: "llamacpp", model: "C:/models/q.gguf",
  context: "auto", parallel: "auto", gpu_layers: "auto", kv_cache: null, flash_attention: null, thinking: "off", port: null, temperature: null,
};

function group(title: string): HTMLDetailsElement {
  return screen.getByText(title).closest("details") as HTMLDetailsElement;
}

describe("typed profile fields", () => {
  it("keeps every group shut for a profile with none set, unless the user is an expert", () => {
    const { unmount } = render(<PerformanceFields profile={base} onChange={() => {}} isExpert={false} />);
    for (const title of ["Memory", "Speed", "Multi-GPU", "Speculative"]) expect(group(title).open).toBe(false);
    unmount();
    render(<PerformanceFields profile={base} onChange={() => {}} isExpert />);
    for (const title of ["Memory", "Speed", "Multi-GPU", "Speculative"]) expect(group(title).open).toBe(true);
  });

  it("opens the group of a field that has a value and counts what is set", () => {
    render(<PerformanceFields profile={{ ...base, batch: 4096, ubatch: 4096 }} onChange={() => {}} isExpert={false} />);
    expect(group("Speed").open).toBe(true);
    expect(screen.getByText("2 set")).toBeInTheDocument();
    expect(group("Memory").open).toBe(false);
  });

  it("marks the fields an engine cannot take from Anvil as not applied", () => {
    const { unmount } = render(<PerformanceFields profile={base} onChange={() => {}} isExpert />);
    expect(screen.queryByText("not applied")).not.toBeInTheDocument();
    unmount();
    // LM Studio takes the batch (eval batch size of a REST load) and nothing else here (the three llama.cpp-only fields included).
    render(<PerformanceFields profile={{ ...base, engine: "lmstudio" }} onChange={() => {}} isExpert />);
    expect(screen.getAllByText("not applied").length).toBe(16);
    expect(screen.getByText("Batch").parentElement).not.toHaveTextContent("not applied");
    expect(engineTakes("ollama", "batch")).toBe(false);
    expect(engineTakes("llamacpp", "draft_model")).toBe(true);
  });

  it("sets one field at a time, with an empty box clearing it", async () => {
    const onChange = vi.fn();
    render(<PerformanceFields profile={{ ...base, threads: 8 }} onChange={onChange} isExpert />);
    await userEvent.type(screen.getByLabelText(/^batch$/i), "2");
    expect(onChange).toHaveBeenLastCalledWith("batch", 2);
    await userEvent.clear(screen.getByLabelText(/^threads$/i));
    expect(onChange).toHaveBeenLastCalledWith("threads", null);
    await userEvent.selectOptions(screen.getByLabelText(/^moe experts on cpu/i), "all");
    expect(onChange).toHaveBeenLastCalledWith("cpu_moe", "all");
    await userEvent.selectOptions(screen.getByLabelText(/^moe experts on cpu/i), "layers");
    expect(onChange).toHaveBeenLastCalledWith("cpu_moe", 10);
  });

  it("context and slots are Auto when empty and numbers when typed", async () => {
    function Harness() {
      const [v, setV] = useState<AutoNumber>("auto");
      return (
        <>
          <AutoNumberField label="Context" value={v} onChange={setV} autoHint="Auto: llama.cpp fits it to free memory" />
          <output aria-label="value">{JSON.stringify(v)}</output>
        </>
      );
    }
    render(<Harness />);
    const box = screen.getByLabelText(/^context/i) as HTMLInputElement;
    expect(box).toHaveValue("");
    expect(box.placeholder).toBe("Auto");
    expect(screen.getByText("Auto: llama.cpp fits it to free memory")).toBeInTheDocument();
    await userEvent.type(box, "8192");
    expect(screen.getByLabelText("value")).toHaveTextContent("8192");
    await userEvent.clear(box);
    expect(screen.getByLabelText("value")).toHaveTextContent('"auto"');
  });

  it("GPU layers default to Auto and take Max, Off or a count", async () => {
    function Harness() {
      const [v, setV] = useState<GpuLayers>("auto");
      return (
        <>
          <GpuLayersField value={v} onChange={setV} />
          <output aria-label="value">{JSON.stringify(v)}</output>
        </>
      );
    }
    render(<Harness />);
    const mode = screen.getByLabelText(/^gpu layers/i) as HTMLSelectElement;
    expect(mode.value).toBe("auto");
    await userEvent.selectOptions(mode, "off");
    expect(screen.getByLabelText("value")).toHaveTextContent('"off"');
    await userEvent.selectOptions(mode, "count");
    const count = screen.getByLabelText("GPU layer count");
    await userEvent.clear(count);
    await userEvent.type(count, "30");
    expect(screen.getByLabelText("value")).toHaveTextContent("30");
  });

  it("saves only the typed fields that are set", () => {
    expect(typedValues(base)).toEqual({});
    expect(typedValues({ ...base, batch: 4096, mlock: false, no_mmap: true, tensor_split: "", cpu_moe: "all" })).toEqual({ batch: 4096, no_mmap: true, cpu_moe: "all" });
  });
});
