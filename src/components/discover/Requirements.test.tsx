import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { api, type HubView } from "../../lib/api";
import { previewHub } from "../../lib/previewHub";
import { hubView } from "../../test/fixtures";
import { deferred } from "../../test/deferred";
import Discover from "../../pages/Discover";

vi.mock("../../lib/api", async orig => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});
const open = () => fireEvent.click(screen.getByText(/^Model and file requirements/));
const input = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const model = "Qwen3.8 27B";
const list = () => screen.findByRole("heading", { name: model });
const key = "anvil.discover.requirements.v1";
describe("Discover requirements", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.hubModels).mockImplementation(async filter => previewHub(hubView, filter));
  });
  afterEach(() => { localStorage.removeItem(key); });

  it("filters variants and lets one requirement go without resetting the others", async () => {
    render(<Discover />);
    await list();
    open();
    input("Engine listing", "lmstudio");
    input("GPU fit", "headroom");
    input("Quantization", "Q8_0");
    expect(await screen.findByText(/No models match/)).toBeVisible();
    click("GPU fit (+1 model)");
    await list();
    expect(screen.getByRole("button", { name: "Download Qwen3.8 27B Q8_0" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Download Qwen3.8 27B UD-Q4_K_XL" })).toBeNull();
    expect(screen.getByLabelText("Engine listing")).toHaveValue("lmstudio");
    click("Clear requirements");
    await list();
    expect(screen.getByRole("button", { name: "Download Qwen3.8 27B UD-Q4_K_XL" })).toBeVisible();
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
  });

  it("uses the selected context scope, limits file sizes and exposes local status", async () => {
    render(<Discover />);
    await list();
    open();
    input("Minimum context", "65536");
    input("Local files", "complete");
    input("Maximum GGUF size", String(24 * 1024 ** 3));
    expect(await screen.findByRole("heading", { name: "Qwen3.6 35B A3B" })).toBeVisible();
    fireEvent.click(screen.getByLabelText("Use suggested starting context"));
    await screen.findByText(/No models match/);
    click("Minimum context (+1 model)");
    await screen.findByRole("heading", { name: "Qwen3.6 35B A3B" });
    expect(screen.getByLabelText("Use suggested starting context")).not.toBeChecked();
    expect(screen.getByLabelText("Use suggested starting context")).toBeDisabled();
  });

  it("saves only the chosen criteria and restores them explicitly", async () => {
    const first = render(<Discover />);
    await list();
    open();
    input("Search models", "private-search");
    input("Thinking mode", "hybrid");
    fireEvent.click(screen.getByLabelText("Comparable index score"));
    click("Save requirements locally");
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ thinking: "hybrid", scored: true });
    first.unmount();
    render(<Discover />);
    await list();
    open();
    expect(screen.getByLabelText("Thinking mode")).toHaveValue("");
    click("Apply saved");
    expect(screen.getByLabelText("Thinking mode")).toHaveValue("hybrid");
    expect(screen.getByLabelText("Comparable index score")).toBeChecked();
    click("Forget saved");
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("ignores malformed saved choices and does not trust inherited fields", async () => {
    localStorage.setItem(key, '{"quant":"private/path","constructor":"test"}');
    render(<Discover />);
    await list();
    open();
    expect(screen.queryByRole("button", { name: "Apply saved" })).toBeNull();
    expect(document.body.textContent).not.toContain("private/path");
  });

  it("hides old actions across A-B-A races, failures and retry", async () => {
    render(<Discover />);
    await list();
    const lookup = () => screen.queryByRole("button", { name: "Download Qwen3.8 27B Q8_0" });
    const b = deferred<HubView>();
    const a = deferred<HubView>();
    vi.mocked(api.hubModels).mockReturnValueOnce(b.promise).mockReturnValueOnce(a.promise);
    input("Search models", "gpt");
    input("Search models", "");
    expect(lookup()).toBeNull();
    await act(async () => b.resolve(hubView));
    expect(lookup()).toBeNull();
    await act(async () => a.reject(new Error("catalog unavailable")));
    expect(lookup()).toBeNull();
    click("Retry catalog");
    await waitFor(() => expect(lookup()).toBeVisible());
    expect(api.downloadEnqueue).not.toHaveBeenCalled();
  });
});
