import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockDefaultsApi, mockUxApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), defaultsApi: mockDefaultsApi(), uxApi: mockUxApi() };
});

import { commandImport, profiles, swapImport } from "../test/fixtures";
import { api, uxApi } from "../lib/api";
import Profiles from "./Profiles";

async function paste(text: string) {
  await userEvent.click(screen.getByRole("button", { name: "From a command" }));
  const dialog = await screen.findByRole("dialog", { name: "Profile from a command" });
  await userEvent.click(within(dialog).getByLabelText(/^llama-server command/));
  await userEvent.paste(text);
  await userEvent.click(within(dialog).getByRole("button", { name: "Read" }));
  return dialog;
}

describe("Profiles: from a command", () => {
  beforeEach(() => vi.clearAllMocks());

  it("opens a pasted command as an unsaved draft with its notes", async () => {
    render(<Profiles />);
    await paste("llama-server -m model.gguf -c 32768 -np 2");
    expect(uxApi.profilesFromText).toHaveBeenCalledWith("llama-server -m model.gguf -c 32768 -np 2");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByLabelText(/^name$/i)).toHaveValue("Qwen3.5-9B-Q4_K_M");
    expect(screen.getByLabelText(/^parallel/i)).toHaveValue("2");
    expect(screen.getByLabelText(/^raw arguments/i)).toHaveValue("--no-warmup -ctxcp 8");
    expect(within(screen.getByRole("list", { name: "About this command" })).getAllByRole("listitem")).toHaveLength(2);
    expect(api.profileSave).not.toHaveBeenCalled();
    expect(api.engineStart).not.toHaveBeenCalled();

    // The notes belong to that draft only.
    await userEvent.click(screen.getByRole("button", { name: "New profile" }));
    expect(screen.queryByRole("list", { name: "About this command" })).toBeNull();
  });

  it("takes a free name when a saved profile has the model's", async () => {
    vi.mocked(uxApi.profilesFromText).mockResolvedValueOnce({ config: false, found: [{ ...commandImport, profile: { ...commandImport.profile, name: profiles[0].name.toUpperCase() } }], notes: [] });
    render(<Profiles />);
    await screen.findByRole("button", { name: new RegExp(profiles[0].name) });
    await paste("llama-server -m model.gguf");
    await waitFor(() => expect(screen.getByLabelText(/^name$/i)).toHaveValue(`${profiles[0].name.toUpperCase()}-2`));
  });

  it("keeps the text and says what to paste when it cannot be read", async () => {
    vi.mocked(uxApi.profilesFromText).mockRejectedValueOnce("paste a llama-server command");
    render(<Profiles />);
    const dialog = await paste("ollama run qwen");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("paste a llama-server command");
    expect(within(dialog).getByLabelText(/^llama-server command/)).toHaveValue("ollama run qwen");
  });

  it("saves the picked models of a llama-swap configuration, never over a saved profile", async () => {
    vi.mocked(uxApi.profilesFromText).mockResolvedValueOnce(swapImport);
    render(<Profiles />);
    await screen.findByRole("button", { name: new RegExp(profiles[0].name) });
    await paste("models:\n  a:\n    cmd: llama-server -m a.gguf");
    const dialog = await screen.findByRole("dialog", { name: "Profiles from llama-swap" });
    const box = (name: RegExp) => within(dialog).getByRole("checkbox", { name });
    expect(box(/^gemma-4-12b/)).toBeChecked();
    // Already here, so off, and under a name of its own when picked anyway.
    expect(box(/^qwen36-lmstudio-2/)).not.toBeChecked();
    expect(box(/^draft/)).toBeDisabled();
    expect(within(dialog).getByText(/Skipped whisper/)).toBeInTheDocument();
    expect(api.profileSave).not.toHaveBeenCalled();

    await userEvent.click(box(/^gemma-4-12b/));
    await userEvent.click(box(/^qwen36-lmstudio-2/));
    vi.mocked(api.profileSave).mockResolvedValueOnce(undefined).mockRejectedValueOnce("the disk is full");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save 2 profiles" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("the disk is full");
    // The one that was saved is not saved twice.
    await userEvent.click(within(dialog).getByRole("button", { name: "Save 1 profile" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(vi.mocked(api.profileSave).mock.calls.map(([p]) => p.name)).toEqual(["qwen3.5-9b", "qwen36-lmstudio-2", "qwen36-lmstudio-2"]);
    expect(api.engineStart).not.toHaveBeenCalled();
  });

  it("reads a configuration from a file", async () => {
    render(<Profiles />);
    await userEvent.click(screen.getByRole("button", { name: "From a command" }));
    await userEvent.upload(screen.getByLabelText("Open a config file"), new File(["models: {}"], "config.yaml"));
    await waitFor(() => expect(screen.getByLabelText(/^llama-server command/)).toHaveValue("models: {}"));
  });
});
