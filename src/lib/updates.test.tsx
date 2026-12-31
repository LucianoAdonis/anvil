import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("./api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("./api")>()), api: mockApi() };
});

import { api } from "./api";
import { CHECK_INTERVAL_MS, UpdateButton, UpdatesProvider, VersionButton } from "./updates";
import SettingsPage from "../pages/Settings";

const update = { version: "0.4.0", current_version: "0.3.0", notes: "notes", date: null };

describe("updates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.checkForUpdates).mockResolvedValue(null);
    vi.mocked(api.jobsActive).mockResolvedValue(0);
  });
  afterEach(() => vi.useRealTimers());

  it("checks at startup and shows nothing when current", async () => {
    render(<UpdatesProvider auto><UpdateButton /></UpdatesProvider>);
    await waitFor(() => expect(api.checkForUpdates).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("does not check on its own when auto is off", async () => {
    render(<UpdatesProvider auto={false}><UpdateButton /></UpdatesProvider>);
    await act(async () => {});
    expect(api.checkForUpdates).not.toHaveBeenCalled();
  });

  it("does not check on its own when Settings turns update checks off", async () => {
    vi.mocked(api.settingsGet).mockResolvedValueOnce({ ...(await api.settingsGet()), update_checks: false });
    render(<UpdatesProvider auto><UpdateButton /></UpdatesProvider>);
    await act(async () => {});
    await act(async () => {});
    expect(api.checkForUpdates).not.toHaveBeenCalled();
  });

  it("rechecks the preference each time and skips requests on read failure or opt-out", async () => {
    vi.useFakeTimers();
    const saved = await api.settingsGet();
    vi.mocked(api.settingsGet)
      .mockRejectedValueOnce(new Error("settings unavailable"))
      .mockResolvedValueOnce({ ...saved, onboarded: false })
      .mockResolvedValueOnce(saved)
      .mockResolvedValueOnce({ ...saved, update_checks: false });
    render(<UpdatesProvider auto><UpdateButton /></UpdatesProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS); });
    expect(api.checkForUpdates).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(2 * CHECK_INTERVAL_MS); });
    expect(api.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it("checks again every 6 hours", async () => {
    vi.useFakeTimers();
    render(<UpdatesProvider auto><UpdateButton /></UpdatesProvider>);
    await act(async () => {});
    expect(api.checkForUpdates).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(CHECK_INTERVAL_MS); });
    expect(api.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it("the Update ready button shows what's new first, then installs and relaunches", async () => {
    vi.mocked(api.checkForUpdates).mockResolvedValue({ ...update, notes: "## New in this release\n\n- Faster downloads" });
    render(<UpdatesProvider auto><UpdateButton /></UpdatesProvider>);
    await userEvent.click(await screen.findByRole("button", { name: /update ready: v0.4.0/i }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Faster downloads")).toBeInTheDocument();
    expect(api.installUpdate).not.toHaveBeenCalled();
    const install = within(dialog).getByRole("button", { name: /install v0.4.0 and restart/i });
    await waitFor(() => expect(install).toBeEnabled());
    await userEvent.click(install);
    await waitFor(() => expect(api.installUpdate).toHaveBeenCalled());
    expect(api.relaunch).toHaveBeenCalled();
  });

  it("never installs while a job runs", async () => {
    vi.mocked(api.checkForUpdates).mockResolvedValue(update);
    vi.mocked(api.jobsActive).mockResolvedValue(2);
    render(<UpdatesProvider auto><UpdateButton /></UpdatesProvider>);
    const btn = await screen.findByRole("button", { name: /update ready/i });
    await waitFor(() => expect(btn).toHaveAttribute("title", expect.stringMatching(/2 running jobs/)));
    await userEvent.click(btn);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(within(dialog).getByRole("button", { name: /install v0.4.0/i })).toBeDisabled());
    expect(dialog).toHaveTextContent(/once the 2 running jobs finish/);
    expect(api.installUpdate).not.toHaveBeenCalled();
  });

  it("clicking the version checks for a new one and says when Anvil is current", async () => {
    render(<UpdatesProvider auto={false}><VersionButton version="0.7.0" /></UpdatesProvider>);
    await userEvent.click(screen.getByRole("button", { name: "v0.7.0" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(api.checkForUpdates).toHaveBeenCalledTimes(1));
    expect(await within(dialog).findByText(/this is the newest version/i)).toBeInTheDocument();
  });

  it("Settings > About checks on demand and reports the result", async () => {
    render(<UpdatesProvider auto={false}><SettingsPage /></UpdatesProvider>);
    await userEvent.click(await screen.findByRole("button", { name: /check for updates/i }));
    expect(await screen.findByText(/anvil is up to date/i)).toBeInTheDocument();
    vi.mocked(api.checkForUpdates).mockResolvedValue(update);
    await userEvent.click(screen.getByRole("button", { name: /check for updates/i }));
    expect(await screen.findByRole("button", { name: /install v0.4.0 and restart/i })).toBeInTheDocument();
  });

  it("Settings > About shows what is new, without the download instructions", async () => {
    vi.mocked(api.checkForUpdates).mockResolvedValue({ ...update, notes: "## Which file do I need?\n\n- the dmg\n\n## New in this release\n\n- **Tuner** finds settings\n\n## Before you install\n\nsigning" });
    render(<UpdatesProvider auto={false}><SettingsPage /></UpdatesProvider>);
    await userEvent.click(await screen.findByRole("button", { name: /check for updates/i }));
    expect(await screen.findByText(/what's new in v0.4.0/i)).toBeInTheDocument();
    expect(await screen.findByText("Tuner")).toBeInTheDocument();
    expect(screen.queryByText(/which file do i need/i)).not.toBeInTheDocument();
  });

  it("shows a failed check in Settings", async () => {
    vi.mocked(api.checkForUpdates).mockRejectedValue("offline");
    render(<UpdatesProvider auto={false}><SettingsPage /></UpdatesProvider>);
    await userEvent.click(await screen.findByRole("button", { name: /check for updates/i }));
    expect(await screen.findByText(/update: offline/i)).toBeInTheDocument();
  });
});
