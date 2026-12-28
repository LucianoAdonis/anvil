import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockUxApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), uxApi: mockUxApi() };
});

import { deferred } from "../test/deferred";
import { api, uxApi, type Settings } from "../lib/api";
import * as f from "../test/fixtures";
import Profiles from "./Profiles";
import { ExperienceProvider } from "../lib/experience";
import { profileStartIntent } from "../lib/paletteActions";
import { setIntent } from "../lib/intents";
import { act } from "@testing-library/react";

describe("Profiles", () => {
  beforeEach(() => vi.clearAllMocks());

  it("rechecks the current profile and holds a changed palette launch for review", async () => {
    render(<Profiles />);
    await screen.findByText("qwen36-lmstudio");
    const profile = f.profiles[0];
    vi.mocked(api.profilesList).mockResolvedValueOnce([{ ...profile, model: "changed" }]);
    act(() => setIntent("profiles", profileStartIntent(profile)));
    expect(await screen.findByText(/changed after confirmation/)).toBeInTheDocument();
    expect(api.engineStart).not.toHaveBeenCalled();
  });

  it("forwards a matching confirmed profile only once to the mocked launcher", async () => {
    render(<Profiles />);
    await screen.findByText("qwen36-lmstudio");
    const ticket = profileStartIntent(f.profiles[0]);
    act(() => setIntent("profiles", ticket));
    await waitFor(() => expect(api.engineStart).toHaveBeenCalledOnce());
    act(() => setIntent("profiles", ticket));
    expect(api.engineStart).toHaveBeenCalledOnce();
  });

  it("lists profiles", async () => {
    render(<Profiles />);
    expect(await screen.findByText("qwen36-lmstudio")).toBeInTheDocument();
    expect(screen.getAllByText(/LM Studio/).length).toBeGreaterThan(0);
  });

  it("starts New at the top with the name selected, including repeat and palette opens", async () => {
    render(<main><Profiles /></main>);
    const main = screen.getByRole("main");
    await screen.findByText("qwen36-lmstudio");
    const add = screen.getByRole("button", { name: "New profile" });
    main.scrollTop = 600;
    add.focus();
    await userEvent.keyboard("{Enter}");
    const name = screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement;
    expect(name).toHaveFocus();
    expect([name.selectionStart, name.selectionEnd]).toEqual([0, name.value.length]);
    expect(main.scrollTop).toBe(0);
    await userEvent.keyboard("work");
    expect(name).toHaveValue("work");
    main.scrollTop = 400;
    screen.getByLabelText(/^temperature/i).focus();
    act(() => setIntent("profiles", "new"));
    expect(main.scrollTop).toBe(0);
    expect(name).toHaveValue("new-profile");
    expect(name).toHaveFocus();
  });

  it("offers local engine IDs or complete files while keeping manual input", async () => {
    vi.mocked(api.libraryScan).mockResolvedValueOnce([...f.library, { ...f.library[0], file_name: "broken.gguf", path: "broken.gguf", shards_expected: 2 }]);
    render(<Profiles />);
    await screen.findByText("qwen36-lmstudio");
    await userEvent.click(screen.getByRole("button", { name: "New profile" }));
    const picker = await screen.findByRole("combobox", { name: "Installed models" });
    expect(within(picker).queryByText(/embedding/i)).toBeNull();
    await userEvent.selectOptions(picker, "qwen3.6-35b-a3b");
    expect(screen.getByLabelText(/^model$/i)).toHaveValue("qwen3.6-35b-a3b");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Engine" }), "llamacpp");
    expect(within(picker).getAllByRole("option")).toHaveLength(2);
    await userEvent.selectOptions(picker, f.library[0].path);
    const input = screen.getByLabelText(/^model$/i);
    expect(input).toHaveValue(f.library[0].path);
    await userEvent.clear(input);
    await userEvent.type(input, "/my/model.gguf");
    expect(picker).toHaveValue("");
    expect(input).toHaveValue("/my/model.gguf");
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
    // Context, slots and GPU layers start at Auto: no flag, so the engine sizes them.
    expect(saved.context).toBe("auto");
    expect(saved.parallel).toBe("auto");
    expect(saved.gpu_layers).toBe("auto");
  });

  it("saves typed numbers as numbers, and only the performance fields that are set", async () => {
    render(<Profiles />);
    await screen.findByText("qwen36-lmstudio");
    await userEvent.click(screen.getByRole("button", { name: /new profile/i }));
    const editor = screen.getByLabelText("Profile editor");
    await userEvent.selectOptions(within(editor).getByLabelText(/^engine/i), "llamacpp");
    await userEvent.type(screen.getByLabelText(/^model/i), "C:/models/q.gguf");
    const context = screen.getByLabelText(/^context/i) as HTMLInputElement;
    expect(context.value).toBe("");
    expect(context.placeholder).toBe("Auto");
    await userEvent.type(context, "32768");
    await userEvent.type(screen.getByLabelText(/^parallel/i), "2");
    await userEvent.selectOptions(screen.getByLabelText(/^gpu layers/i), "count");
    const layers = screen.getByLabelText("GPU layer count");
    await userEvent.clear(layers);
    await userEvent.type(layers, "30");
    await userEvent.type(screen.getByLabelText(/^batch$/i), "4096");
    await userEvent.click(screen.getByRole("button", { name: /^save/i }));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalled());
    const saved = vi.mocked(api.profileSave).mock.calls[0][0];
    expect(saved).toMatchObject({ engine: "llamacpp", context: 32768, parallel: 2, gpu_layers: 30, batch: 4096 });
    expect("ubatch" in saved).toBe(false);
    expect("mlock" in saved).toBe(false);
  });

  it("asks before saving a llama.cpp profile with a flag the installed build would refuse", async () => {
    const refused = "--draft-max is not a flag this llama-server build knows; it would refuse to start. It was renamed: use --spec-draft-n-max";
    vi.mocked(uxApi.commandPreview).mockResolvedValue({ ...f.argsPreview, parsed: ["--draft-max", "8"], command: { ...f.argsPreview.command, warnings: [refused] } });
    const saved = [{ ...f.profiles[0], name: "coder", engine: "llamacpp" as const, model: "C:/models/q.gguf", args: ["--draft-max", "8"] }];
    vi.mocked(api.profilesList).mockResolvedValueOnce(saved).mockResolvedValueOnce(saved);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    try {
      render(<Profiles />);
      await userEvent.click(await screen.findByText("coder"));
      await userEvent.click(screen.getByRole("button", { name: /^save/i }));
      await waitFor(() => expect(confirm).toHaveBeenCalled());
      expect(confirm.mock.calls[0][0]).toContain(refused);
      expect(api.profileSave).not.toHaveBeenCalled();
      // Going on anyway saves it as written.
      confirm.mockReturnValue(true);
      await userEvent.click(screen.getByRole("button", { name: /^save/i }));
      await waitFor(() => expect(api.profileSave).toHaveBeenCalledWith(expect.objectContaining({ name: "coder", args: ["--draft-max", "8"] })));
    } finally {
      confirm.mockRestore();
      vi.mocked(uxApi.commandPreview).mockResolvedValue(f.argsPreview);
    }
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
    // "Running" goes away with the server.
    expect(await screen.findByText(/^Running:/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^stop$/i }));
    await waitFor(() => expect(screen.queryByText(/^Running:/)).toBeNull());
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
    // A changed name offers Rename or Save as copy.
    await userEvent.click(screen.getByRole("button", { name: /^rename$/i }));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalledWith(expect.objectContaining({ name: "qwen36-renamed" })));
    await waitFor(() => expect(api.profileDelete).toHaveBeenCalledWith("qwen36-lmstudio"));
  });

  it("saves a renamed profile as a copy and keeps the original", async () => {
    vi.mocked(api.profileValidate).mockReset().mockResolvedValue([]);
    render(<Profiles />);
    await userEvent.click(await screen.findByText("qwen36-lmstudio"));
    const name = screen.getByLabelText(/^name/i) as HTMLInputElement;
    await userEvent.clear(name);
    await userEvent.type(name, "qwen36-b");
    await userEvent.click(screen.getByRole("button", { name: /save as copy/i }));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalledWith(expect.objectContaining({ name: "qwen36-b" })));
    expect(api.profileDelete).not.toHaveBeenCalled();
  });

  it("duplicates a profile under a free name, and Ctrl+S saves from anywhere in the editor", async () => {
    vi.mocked(api.profileValidate).mockReset().mockResolvedValue([]);
    render(<Profiles />);
    await userEvent.click(await screen.findByText("qwen36-lmstudio"));
    await userEvent.click(screen.getByRole("button", { name: /^duplicate$/i }));
    expect((screen.getByLabelText(/^name/i) as HTMLInputElement).value).toBe("qwen36-lmstudio-2");
    fireEvent.keyDown(screen.getByLabelText(/^temperature/i), { key: "s", ctrlKey: true });
    await waitFor(() => expect(api.profileSave).toHaveBeenCalledWith(expect.objectContaining({ name: "qwen36-lmstudio-2" })));
    expect(api.profileDelete).not.toHaveBeenCalled();
  });

  it("marks the field a validation problem is about", async () => {
    vi.mocked(api.profileValidate).mockReset().mockResolvedValue(["model is required"]);
    render(<Profiles />);
    await screen.findByText("qwen36-lmstudio");
    await userEvent.click(screen.getByRole("button", { name: /new profile/i }));
    await userEvent.click(screen.getByRole("button", { name: /^save/i }));
    const model = await screen.findByRole("textbox", { name: "Model" });
    await waitFor(() => expect(model).toHaveAttribute("aria-invalid", "true"));
    expect(model).toHaveAccessibleDescription("model is required");
  });

  it("honors a late advanced preference without moving focus away from the new name", async () => {
    const settings = deferred<Settings>();
    vi.mocked(api.settingsGet).mockReturnValueOnce(settings.promise);
    render(<Profiles />);
    act(() => setIntent("profiles", "new"));
    const toggle = await screen.findByRole("switch", { name: "Show advanced options" });
    expect(toggle).not.toBeChecked();
    await act(async () => settings.resolve({ ...f.settings, show_advanced: true }));
    expect(toggle).toBeChecked();
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
  });

  it("opens Advanced for an expert when a profile is opened from the palette (no stale closure)", async () => {
    vi.mocked(api.settingsGet).mockResolvedValue({ ...f.settings, onboarded: true, experience: "expert", show_advanced: false });
    render(<ExperienceProvider><Profiles /></ExperienceProvider>);
    await screen.findByText("qwen36-lmstudio");
    act(() => setIntent("profiles", "new"));
    expect(await screen.findByRole("switch", { name: "Show advanced options" })).toBeChecked();
  });
});
