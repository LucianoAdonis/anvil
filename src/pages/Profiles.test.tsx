import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import Profiles from "./Profiles";

describe("Profiles", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists profiles", async () => {
    render(<Profiles />);
    expect(await screen.findByText("qwen36-lmstudio")).toBeInTheDocument();
    expect(screen.getAllByText(/LM Studio/).length).toBeGreaterThan(0);
  });

  it("creates a profile with thinking off by default and saves it", async () => {
    render(<Profiles />);
    await screen.findByText("qwen36-lmstudio");
    await userEvent.click(screen.getByRole("button", { name: /new profile/i }));
    const name = screen.getByLabelText(/^name/i);
    await userEvent.clear(name);
    await userEvent.type(name, "my-profile");
    await userEvent.type(screen.getByLabelText(/^model/i), "qwen3:8b");
    expect((screen.getByLabelText(/^thinking/i) as HTMLSelectElement).value).toBe("off");
    await userEvent.click(screen.getByRole("button", { name: /^save/i }));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalled());
    const saved = vi.mocked(api.profileSave).mock.calls[0][0];
    expect(saved.name).toBe("my-profile");
    expect(saved.model).toBe("qwen3:8b");
    expect(saved.thinking).toBe("off");
    expect(typeof saved.context).toBe("number");
    expect(typeof saved.parallel).toBe("number");
  });

  it("pins a llama.cpp profile to an installed engine version", async () => {
    render(<Profiles />);
    await screen.findByText("qwen36-lmstudio");
    await userEvent.click(screen.getByRole("button", { name: /new profile/i }));
    expect(screen.queryByLabelText(/^engine version/i)).not.toBeInTheDocument();
    const form = within(document.getElementById("profile-form") as HTMLElement);
    await userEvent.selectOptions(form.getAllByRole("combobox")[0], "llamacpp");
    const pick = await screen.findByLabelText(/^engine version/i);
    expect(api.engineBuilds).toHaveBeenCalledWith("llamacpp");
    expect((pick as HTMLSelectElement).value).toBe("");
    expect(screen.getByRole("option", { name: "Active version (b11600)" })).toBeInTheDocument();
    await userEvent.selectOptions(pick, "b11541");
    const name = screen.getByLabelText(/^name/i);
    await userEvent.clear(name);
    await userEvent.type(name, "pinned");
    await userEvent.type(screen.getByLabelText(/^model/i), "C:/m/q.gguf");
    await userEvent.click(screen.getByRole("button", { name: /^save/i }));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalled());
    expect(vi.mocked(api.profileSave).mock.calls[0][0].engine_build).toBe("b11541");
  });

  it("shows validation problems and does not save", async () => {
    vi.mocked(api.profileValidate).mockResolvedValue(["model is required"]);
    render(<Profiles />);
    await screen.findByText("qwen36-lmstudio");
    await userEvent.click(screen.getByRole("button", { name: /new profile/i }));
    await userEvent.click(screen.getByRole("button", { name: /^save/i }));
    expect(await screen.findByText("model is required")).toBeInTheDocument();
    expect(api.profileSave).not.toHaveBeenCalled();
  });

  it("edits, starts and deletes an existing profile", async () => {
    render(<Profiles />);
    await userEvent.click(await screen.findByText("qwen36-lmstudio"));
    expect((screen.getByLabelText(/^context/i) as HTMLInputElement).value).toBe("32768");
    await userEvent.click(screen.getByRole("button", { name: /^start/i }));
    expect(api.engineStart).toHaveBeenCalledWith(expect.objectContaining({ name: "qwen36-lmstudio" }));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await userEvent.click(screen.getByRole("button", { name: /delete/i }));
    await waitFor(() => expect(api.profileDelete).toHaveBeenCalledWith("qwen36-lmstudio"));
  });
});
