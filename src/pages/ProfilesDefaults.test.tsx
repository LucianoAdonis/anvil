import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockDefaultsApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), defaultsApi: mockDefaultsApi() };
});

import { deferred } from "../test/deferred";
import { profileEffect, profiles } from "../test/fixtures";
import { EffectPanel } from "../components/profiles/EffectPanel";
import { api, defaultsApi, type ProfileEffect } from "../lib/api";
import { NavContext } from "../lib/nav";
import Profiles from "./Profiles";

function renderWithNav() {
  const goTo = vi.fn();
  render(
    <NavContext.Provider value={goTo}>
      <Profiles />
    </NavContext.Provider>,
  );
  return goTo;
}

describe("Profiles: built-in defaults", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the defaults from the first run and opens one when there is no profile", async () => {
    vi.mocked(api.profilesList).mockResolvedValueOnce([]);
    renderWithNav();
    const list = await screen.findByRole("region", { name: "Built-in defaults" });
    for (const fam of ["Max quality", "Agents in parallel x4", "Fast chat", "Long documents", "Batch JSON extraction", "Low memory"]) {
      expect(within(list).getByRole("group", { name: fam })).toBeInTheDocument();
    }
    // Hidden defaults stay out of the list until restored.
    expect(within(list).queryByRole("button", { name: "Low memory (Ollama)" })).toBeNull();
    expect(within(list).getByRole("button", { name: "1 hidden" })).toBeInTheDocument();
    // The first one is open with what it changes.
    const detail = await screen.findByLabelText("Built-in default Max quality (LM Studio)");
    expect(within(detail).getByText("thinking on")).toBeInTheDocument();
    const effect = await within(detail).findByLabelText("What it changes");
    expect(within(effect).getByLabelText("Launch command")).toHaveTextContent("lms load");
    expect(within(effect).getByLabelText("Request settings")).toHaveTextContent("reasoning_effort");
    expect(within(effect).getByText(/fits in VRAM/)).toBeInTheDocument();
  });

  it("previews a task preset before copying settings to an unsaved draft", async () => {
    renderWithNav();
    await screen.findByLabelText("Built-in default Max quality (LM Studio)");
    await userEvent.click(screen.getByRole("button", { name: "New profile" }));
    await userEvent.keyboard("my-chat");
    await userEvent.selectOptions(screen.getByLabelText("Installed models"), "qwen3.6-35b-a3b");
    await userEvent.selectOptions(screen.getByLabelText("Task preset"), "lmstudio-agents-x4");
    expect(screen.getByLabelText(/^parallel/i)).toHaveValue("");
    await userEvent.click(screen.getByRole("button", { name: "Use preset" }));
    expect(screen.getByLabelText(/^name$/i)).toHaveValue("my-chat");
    expect(screen.getByLabelText(/^model$/i)).toHaveValue("qwen3.6-35b-a3b");
    expect(screen.getByLabelText(/^parallel/i)).toHaveValue("4");
    expect(screen.getByLabelText(/^thinking/i)).toHaveValue("off");
    const effect = await screen.findByLabelText("What it changes");
    expect(within(effect).getByLabelText("Launch command").closest("details")).not.toHaveAttribute("open");
    expect(within(effect).getByText(/fits in VRAM/).closest("details")).toBeNull();
    expect(api.profileSave).not.toHaveBeenCalled();
    expect(api.engineStart).not.toHaveBeenCalled();
  });

  it("hides a stale effect during edits and ignores an older response", async () => {
    const p = profiles[0];
    const old = deferred<ProfileEffect>();
    const { rerender } = render(<EffectPanel profile={p} modelPath={null} />);
    await screen.findByLabelText("What it changes");
    vi.mocked(defaultsApi.effect).mockReturnValueOnce(old.promise);
    rerender(<EffectPanel profile={{ ...p, parallel: 2 }} modelPath={null} />);
    expect(screen.queryByLabelText("What it changes")).toBeNull();
    await waitFor(() => expect(defaultsApi.effect).toHaveBeenCalledTimes(2));
    rerender(<EffectPanel profile={{ ...p, parallel: 1 }} modelPath={null} />);
    await screen.findByLabelText("What it changes");
    await act(async () => old.resolve({ ...profileEffect, tradeoff: "Old result" }));
    expect(screen.queryByText(/Old result/)).toBeNull();
    expect(screen.getByLabelText("What it changes")).toHaveTextContent(/cache for 1 slot/);
  });

  it("applies a default with a model, starts it and says where it is loaded", async () => {
    renderWithNav();
    const list = await screen.findByRole("region", { name: "Built-in defaults" });
    await userEvent.click(within(list).getByRole("button", { name: "Agents in parallel x4 (LM Studio)" }));
    const detail = await screen.findByLabelText("Built-in default Agents in parallel x4 (LM Studio)");
    const model = within(detail).getByLabelText(/^model for lm studio/i) as HTMLInputElement;
    expect(model.value).toBe("qwen3.6-35b-a3b");
    await waitFor(() => expect(defaultsApi.effect).toHaveBeenCalledWith(expect.objectContaining({ name: "lmstudio-agents-x4", model: "qwen3.6-35b-a3b", parallel: 4 }), null));
    await userEvent.click(within(detail).getByRole("button", { name: "Apply and start" }));
    await waitFor(() => expect(defaultsApi.apply).toHaveBeenCalledWith("lmstudio-agents-x4", "qwen3.6-35b-a3b", null));
    expect(api.engineStart).toHaveBeenCalledWith(expect.objectContaining({ name: "lmstudio-agents-x4", parallel: 4 }));
    expect(await within(detail).findByText(/into LM Studio at/)).toBeInTheDocument();
    expect(within(detail).getByText("http://127.0.0.1:1235")).toBeInTheDocument();
  });

  it("duplicates a default into the editor without saving it", async () => {
    renderWithNav();
    const list = await screen.findByRole("region", { name: "Built-in defaults" });
    await userEvent.click(within(list).getByRole("button", { name: "Long documents (llama.cpp)" }));
    const detail = await screen.findByLabelText("Built-in default Long documents (llama.cpp)");
    await userEvent.type(within(detail).getByLabelText(/^model for/i), "C:/m.gguf");
    await userEvent.click(within(detail).getByRole("button", { name: "Duplicate to edit" }));
    expect((screen.getByLabelText(/^name/i) as HTMLInputElement).value).toBe("llamacpp-long-documents-copy");
    expect((screen.getByLabelText(/^context/i) as HTMLInputElement).value).toBe("131072");
    expect(api.profileSave).not.toHaveBeenCalled();
  });

  it("hides a default and restores it", async () => {
    renderWithNav();
    const list = await screen.findByRole("region", { name: "Built-in defaults" });
    await userEvent.click(within(list).getByRole("button", { name: "Fast chat (Strata)" }));
    await userEvent.click(within(await screen.findByLabelText("Built-in default Fast chat (Strata)")).getByRole("button", { name: "Hide" }));
    expect(defaultsApi.hide).toHaveBeenCalledWith("strata-fast-chat", true);
    await userEvent.click(screen.getByRole("button", { name: "Restore defaults" }));
    const dialog = await screen.findByRole("dialog", { name: "Restore defaults" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Restore" }));
    expect(defaultsApi.restore).toHaveBeenCalled();
    expect(await screen.findByText(/Defaults restored: 1 shown again/)).toBeInTheDocument();
  });

  it("jumps to Optimize with the profile's engine and model, and filters by engine", async () => {
    const goTo = renderWithNav();
    await userEvent.click(await screen.findByText("qwen36-lmstudio"));
    await userEvent.click(screen.getByRole("button", { name: "Open in Optimize" }));
    const [page, intent] = goTo.mock.calls[0];
    expect(page).toBe("optimize");
    expect(JSON.parse(intent.slice("prefill:".length))).toMatchObject({ engine: "lmstudio", model: "qwen3.6-35b-a3b", goal: "extraction", agents: 4, profile: "qwen36-lmstudio" });

    const list = screen.getByRole("region", { name: "Built-in defaults" });
    await userEvent.selectOptions(screen.getByLabelText("Show profiles for"), "strata");
    expect(within(list).queryByRole("button", { name: /LM Studio/ })).toBeNull();
    expect(within(list).getByRole("button", { name: "Fast chat (Strata)" })).toBeInTheDocument();
    expect(screen.getByText("None for this engine")).toBeInTheDocument();
  });
});
