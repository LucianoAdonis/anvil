import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockUxApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), uxApi: mockUxApi() };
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
    vi.mocked(api.profileValidate).mockReset().mockResolvedValue([]);
    render(<Profiles />);
    await userEvent.click(await screen.findByText("qwen36-lmstudio"));
    expect((screen.getByLabelText(/^context/i) as HTMLInputElement).value).toBe("32768");
    // Start runs the form as typed, with numbers as numbers (not the string "30").
    const gpu = screen.queryByLabelText(/^gpu layers/i) as HTMLInputElement | null;
    if (gpu && gpu.tagName === "INPUT") { await userEvent.clear(gpu); await userEvent.type(gpu, "30"); }
    await userEvent.click(screen.getByRole("button", { name: /^start/i }));
    await waitFor(() => expect(api.engineStart).toHaveBeenCalledWith(expect.objectContaining({ name: "qwen36-lmstudio", context: 32768 })));
    const sent = vi.mocked(api.engineStart).mock.calls[0][0];
    if (gpu && gpu.tagName === "INPUT") expect(sent.gpu_layers).toBe(30);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await userEvent.click(screen.getByRole("button", { name: /delete/i }));
    await waitFor(() => expect(api.profileDelete).toHaveBeenCalledWith("qwen36-lmstudio"));
  });

  it("renames a profile instead of copying it", async () => {
    vi.mocked(api.profileValidate).mockReset().mockResolvedValue([]);
    render(<Profiles />);
    await userEvent.click(await screen.findByText("qwen36-lmstudio"));
    const name = screen.getByLabelText(/^name/i) as HTMLInputElement;
    await userEvent.clear(name);
    await userEvent.type(name, "qwen36-renamed");
    await userEvent.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalledWith(expect.objectContaining({ name: "qwen36-renamed" })));
    await waitFor(() => expect(api.profileDelete).toHaveBeenCalledWith("qwen36-lmstudio"));
  });
});

