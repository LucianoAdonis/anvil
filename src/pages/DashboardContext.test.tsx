import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api, type EngineStatus, type StartedEngine } from "../lib/api";
import { takeIntent } from "../lib/intents";
import { parseModelIntent } from "../lib/nav";
import { deferred } from "../test/deferred";
import { engines, engineRuns, results, profiles, library, presence } from "../test/fixtures";
import Dashboard from "./Dashboard";

const server = engines[1];
const other = { ...server, base_url: "http://127.0.0.1:8273" };
const saved = { ...profiles[0], name: "Private-profile", engine: server.kind, model: library[0].path };
const starts: StartedEngine[] = [server, other].map((s, i) => ({
  launch_id: "test-launch-" + i, profile: i ? "second" : saved.name, base_url: s.base_url, engine: s.kind, pid: 123 + i, command: [],
}));
const runs = starts.map((s) => ({ ...engineRuns[0], base_url: s.base_url, key: s.profile, pid: s.pid }));
const snapshot = { detected: [server, other], started: starts, runs, presence: null };
const button = (name: string) => screen.getByRole("button", { name });
const article = async (name: string) => within(await screen.findByRole("article", { name }));

describe("Dashboard context", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("confirms and rechecks exactly one local owner when two servers share an engine", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(api.enginesSnapshot).mockResolvedValueOnce(snapshot);
    vi.mocked(api.enginesStarted).mockResolvedValueOnce(starts);
    vi.mocked(api.profilesList).mockResolvedValueOnce([saved]);
    const navigate = vi.fn();
    render(<Dashboard onNavigate={navigate} />);
    const [one, two] = await screen.findAllByRole("article", { name: "llama.cpp dashboard" });
    expect(one).toHaveTextContent(saved.name);
    expect(two).toHaveTextContent("second");
    await userEvent.click(await within(one).findByRole("button", { name: "Saved profile" }));
    expect(navigate).toHaveBeenCalledWith("profiles");
    expect(takeIntent("profiles")).toBe("select:" + saved.name);
    await userEvent.click(within(one).getByRole("button", { name: "Stop llama.cpp" }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("127.0.0.1:8080"));
    expect(api.engineStopConfirmed).toHaveBeenCalledWith(saved.name, starts[0].launch_id);
    expect(api.engineStopConfirmed).toHaveBeenCalledOnce();
    expect(api.engineStop).not.toHaveBeenCalled();
    expect(api.engineStart).not.toHaveBeenCalled();
  });

  it("never falls back to stopping by key when a launch ID changes with a reused PID", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(api.enginesSnapshot).mockResolvedValueOnce({ ...snapshot, started: [starts[0], { ...starts[1], launch_id: null }] });
    vi.mocked(api.enginesStarted).mockResolvedValueOnce([{ ...starts[0], launch_id: "replacement" }]);
    render(<Dashboard />);
    await userEvent.click(await screen.findByRole("button", { name: "Stop llama.cpp" }));
    expect(await screen.findByText(/running profile changed/i)).toBeVisible();
    expect(api.engineStop).not.toHaveBeenCalled();
    expect(api.engineStopConfirmed).not.toHaveBeenCalled();
  });

  it("omits Stop for missing PIDs and withholds ambiguous history across loopback interfaces", async () => {
    const ipv6 = "http://[::1]:8080";
    const started = starts.map((s, i) => ({ ...s, pid: i ? null : 0, base_url: i ? ipv6 : s.base_url }));
    vi.mocked(api.enginesSnapshot).mockResolvedValueOnce({
      ...snapshot, started, detected: [server, { ...server, base_url: ipv6 }],
      runs: runs.map((r, i) => ({ ...r, pid: started[i].pid, base_url: started[i].base_url })),
    });
    render(<Dashboard onNavigate={vi.fn()} />);
    const loaded = await article("Loaded model history");
    expect(loaded.getAllByText(/Several servers share this port/)).toHaveLength(2);
    expect(loaded.queryByText("Review latest")).toBeNull();
    expect(screen.queryByText("Stop llama.cpp")).toBeNull();
    expect(loaded.getAllByRole("button", { name: "Prepare benchmark" })).toHaveLength(2);
  });

  it("never stops a replaced owner or a cancelled selection", async () => {
    vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.mocked(api.enginesSnapshot).mockResolvedValueOnce(snapshot);
    vi.mocked(api.enginesStarted).mockResolvedValueOnce([{ ...starts[0], pid: 456 }]);
    render(<Dashboard />);
    const [one] = await screen.findAllByRole("button", { name: "Stop llama.cpp" });
    await userEvent.click(one);
    expect(api.enginesStarted).not.toHaveBeenCalled();
    await userEvent.click(one);
    expect(await screen.findByText(/running profile changed/i)).toBeVisible();
    expect(api.engineStop).not.toHaveBeenCalled();
    expect(api.engineStopConfirmed).not.toHaveBeenCalled();
  });

  it("shows matched history only at the saved local port and links to the correct report or prefilled form", async () => {
    const live = { ...server, version: "b11765" };
    vi.mocked(api.enginesSnapshot).mockResolvedValueOnce({ ...snapshot, detected: [live, other] });
    const navigate = vi.fn();
    render(<Dashboard onNavigate={navigate} />);
    const loaded = await article("Loaded model history");
    expect(await loaded.findByText("Latest match")).toBeVisible();
    expect(loaded.getByText("No matching local run")).toBeVisible();
    expect(loaded.getByText(/Build differs.*b11541 to b11765/)).toBeVisible();
    expect(loaded.getByText("Slots unknown")).toBeVisible();
    expect(loaded.getByText(/Thinking default requested.*unknown observed/)).toBeVisible();
    await userEvent.click(loaded.getByRole("button", { name: "Review latest" }));
    expect(navigate).toHaveBeenCalledWith("benchmarks");
    expect(takeIntent("benchmarks")).toBe("result:" + results[1].id);
    await userEvent.click(loaded.getAllByRole("button", { name: "Prepare benchmark" })[1]);
    expect(parseModelIntent(takeIntent("benchmarks"))).toEqual({ engine_url: other.base_url, model: server.models[0].id });
    expect(api.resultsList).not.toHaveBeenCalled();
    expect(api.benchRun).not.toHaveBeenCalled();
  });

  it("removes actionable targets on stale, remote or contradictory readings", async () => {
    const live: EngineStatus = { ...server, models: [{ ...server.models[0], loaded: false }] };
    const remote = { ...server, base_url: "https://user:server-key@private.invalid:8080/path?key=secret" };
    vi.mocked(api.enginesSnapshot).mockResolvedValueOnce({
      ...snapshot, detected: [live, remote], presence: { ...presence, engines: [presence.engines[1], { ...presence.engines[1], base_url: remote.base_url }] },
    }).mockRejectedValueOnce("connection refused");
    const { container } = render(<Dashboard onNavigate={vi.fn()} />);
    const loaded = await article("Loaded model history");
    expect(loaded.queryByText("Prepare benchmark")).toBeNull();
    expect(container.innerHTML).not.toMatch(/server-key|[?]key=secret/);
    await userEvent.click(button("Refresh"));
    expect(await screen.findByText(/server status is unavailable/i)).toBeVisible();
    expect(button("Stop llama.cpp")).toBeDisabled();
  });

  it("keeps locked servers distinct from idle servers in private view", async () => {
    const locked = { ...presence.engines[0], server: "locked" as const, label: "Needs an API key", tone: "warn" as const };
    vi.mocked(api.enginesSnapshot).mockResolvedValueOnce({ ...snapshot, presence: { ...presence, engines: [locked] } });
    render(<Dashboard onNavigate={vi.fn()} />);
    await userEvent.click(button("Hide private details"));
    expect(await screen.findByText("Needs an API key")).toBeVisible();
    expect(screen.queryByText("Load a model")).toBeNull();
    expect(screen.queryByText("None loaded")).toBeNull();
    expect(screen.getByText("Model status unknown")).toBeVisible();
  });

  it("triages thinking and validity separately and links the exact saved row", async () => {
    vi.mocked(api.resultsSummaries).mockResolvedValueOnce([
      { ...results[0], profile: profiles[0], thinking_forced: true }, results[1],
    ]);
    render(<Dashboard onNavigate={vi.fn()} />);
    const review = await article("Saved run review");
    const filter = await review.findByLabelText("Review filter");
    await userEvent.selectOptions(filter, "Thinking issues");
    expect(review.getByText("Check thinking")).toBeVisible();
    expect(review.getByText("Slots 4 configured")).toBeVisible();
    expect(review.queryByText("noisy")).toBeNull();
    await userEvent.click(review.getByRole("button", { name: "Open report" }));
    expect(takeIntent("benchmarks")).toBe("result:" + results[0].id);
    await userEvent.selectOptions(filter, "Scenario errors");
    expect(review.getByText("1 scenario error")).toBeVisible();
    expect(review.queryByText("Check thinking")).toBeNull();
    expect(review.getByText("noisy")).toBeVisible();
  });

  it("links profile checks and incomplete sets without claiming every scanned part is usable", async () => {
    const incomplete = { ...library[0], shards: 1, shards_expected: 2 };
    const unlinked = { ...library[0], path: "/models/B.gguf", file_name: "B.gguf" };
    const outside = { ...saved, model: "/elsewhere/B.gguf", name: "moved" };
    vi.mocked(api.libraryScan).mockResolvedValueOnce([incomplete, unlinked, library[1], library[2]]);
    vi.mocked(api.profilesList).mockResolvedValueOnce([saved, outside]);
    const navigate = vi.fn();
    render(<Dashboard onNavigate={navigate} />);
    const files = await article("Model library summary");
    expect(await files.findByText("1 complete GGUF set")).toBeVisible();
    expect(files.getByText("1 of 2 parts")).toBeVisible();
    expect(files.getByText(/1 projector and 1 extra part/)).toBeVisible();
    await userEvent.click(files.getByLabelText(/without a saved profile path/));
    await userEvent.click(files.getByRole("button", { name: "Inspect file" }));
    expect(takeIntent("models")).toBe("select:" + unlinked.path);
    const checks = await article("Profile file checks");
    expect(checks.getByText("Incomplete")).toBeVisible();
    expect(checks.getByText("Outside scan")).toBeVisible();
    await userEvent.click(checks.getAllByRole("button", { name: "Review profile" })[1]);
    expect(takeIntent("profiles")).toBe("select:moved");
    expect(api.profileSave).not.toHaveBeenCalled();
    expect(api.engineStart).not.toHaveBeenCalled();
  });

  it("keeps local scans independent, retries only a failed resource and discards superseded responses", async () => {
    const delayed = deferred<typeof results>();
    const release = deferred<Awaited<ReturnType<typeof api.engineUpdates>>>();
    vi.mocked(api.engineUpdates).mockReturnValueOnce(release.promise);
    vi.mocked(api.resultsSummaries).mockReturnValueOnce(delayed.promise).mockResolvedValueOnce([]);
    vi.mocked(api.libraryScan).mockResolvedValueOnce(library).mockRejectedValueOnce("private failure");
    render(<Dashboard onNavigate={vi.fn()} />);
    const files = await article("Model library summary");
    expect(await files.findByText(library[0].file_name)).toBeVisible();
    await userEvent.click(button("Refresh"));
    expect(await screen.findByText(/Library could not be read/)).toBeVisible();
    expect(files.getByRole("button", { name: "Inspect file" })).toBeDisabled();
    expect(screen.getByText("No saved benchmarks yet.")).toBeVisible();
    await userEvent.click(button("Retry library"));
    await waitFor(() => expect(files.getByRole("button", { name: "Inspect file" })).toBeEnabled());
    await act(async () => { delayed.resolve(results); release.resolve([]); });
    expect(api.libraryScan).toHaveBeenCalledTimes(3);
    expect(api.resultsSummaries).toHaveBeenCalledTimes(2);
    expect(screen.getByText("No saved benchmarks yet.")).toBeVisible();
  });

  it("does not turn unavailable data into an empty library or missing benchmark", async () => {
    vi.mocked(api.libraryScan).mockRejectedValueOnce("failed");
    vi.mocked(api.profilesList).mockRejectedValueOnce("failed");
    vi.mocked(api.resultsSummaries).mockRejectedValueOnce("failed");
    render(<Dashboard onNavigate={vi.fn()} />);
    expect(await screen.findByText(/History could not be read/)).toBeVisible();
    expect(screen.getByText(/Library could not be read/)).toBeVisible();
    expect(screen.getByText(/Profiles could not be read/)).toBeVisible();
    expect(screen.queryByText(/No model files found|No matching local run|No saved benchmarks yet|Outside scan/)).toBeNull();
  });

  it("persists only a privacy preference and removes identifiers from visible text and attributes", async () => {
    vi.mocked(api.enginesSnapshot).mockResolvedValueOnce({ ...snapshot, presence });
    vi.mocked(api.profilesList).mockResolvedValueOnce([saved]);
    vi.mocked(api.engineUpdates).mockResolvedValueOnce([{
      kind: "llamacpp", name: "llama.cpp", installed: "private-build", latest: "private-new", state: "update_available",
      source: "private-source", release_url: "https://private.invalid/releases",
    }]);
    const { container, unmount } = render(<Dashboard onNavigate={vi.fn()} />);
    await screen.findByText("Private-profile");
    await userEvent.click(button("Hide private details"));
    expect(container.innerHTML).not.toMatch(/private-profile|private-build|private-new|private-source|private.invalid|127\.0\.0\.1|local-coder|qwen3/i);
    expect(screen.queryByRole("button", { name: /Stop llama/ })).toBeNull();
    expect(localStorage.getItem("anvil.dashboard.private")).toBe("true");
    unmount();
    render(<Dashboard />);
    expect(button("Show private details")).toBeVisible();
    await userEvent.click(button("Show private details"));
    expect((await article("Loaded model history")).getByText("local-coder")).toBeVisible();
  });
});
