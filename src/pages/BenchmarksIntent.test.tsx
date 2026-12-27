import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockBenchApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), benchApi: mockBenchApi() };
});

import { api, benchApi } from "../lib/api";
import { results } from "../test/fixtures";
import { deferred } from "../test/deferred";
import Benchmarks from "./Benchmarks";
import { setIntent, takeIntent } from "../lib/intents";
import { modelIntent } from "../lib/nav";

describe("Saved result shortcuts", () => {
  beforeEach(() => vi.clearAllMocks());

  it("checks the current list before opening the requested result once", async () => {
    const pending = deferred<typeof results>();
    vi.mocked(api.resultsList).mockReturnValueOnce(pending.promise);
    setIntent("benchmarks", `result:${results[1].id}`);
    render(<Benchmarks />);
    await waitFor(() => expect(api.resultsList).toHaveBeenCalledOnce());
    expect(api.resultMarkdown).not.toHaveBeenCalled();
    await act(async () => pending.resolve(results));
    expect(await screen.findByRole("dialog")).toHaveTextContent(results[1].model);
    expect(api.resultMarkdown).toHaveBeenCalledWith(results[1].id, null);
    expect(takeIntent("benchmarks")).toBeNull();
    expect(api.benchRun).not.toHaveBeenCalled();
  });

  it("opens a repeated run for explicit review without starting a benchmark", async () => {
    vi.mocked(api.resultsList).mockResolvedValueOnce([...results]);
    setIntent("benchmarks", `repeat:${results[0].id}`);
    render(<Benchmarks />);
    expect(await screen.findByRole("dialog", { name: "Repeat this test" })).toBeVisible();
    await waitFor(() => expect(benchApi.repeatPreview).toHaveBeenCalledWith(results[0].id));
    expect(benchApi.repeatStart).not.toHaveBeenCalled();
    expect(api.benchRun).not.toHaveBeenCalled();
  });

  it("does not fall back to the latest baseline when a repeat target was deleted", async () => {
    vi.mocked(api.resultsList).mockResolvedValueOnce([...results]);
    setIntent("benchmarks", "repeat:deleted");
    render(<Benchmarks />);
    expect(await screen.findByText(/saved result is unavailable/i)).toBeVisible();
    expect(benchApi.repeatPreview).not.toHaveBeenCalled();
    expect(benchApi.repeatStart).not.toHaveBeenCalled();
  });

  it.each([
    ["deleted", results[1].id, [results[0]]],
    ["duplicate", results[0].id, [results[0], results[0]]],
    ["empty", "", results],
    ["unlisted", "/private/path", results],
  ] as const)("rejects a %s ID without opening another result", async (_, id, history) => {
    vi.mocked(api.resultsList).mockResolvedValueOnce([...history]);
    setIntent("benchmarks", `result:${id}`);
    render(<Benchmarks />);
    expect(await screen.findByText(/saved result is unavailable/i)).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.resultMarkdown).not.toHaveBeenCalled();
    expect(api.benchRun).not.toHaveBeenCalled();
  });

  it("lets a newer model choice supersede a pending result request", async () => {
    const pending = deferred<typeof results>();
    vi.mocked(api.resultsList).mockReturnValueOnce(pending.promise);
    setIntent("benchmarks", `result:${results[0].id}`);
    render(<Benchmarks />);
    act(() => setIntent("benchmarks", modelIntent({ engine_url: "http://127.0.0.1:8080", model: "local-coder" })));
    await act(async () => pending.resolve(results));
    expect(screen.getByLabelText(/^model/i)).toHaveValue("local-coder");
    expect(api.resultMarkdown).not.toHaveBeenCalled();
  });
});
