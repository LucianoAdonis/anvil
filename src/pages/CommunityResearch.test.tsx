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

afterEach(() => localStorage.removeItem(key));

describe("Reading community evidence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem(key, "live");
    vi.mocked(api.communityResults).mockResolvedValue(community);
  });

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

  it.each([null, "unknown", "manual"])("waits for a click and keeps model names local with preference %s", async (saved) => {
    if (saved === null) localStorage.removeItem(key);
    else localStorage.setItem(key, saved);
    const user = userEvent.setup();
    render(<Community />);
    expect(screen.getByLabelText("Community page access")).toHaveValue("manual");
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

describe("Community evidence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem(key, "live");
    vi.mocked(api.communityResults).mockResolvedValue(community);
  });

  it("inspects category counts and each measured concurrency without a second lookup", async () => {
    const user = userEvent.setup();
    render(<Community />);
    await user.click(await screen.findByRole("button", { name: /Show details of Qwen3.8-27B-UD-Q4_K_XL.gguf on RTX 5090/ }));
    expect(screen.getByRole("table", { name: "Quality by category" })).toHaveTextContent("arithmetic9 / 13");
    await user.click(screen.getByRole("button", { name: /Show details of DeepSeek-R1-Distill/ }));
    expect(screen.getByRole("table", { name: "Agent performance by count" })).toHaveTextContent("123.4");
    expect(api.communityResults).toHaveBeenCalledTimes(1);
  });
  it("discloses sample sizes, failed requests and early endings for an individual speed scenario", async () => {
    vi.mocked(api.communityResults).mockResolvedValueOnce([
      {
        ...community[0],
        scenarios: [
          {
            id: "chat",
            concurrency: 1,
            prompt_tokens: 512,
            max_tokens: 128,
            n: 5,
            ttft_s: 0.45,
            prefill_tps: 500,
            decode_tps: 90,
            decode_cv: 0.01,
            aggregate_tps: 88,
            errors: 1,
            ended_early: 2,
          },
        ],
      },
    ]);
    render(<Community />);
    await userEvent.click(await screen.findByRole("button", { name: details }));
    const table = screen.getByRole("table", { name: "Requests by scenario" });
    expect(table).toHaveTextContent("0.45");
    expect(table).toHaveTextContent("1 error");
    expect(table).toHaveTextContent("2 early");
  });
  it("filters by exact slots and minimum context locally while excluding unknown values", async () => {
    render(<Community />);
    const user = userEvent.setup();
    await screen.findByRole("button", { name: details });
    await user.click(screen.getByText("Evidence filters"));
    await user.type(screen.getByLabelText("Minimum context"), "16384");
    await user.type(screen.getByLabelText("Parallel slots"), "2");
    expect(screen.getByRole("button", { name: details })).toBeTruthy();
    expect(screen.queryByText("llama3.1:8b")).toBeNull();
    await user.click(screen.getByText("Require observed thinking"));
    expect(screen.queryByRole("button", { name: details })).toBeNull();
    await user.click(screen.getByText("Clear filters"));
    expect(await screen.findByRole("button", { name: details })).toBeTruthy();
    expect(api.communityResults).toHaveBeenCalledTimes(1);
  });
});

describe("Comparison boundaries", () => {
  beforeEach(() => {
    localStorage.setItem(key, "live");
    vi.clearAllMocks();
  });
  it("does not draw an engine race across thinking states or rank a warning as clean", async () => {
    const make = (_id: string, thinkingObserved: string): CommunityResult => ({
      ...community[0],
      _id,
      model: "private-test-4b",
      thinkingObserved,
    });
    vi.mocked(api.communityResults).mockResolvedValueOnce([make("a", "on"), make("b", "mixed"), make("c", "off")]);
    const user = userEvent.setup();
    render(<Community />);
    await screen.findAllByText("private-test-4b");
    await user.selectOptions(screen.getByLabelText(/^group by/i), "engine");
    expect(screen.queryAllByTestId("chart-bar")).toHaveLength(0);
    await user.click(screen.getByText("Evidence filters"));
    await user.click(screen.getByText("Hide warnings, failures and snippets"));
    expect(screen.getAllByText("private-test-4b")).toHaveLength(1);
  });

  it("keeps a selected filter visible when a refresh removes its last match", async () => {
    localStorage.setItem(key, "manual");
    vi.mocked(api.communityResults)
      .mockResolvedValueOnce([{ ...community[0], engine: "llamafile", suite: "one-off-test" }])
      .mockResolvedValueOnce([]);
    const user = userEvent.setup();
    render(<Community />);
    await user.click(screen.getByText("Fetch shared results"));
    await screen.findByRole("button", { name: details });
    await user.selectOptions(screen.getByLabelText(/^run$/i), "one-off-test");
    await user.click(screen.getByText("Fetch shared results"));
    expect(await screen.findByText("Nothing matches these filters")).toBeTruthy();
    expect(screen.getByLabelText(/^run$/i)).toHaveValue("one-off-test");
  });
});
