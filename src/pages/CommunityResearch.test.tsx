import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api, type CommunityResult } from "../lib/api";
import { community } from "../test/fixtures";
import { deferred } from "../test/deferred";
import Community from "./Community";
import SettingsPage from "./Settings";

const key = "anvil.community.read.v1";
const details = /Show details of qwen3.6-35b-a3b on RTX 5090/;

describe("Reading community evidence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.removeItem(key);
    vi.mocked(api.communityResults).mockResolvedValue(community);
  });
  afterEach(() => localStorage.removeItem(key));

  it("can restrict the first visit to bundled references from Settings", async () => {
    const user = userEvent.setup();
    const settings = render(<SettingsPage />);
    await user.selectOptions(await screen.findByLabelText("Community page access"), "bundled");
    settings.unmount();
    render(<Community />);
    expect(screen.getByLabelText("Community page access")).toHaveValue("bundled");
    expect(screen.getByRole("table", { name: "Nothing to compare with results" })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(/^engine/i), "llamacpp");
    expect(api.communityResults).not.toHaveBeenCalled();
    expect(api.settingsSave).not.toHaveBeenCalled();
  });

  it("shows exactly which filters will be sent in manual mode and keeps typed model names local", async () => {
    localStorage.setItem(key, "manual");
    const user = userEvent.setup();
    render(<Community />);
    await user.selectOptions(screen.getByLabelText(/^engine/i), "llamacpp");
    await user.type(screen.getByLabelText(/^model/i), "private");
    expect(api.communityResults).not.toHaveBeenCalled();
    expect(screen.getByText(/engine = llamacpp/)).toBeTruthy();
    await user.click(screen.getByText("Fetch shared results"));
    await waitFor(() => expect(api.communityResults).toHaveBeenCalledWith(null, { engine: "llamacpp" }));
    expect(api.communityResults).toHaveBeenCalledTimes(1);
  });

  it("ignores late online responses after switching offline", async () => {
    const pending = deferred<CommunityResult[]>();
    vi.mocked(api.communityResults).mockReturnValueOnce(pending.promise);
    render(<Community />);
    await userEvent.selectOptions(screen.getByLabelText("Community page access"), "bundled");
    await act(async () => pending.resolve(community));
    expect(screen.queryByRole("button", { name: details })).toBeNull();
    expect(screen.queryByText("Loading shared results")).toBeNull();
  });

  it("replaces stale public rows after a refresh and offers a retry after a server error", async () => {
    localStorage.setItem(key, "manual");
    vi.mocked(api.communityResults).mockResolvedValueOnce(community).mockRejectedValueOnce("unavailable").mockResolvedValueOnce([]);
    render(<Community />);
    const fetch = () => userEvent.click(screen.getByText("Fetch shared results"));
    await fetch();
    expect(await screen.findByRole("button", { name: details })).toBeTruthy();
    await fetch();
    expect(await screen.findByText("unavailable")).toBeTruthy();
    expect(screen.getByRole("button", { name: details })).toBeTruthy();
    await fetch();
    await waitFor(() => expect(screen.queryByRole("button", { name: details })).toBeNull());
    expect(screen.queryByText("unavailable")).toBeNull();
  });
});
