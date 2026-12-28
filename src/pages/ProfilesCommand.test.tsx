import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockDefaultsApi, mockUxApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), defaultsApi: mockDefaultsApi(), uxApi: mockUxApi() };
});

import { commandImport, profiles } from "../test/fixtures";
import { api, uxApi } from "../lib/api";
import Profiles from "./Profiles";

async function paste(text: string) {
  await userEvent.click(screen.getByRole("button", { name: "From a command" }));
  const dialog = await screen.findByRole("dialog", { name: "Profile from a command" });
  await userEvent.click(within(dialog).getByLabelText(/llama-server command/));
  await userEvent.paste(text);
  await userEvent.click(within(dialog).getByRole("button", { name: "Read command" }));
  return dialog;
}

describe("Profiles: from a command", () => {
  beforeEach(() => vi.clearAllMocks());

  it("opens a pasted command as an unsaved draft with its notes", async () => {
    render(<Profiles />);
    await paste("llama-server -m model.gguf -c 32768 -np 2");
    expect(uxApi.profileFromCommand).toHaveBeenCalledWith("llama-server -m model.gguf -c 32768 -np 2");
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
    vi.mocked(uxApi.profileFromCommand).mockResolvedValueOnce({ profile: { ...commandImport.profile, name: profiles[0].name.toUpperCase() }, notes: [] });
    render(<Profiles />);
    await screen.findByRole("button", { name: new RegExp(profiles[0].name) });
    await paste("llama-server -m model.gguf");
    await waitFor(() => expect(screen.getByLabelText(/^name$/i)).toHaveValue(`${profiles[0].name.toUpperCase()}-2`));
  });

  it("keeps the text and says what to paste when it cannot be read", async () => {
    vi.mocked(uxApi.profileFromCommand).mockRejectedValueOnce("paste a llama-server command");
    render(<Profiles />);
    const dialog = await paste("ollama run qwen");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("paste a llama-server command");
    expect(within(dialog).getByLabelText(/llama-server command/)).toHaveValue("ollama run qwen");
  });
});
