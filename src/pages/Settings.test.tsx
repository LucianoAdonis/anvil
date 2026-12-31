import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import SettingsPage, { parsePorts } from "./Settings";

describe("Settings", () => {
  beforeEach(() => vi.clearAllMocks());

  it("loads settings and app info", async () => {
    render(<SettingsPage />);
    expect(await screen.findByDisplayValue("1234, 1235, 8080, 8081, 11434, 9931")).toBeInTheDocument();
    expect(screen.getByDisplayValue("D:/models")).toBeInTheDocument();
    expect(await screen.findByText(/kept in C:\/Users\/me\/Anvil/)).toBeInTheDocument();
  });

  it("copies the installed release and public author identifier without local data", async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.click(await screen.findByText("Cite this version of Anvil"));
    await user.click(screen.getByRole("button", { name: "Copy citation" }));
    const text = await navigator.clipboard.readText();
    expect(text).toContain("https://github.com/LucianoAdonis/anvil/releases/tag/v0.1.0");
    expect(text).toContain("https://orcid.org/0009-0008-8239-8011");
    expect(text).not.toMatch(/C:\/|models|Users|127\.0/);
    expect(api.settingsSave).not.toHaveBeenCalled();
  });

  it("opens the logs folder and writes a diagnostics file", async () => {
    render(<SettingsPage />);
    expect(await screen.findByText(/Logs and crash notes: C:\\Users\\me\\Anvil\\logs/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Open logs folder" }));
    expect(api.revealPath).toHaveBeenCalledWith("C:\\Users\\me\\Anvil\\logs\\anvil.log");
    await userEvent.click(screen.getByRole("button", { name: "Create diagnostics file" }));
    expect(api.diagnosticsBundle).toHaveBeenCalled();
    expect(await screen.findByText(/anvil-diagnostics-20261215-100000\.md/)).toBeInTheDocument();
  });

  it("saves edited ports, folders and endpoints", async () => {
    render(<SettingsPage />);
    const ports = await screen.findByLabelText(/ports/i);
    await userEvent.clear(ports);
    await userEvent.type(ports, "1234, 8080");
    const endpoints = screen.getByLabelText(/extra servers/i);
    await userEvent.type(endpoints, "http://192.168.1.20:11434");
    await userEvent.click(screen.getByRole("button", { name: /^save/i }));
    await waitFor(() => expect(api.settingsSave).toHaveBeenCalled());
    const s = vi.mocked(api.settingsSave).mock.calls[0][0];
    expect(s.ports).toEqual([1234, 8080]);
    expect(s.model_dirs).toEqual(["D:/models"]);
    expect(s.extra_endpoints).toEqual(["http://192.168.1.20:11434"]);
    expect(await screen.findByText("Settings saved.")).toBeInTheDocument();
  });

  it("saves the stable download preset and a custom speed limit", async () => {
    render(<SettingsPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Use Stable" }));
    expect(screen.getByText(/about 80 Mbit\/s/)).toBeInTheDocument();
    const limit = screen.getByLabelText(/speed limit/i);
    await userEvent.clear(limit);
    await userEvent.type(limit, "6");
    await userEvent.click(screen.getByRole("button", { name: /^save/i }));
    await waitFor(() => expect(api.settingsSave).toHaveBeenCalled());
    expect(vi.mocked(api.settingsSave).mock.calls[0][0].downloads).toEqual({ speed_limit_mbps: 6, connections: 1, max_active: 1, auto_retry: true, pause_during_bench: true });
  });

  it("signs in to Hugging Face and out again without saving the settings", async () => {
    render(<SettingsPage />);
    const account = await screen.findByRole("group", { name: "Hugging Face" });
    await userEvent.click(within(account).getByRole("button", { name: "Sign in" }));
    vi.mocked(api.hfToken).mockResolvedValueOnce({ endpoint: "https://huggingface.co", backend: "keychain", hint: "...a1b2" });
    await userEvent.type(screen.getByLabelText("Access token"), "hf_abcdefgha1b2{Enter}");
    expect(await within(account).findByText(/ending in a1b2/)).toBeInTheDocument();
    expect(api.hfTokenSet).toHaveBeenCalledWith("hf_abcdefgha1b2");
    await userEvent.click(within(account).getByRole("button", { name: "Sign out" }));
    expect(api.hfTokenClear).toHaveBeenCalledTimes(1);
    expect(await within(account).findByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(api.settingsSave).not.toHaveBeenCalled();
  });

  it("reads ports typed with spaces, commas or both, once each", () => {
    expect(parsePorts("1234 8080")).toEqual([1234, 8080]);
    expect(parsePorts("1234, 8080,11434 ;9931")).toEqual([1234, 8080, 11434, 9931]);
    expect(parsePorts("1234 1234 0 70000 abc 12.5")).toEqual([1234]);
    expect(parsePorts("")).toEqual([]);
  });

  it("saves llama.cpp build folders, one per line", async () => {
    render(<SettingsPage />);
    const folders = await screen.findByLabelText(/llama\.cpp build folders/i);
    await userEvent.type(folders, "/home/me/src/llama.cpp{enter}  {enter}D:/llama/b9000");
    await userEvent.click(screen.getByRole("button", { name: /^save/i }));
    await waitFor(() => expect(api.settingsSave).toHaveBeenCalled());
    expect(vi.mocked(api.settingsSave).mock.calls[0][0].llamacpp_build_folders).toEqual(["/home/me/src/llama.cpp", "D:/llama/b9000"]);
  });

  it("keeps engines running after Anvil closes only when asked", async () => {
    render(<SettingsPage />);
    const keep = await screen.findByLabelText(/keep engines running/i);
    expect(keep).not.toBeChecked();
    await userEvent.click(keep);
    await userEvent.click(screen.getByRole("button", { name: /^save/i }));
    await waitFor(() => expect(api.settingsSave).toHaveBeenCalled());
    expect(vi.mocked(api.settingsSave).mock.calls[0][0].keep_engines_running).toBe(true);
  });

  it("edits defaults and the opt-in for sharing", async () => {
    render(<SettingsPage />);
    const suite = (await screen.findByLabelText(/default suite/i)) as HTMLSelectElement;
    expect(suite.value).toBe("quick");
    await userEvent.selectOptions(suite, "standard");
    await userEvent.selectOptions(screen.getByLabelText(/default thinking/i), "on");
    const share = screen.getByLabelText(/share results/i) as HTMLInputElement;
    expect(share.checked).toBe(false);
    await userEvent.click(share);
    const url = screen.getByLabelText(/community server/i) as HTMLInputElement;
    expect(url.value).toBe("https://anvil-results.convex.site");
    await userEvent.click(screen.getByRole("button", { name: /^save/i }));
    await waitFor(() => expect(api.settingsSave).toHaveBeenCalled());
    const s = vi.mocked(api.settingsSave).mock.calls[0][0];
    expect(s.default_suite).toBe("standard");
    expect(s.default_thinking).toBe("on");
    expect(s.share_results).toBe(true);
    expect(s.community_url).toBe("https://anvil-results.convex.site");
  });

  it("explains what sharing sends", async () => {
    render(<SettingsPage />);
    expect(await screen.findByText(/never sends file paths/i)).toBeInTheDocument();
  });
});
