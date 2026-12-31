import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockUxApi, mockEngineOpsApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), uxApi: mockUxApi(), engineOpsApi: mockEngineOpsApi() };
});

import { api, uxApi, engineOpsApi } from "../../lib/api";
import { HelpTip } from "./HelpTip";
import { HelpContext } from "./HelpContext";
import { CommandPalette, filterPalette, type PaletteItem } from "./CommandPalette";
import { Onboarding } from "./Onboarding";
import { ExperienceProvider, useExperience } from "../../lib/experience";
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

  it("is hidden at the expert level", async () => {
    function Level() {
      const x = useExperience();
      return <span data-testid="level">{x.ready ? x.level : ""}</span>;
    }
    const base = await api.settingsGet();
    vi.mocked(api.settingsGet).mockResolvedValueOnce({ ...base, onboarded: true, experience: "expert" });
    render(
      <ExperienceProvider>
        <Level />
        <label>Context <HelpTip term="context" /><input /></label>
      </ExperienceProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("level")).toHaveTextContent("expert"));
    expect(screen.queryByRole("button", { name: /what is context length/i })).not.toBeInTheDocument();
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
    const input = screen.getByRole("combobox", { name: /type a page/i });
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
    expect(screen.getByRole("option", { name: "Models" })).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });
});

describe("Onboarding", () => {
  beforeEach(() => vi.clearAllMocks());

  it("asks the level first; an expert gets no guide, and both answers are saved at once", async () => {
    const onClose = vi.fn();
    const onNavigate = vi.fn();
    render(<Onboarding onClose={onClose} onNavigate={onNavigate} />);
    expect(screen.getByRole("group", { name: /your experience with local models/i })).toBeInTheDocument();
    expect(screen.queryByText(/what anvil never does/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /i run llama\.cpp myself/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.settingsSave).toHaveBeenCalledTimes(1);
    expect(api.settingsSave).toHaveBeenCalledWith(expect.objectContaining({ experience: "expert", onboarded: true, show_advanced: true }));
    expect(onNavigate).not.toHaveBeenCalled();
    expect(screen.queryByText(/RTX 5090/)).not.toBeInTheDocument();
  });

  it("keeps the guide for newcomers, words explained, and ends on a first chat", async () => {
    const onClose = vi.fn();
    const onNavigate = vi.fn();
    render(<Onboarding onClose={onClose} onNavigate={onNavigate} />);
    await userEvent.click(screen.getByRole("button", { name: /new to local models/i }));
    await waitFor(() => expect(api.settingsSave).toHaveBeenCalledWith(expect.objectContaining({ experience: "new" })));
    expect(screen.getByRole("button", { name: "Chat with it" })).toHaveClass("btn-primary");
    await userEvent.click(screen.getByRole("button", { name: "Show setup steps" }));
    expect(await screen.findByText(/RTX 5090/)).toBeInTheDocument();
    expect(screen.getByText(/models run fastest when they fit entirely in gpu memory/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^next/i }));
    expect(await screen.findByText(/start with lm studio/i)).toBeInTheDocument();
    expect(screen.getByText(/is the program that loads a model/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^next/i }));
    expect(await screen.findByText("Qwen3.5 9B")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /download 5.3 GiB from hugging face/i }));
    await waitFor(() => expect(api.downloadEnqueue).toHaveBeenCalledWith(expect.objectContaining({ repo: "unsloth/Qwen3.5-9B-GGUF", path: "Qwen3.5-9B-Q4_K_M.gguf" })));
    await userEvent.click(screen.getByRole("button", { name: /^next/i }));
    expect(screen.getByRole("button", { name: /set up benchmark/i })).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: /chat with it/i }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith("chat", undefined, 'model:{"engine_url":"http://127.0.0.1:1235","model":"qwen3.6-35b-a3b"}'));
    expect(api.settingsSave).toHaveBeenLastCalledWith(expect.objectContaining({ onboarded: true, experience: "new" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("lets a newcomer review a library model and escape just the Run dialog", async () => {
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([]);
    const onClose = vi.fn();
    render(<Onboarding onClose={onClose} onNavigate={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: /new to local models/i }));
    await screen.findByText(/RTX 5090/);
    for (let i = 0; i < 3; i++) await userEvent.click(screen.getByRole("button", { name: "Next" }));
    const run = screen.getByRole("button", { name: /Run Qwen3/ });
    await userEvent.click(run);
    await screen.findByRole("button", { name: "Run with LM Studio" });
    await userEvent.keyboard("{Escape}");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(run).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
    expect(engineOpsApi.run).not.toHaveBeenCalled();
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
  });

  it("gives LM Studio and Ollama users two steps with suggestions and no definitions", async () => {
    render(<Onboarding onClose={vi.fn()} onNavigate={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: /i use lm studio or ollama/i }));
    await userEvent.click(await screen.findByRole("button", { name: "Show setup steps" }));
    const steps = screen.getByRole("list", { name: /guide steps/i });
    expect(steps.querySelectorAll("li")).toHaveLength(3);
    expect(await screen.findByText(/LM Studio on :1235/)).toBeInTheDocument();
    expect(await screen.findByText(/start with lm studio/i)).toBeInTheDocument();
    expect(screen.queryByText(/is the program that loads a model/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/models run fastest/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^next/i }));
    expect(await screen.findByText("Qwen3.5 9B")).toBeInTheDocument();
    expect(screen.queryByText(/is the file with the ai itself/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /chat with it/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^done/i })).toBeInTheDocument();
  });

  it("opens a glossary entry inside the guide instead of behind it", async () => {
    const openGlossary = vi.fn();
    render(
      <HelpContext.Provider value={{ openGlossary }}>
        <Onboarding onClose={vi.fn()} onNavigate={vi.fn()} />
      </HelpContext.Provider>,
    );
    await userEvent.click(screen.getByRole("button", { name: /new to local models/i }));
    await userEvent.click(await screen.findByRole("button", { name: "Show setup steps" }));
    await userEvent.click(await screen.findByRole("button", { name: /^next/i }));
    await userEvent.click(await screen.findByRole("button", { name: /what is engine\?/i }));
    await userEvent.click(screen.getByRole("button", { name: /read more/i }));
    expect(openGlossary).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Engine" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /back to the guide/i }));
    expect(screen.getByText(/start with lm studio/i)).toBeInTheDocument();
  });

  it("pauses instead of ending when a button opens a page", async () => {
    const onClose = vi.fn();
    const onNavigate = vi.fn();
    render(<Onboarding onClose={onClose} onNavigate={onNavigate} />);
    await userEvent.click(screen.getByRole("button", { name: /new to local models/i }));
    await userEvent.click(await screen.findByRole("button", { name: "Show setup steps" }));
    await userEvent.click(await screen.findByRole("button", { name: /^next/i }));
    await userEvent.click(await screen.findByRole("button", { name: /open engines/i }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith("engines", { step: 2 }));
    expect(onClose).toHaveBeenCalled();
  });

  it("can be skipped at once, and downloads nothing", async () => {
    const onClose = vi.fn();
    render(<Onboarding initialChecks onClose={onClose} onNavigate={vi.fn()} />);
    const toggle = screen.getByLabelText(/Check GitHub for Anvil/i);
    expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    await userEvent.click(screen.getByRole("button", { name: /skip the guide/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.settingsSave).toHaveBeenCalledWith(expect.objectContaining({ onboarded: true, update_checks: false }));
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
    // What a profile runs is shown before import: raw arguments and environment names.
    expect(screen.getByText("--no-warmup")).toBeInTheDocument();
    expect(screen.getByText("CUDA_VISIBLE_DEVICES")).toBeInTheDocument();
    expect(screen.getByText(/check before importing/i)).toBeInTheDocument();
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
