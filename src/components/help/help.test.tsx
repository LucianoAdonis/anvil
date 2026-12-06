import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockUxApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), uxApi: mockUxApi() };
});

import { api, uxApi } from "../../lib/api";
import { HelpTip } from "./HelpTip";
import { HelpContext } from "./HelpContext";
import { CommandPalette, filterPalette, type PaletteItem } from "./CommandPalette";
import { Onboarding } from "./Onboarding";
import { TransferPanel } from "./TransferPanel";
import { WhatAnvilChanges } from "./WhatAnvilChanges";
import Glossary from "../../pages/Glossary";
import { setIntent } from "../../lib/intents";

describe("HelpTip", () => {
  it("explains a term without stealing the input's label", async () => {
    const openGlossary = vi.fn();
    render(
      <HelpContext.Provider value={{ openGlossary }}>
        <label>
          Context <HelpTip term="context" />
          <input defaultValue="8192" />
        </label>
      </HelpContext.Provider>,
    );
    // The label still names the input.
    expect((screen.getByLabelText(/^context/i) as HTMLInputElement).value).toBe("8192");
    await userEvent.click(screen.getByRole("button", { name: /what is context length/i }));
    expect(screen.getByRole("note")).toHaveTextContent(/how many tokens the model can see/i);
    expect(document.activeElement?.tagName).not.toBe("INPUT");
    await userEvent.click(screen.getByRole("button", { name: /read more/i }));
    expect(openGlossary).toHaveBeenCalledWith("context");
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });

  it("closes on Escape and works with custom text", async () => {
    render(<HelpTip title="Extra flags">One flag per row.</HelpTip>);
    await userEvent.click(screen.getByRole("button", { name: /what is extra flags/i }));
    expect(screen.getByRole("note")).toHaveTextContent("One flag per row.");
    expect(screen.queryByText(/read more/i)).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });
});

describe("CommandPalette", () => {
  const run = vi.fn();
  const items: PaletteItem[] = [
    { id: "p1", label: "Engines", group: "Pages", keywords: "runtime backend", run },
    { id: "p2", label: "Models", group: "Pages", run },
    { id: "a1", label: "New profile", group: "Actions", run },
    { id: "g1", label: "Quantization", group: "Glossary", keywords: "Q4_K_M quant", run },
  ];
  beforeEach(() => run.mockClear());

  it("filters by label and other names, glossary only when searching", () => {
    expect(filterPalette(items, "").map((i) => i.id)).toEqual(["p1", "p2", "a1"]);
    expect(filterPalette(items, "backend")[0].id).toBe("p1");
    expect(filterPalette(items, "q4_k")[0].id).toBe("g1");
    expect(filterPalette(items, "nwp").map((i) => i.id)).toContain("a1");
  });

  it("runs the highlighted item with the keyboard", async () => {
    const onClose = vi.fn();
    render(<CommandPalette items={items} onClose={onClose} />);
    const input = screen.getByRole("combobox");
    expect(input).toHaveFocus();
    await userEvent.type(input, "mod");
    await userEvent.keyboard("{Enter}");
    expect(onClose).toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("moves with the arrows and closes on Escape", async () => {
    const onClose = vi.fn();
    render(<CommandPalette items={items} onClose={onClose} />);
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });
});

describe("Onboarding", () => {
  beforeEach(() => vi.clearAllMocks());

  it("walks through the steps with a recommendation and marks itself done", async () => {
    const onClose = vi.fn();
    const onNavigate = vi.fn();
    render(<Onboarding onClose={onClose} onNavigate={onNavigate} />);
    expect(screen.getByText(/what anvil never does/i)).toBeInTheDocument();
    expect(screen.getByText(/send telemetry or analytics/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^next/i }));
    expect(await screen.findByText(/RTX 5090/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^next/i }));
    expect(await screen.findByText(/start with lm studio/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^next/i }));
    expect(await screen.findByText("Qwen3.5 9B")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /download 5.3 GiB from hugging face/i }));
    await waitFor(() => expect(api.downloadEnqueue).toHaveBeenCalledWith(expect.objectContaining({ repo: "unsloth/Qwen3.5-9B-GGUF", path: "Qwen3.5-9B-Q4_K_M.gguf" })));
    await userEvent.click(screen.getByRole("button", { name: /^next/i }));
    await userEvent.click(await screen.findByRole("button", { name: /run the quick benchmark/i }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith("benchmarks"));
    expect(api.settingsSave).toHaveBeenCalledWith(expect.objectContaining({ onboarded: true }));
    expect(onClose).toHaveBeenCalled();
  });

  it("can be skipped at once, and downloads nothing", async () => {
    const onClose = vi.fn();
    render(<Onboarding onClose={onClose} onNavigate={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: /skip the guide/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.settingsSave).toHaveBeenCalledWith(expect.objectContaining({ onboarded: true }));
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
  });
});

describe("Settings panels", () => {
  beforeEach(() => vi.clearAllMocks());

  it("exports to a file and previews an import before applying it", async () => {
    const onImported = vi.fn();
    render(<TransferPanel onImported={onImported} />);
    await userEvent.selectOptions(screen.getByLabelText(/export format/i), "toml");
    await userEvent.click(screen.getByRole("button", { name: /export profiles and settings/i }));
    expect(uxApi.exportBundle).toHaveBeenCalledWith("toml", true, null);
    expect(await screen.findByText(/anvil-export-20261130-100000.json/)).toBeInTheDocument();

    const file = new File(['{"schema":"anvil-bundle/1"}'], "backup.json", { type: "application/json" });
    await userEvent.upload(screen.getByLabelText(/import from a file/i), file);
    expect(await screen.findByText("coder-llamacpp")).toBeInTheDocument();
    expect(screen.getByText(/differs from yours/i)).toBeInTheDocument();
    expect(screen.getByText(/invalid, skipped/i)).toBeInTheDocument();
    expect(uxApi.importBundle).not.toHaveBeenCalled();
    await userEvent.click(screen.getByLabelText(/replace 1 profile/i));
    await userEvent.click(screen.getByRole("button", { name: /^import$/i }));
    await waitFor(() => expect(uxApi.importBundle).toHaveBeenCalledWith('{"schema":"anvil-bundle/1"}', { overwrite: true, settings: false }));
    expect(onImported).toHaveBeenCalled();
    expect(await screen.findByText(/added: coder-llamacpp/i)).toBeInTheDocument();
  });

  it("lists the folders, the network calls and how to uninstall", async () => {
    render(<WhatAnvilChanges />);
    await userEvent.click(screen.getByRole("button", { name: /what anvil changes on your pc/i }));
    expect(await screen.findByText("profiles/")).toBeInTheDocument();
    expect(screen.getByText(/no telemetry/i)).toBeInTheDocument();
    expect(screen.getByText("huggingface.co")).toBeInTheDocument();
    expect(screen.getByText(/remove anvil completely/i)).toBeInTheDocument();
  });
});

describe("Glossary page", () => {
  it("searches by other names and filters by category", async () => {
    render(<Glossary />);
    await userEvent.type(screen.getByRole("searchbox", { name: /search the glossary/i }), "backend");
    expect(screen.getByRole("heading", { name: "Engine" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Quantization" })).not.toBeInTheDocument();
  });

  it("jumps to a term asked for by intent", async () => {
    setIntent("glossary", "term:moe");
    render(<Glossary />);
    expect(screen.getByRole("heading", { name: "MoE and active parameters" })).toBeInTheDocument();
  });
});
