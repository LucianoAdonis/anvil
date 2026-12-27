import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});

import { api, type HardwareReading, type ResourceReport } from "../../lib/api";
import { previewCheck } from "../../lib/previewCheck";
import { deferred } from "../../test/deferred";
import HardwareChecks from "./HardwareChecks";

function fixture(available: number | null = 12, programs = false) {
  const data = previewCheck({ action: "read", programs }) as HardwareReading;
  data.snapshot.available_mib = available == null ? null : available * 1024;
  return data;
}

const button = (name: string) => screen.getByRole("button", { name });
const input = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function take(reading: HardwareReading) {
  vi.mocked(api.hardwareReading).mockResolvedValueOnce(reading);
  await userEvent.click(button("Take reading"));
  await screen.findByRole("table", { name: "Resource comparison" });
}
const table = () => within(screen.getByRole("table", { name: "Resource comparison" }));

describe("Hardware benchmark conditions", () => {
  beforeEach(() => vi.clearAllMocks());

  it("samples on demand, requires opt-in for programs and keeps raw findings out of reviews and copies", async () => {
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    render(<HardwareChecks />);
    expect(api.hardwareReading).not.toHaveBeenCalled();
    await take(fixture());
    expect(api.hardwareReading).toHaveBeenLastCalledWith(false);
    expect(screen.queryByText(/chrome.exe/)).toBeNull();
    await user.click(screen.getByLabelText("Include background programs"));
    await take(fixture(10, true));
    expect(api.hardwareReading).toHaveBeenLastCalledWith(true);
    await user.click(screen.getByText("Background programs"));
    expect(screen.getByText("chrome.exe")).toBeVisible();
    expect(screen.getByText("LOP-Win64-Shipping.exe")).toBeVisible();
    expect(JSON.stringify(vi.mocked(api.hardwareReview).mock.calls)).not.toMatch(/RTX|chrome|LOP|pid|private/);
    await user.click(screen.getByText("Redacted report"));
    const report = screen.getByLabelText("Redacted hardware report");
    expect(report).not.toHaveTextContent(/chrome|LOP|RTX|private|GPU name|pid/i);
    expect(write).not.toHaveBeenCalled();
    await user.click(button("Copy redacted report"));
    expect(write).toHaveBeenCalledWith(report.textContent);
    expect(JSON.parse(write.mock.calls[0][0]).samples).toHaveLength(2);
    write.mockRestore();
  });

  it("rechecks editable limits across readings without resampling, tracking misses and unknowns separately", async () => {
    render(<HardwareChecks />);
    await take(fixture(12));
    await take(fixture(null));
    await take(fixture(9));
    await userEvent.click(screen.getByText("Set limits"));
    input("Minimum RAM available (GiB)", "12");
    expect(await screen.findByText("1 met · 1 missed · 1 incomplete")).toBeVisible();
    expect(await screen.findByText(/free up system memory/i)).toBeVisible();
    const ram = table().getByRole("row", { name: /Available RAM/ });
    expect(ram).toHaveTextContent("−3");
    expect(ram).toHaveTextContent("9 to 12");
    expect(api.hardwareReading).toHaveBeenCalledTimes(3);
    await userEvent.click(screen.getByText("Reading history"));
    await userEvent.click(screen.getByLabelText("Use reading 2 as reference"));
    await waitFor(() => expect(table().getByRole("row", { name: /Available RAM/ })).toHaveTextContent("Unknown"));
    expect(api.hardwareReading).toHaveBeenCalledTimes(3);
  });

  it("keeps cards separate and does not add shared GPU capacity to RAM", async () => {
    const a = fixture();
    a.cards.push("Shared adapter", "Small card");
    const first = a.snapshot.adapters[0];
    a.snapshot.adapters.push({ ...first, shared: true, free_mib: null }, { ...first, free_mib: 512 });
    render(<HardwareChecks />);
    await take(a);
    await userEvent.click(screen.getByText("Set limits"));
    input("Minimum free VRAM (GiB)", "2");
    expect(await screen.findByText("1 met · 0 missed · 0 incomplete")).toBeVisible();
    await userEvent.selectOptions(screen.getByLabelText("Adapter to check"), "1");
    expect(await screen.findByText("0 met · 0 missed · 1 incomplete")).toBeVisible();
    expect(screen.getByText(/shares system RAM/)).toBeVisible();
    await userEvent.selectOptions(screen.getByLabelText("Adapter to check"), "2");
    expect(await screen.findByText("0 met · 1 missed · 0 incomplete")).toBeVisible();
    expect(table().getByRole("row", { name: /Free VRAM/ })).toHaveTextContent("0.5");
    expect(api.hardwareReading).toHaveBeenCalledOnce();
  });

  it("shows power source and plan changes from the chosen baseline", async () => {
    const a = fixture();
    const b = fixture();
    a.snapshot.plan = "balanced";
    a.snapshot.battery = false;
    b.snapshot.plan = "power_saver";
    b.snapshot.battery = true;
    render(<HardwareChecks />);
    await take(a);
    await take(b);
    expect(screen.getByText(/Balanced to Power saver/)).toBeVisible();
    await userEvent.click(screen.getByText("Set limits"));
    await userEvent.click(screen.getByLabelText("Require AC power"));
    expect(await screen.findByText("1 met · 1 missed · 0 incomplete")).toBeVisible();
    expect(screen.getByText(/connect AC power/i)).toBeVisible();
  });

  it("does not apply stale pending evaluations after an input changes or the user clears the series", async () => {
    render(<HardwareChecks />);
    await take(fixture());
    await userEvent.click(screen.getByText("Set limits"));
    const pending = deferred<ResourceReport>();
    vi.mocked(api.hardwareReview).mockReturnValueOnce(pending.promise);
    input("Maximum GPU load (%)", "0");
    await waitFor(() => expect(api.hardwareReview).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("Redacted report")).toBeNull();
    input("Maximum GPU load (%)", "130");
    expect(screen.getByText(/from 0 to 100/)).toBeVisible();
    await act(async () => pending.resolve({ checks: [], series: [], redacted: "expired" }));
    expect(screen.queryByText("Redacted report")).toBeNull();
    await userEvent.click(button("Reset limits"));
    await screen.findByText("Redacted report");
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(true);
    await userEvent.click(button("Clear readings"));
    expect(screen.queryByText("Redacted report")).toBeNull();
    expect(screen.queryByText("Reading history")).toBeNull();
    expect(localStorage.length).toBe(0);
    confirm.mockRestore();
  });

  it("retains readings when a refresh fails, without presenting them as new", async () => {
    render(<HardwareChecks />);
    await take(fixture());
    vi.mocked(api.hardwareReading).mockRejectedValueOnce(new Error("/Users/private"));
    await userEvent.click(button("Take reading"));
    expect(await screen.findByText(/still shows the last successful reading/i)).toBeVisible();
    expect(table().getByRole("row", { name: /Available RAM/ })).toHaveTextContent("12");
    expect(document.body.textContent).not.toMatch(/Users\/private/);
  });

  it("requires a new series if adapter identity changes", async () => {
    render(<HardwareChecks />);
    await take(fixture());
    const other = fixture(8);
    other.cards[0] = "Different card";
    await take(other);
    expect(screen.getByText(/configuration changed/i)).toBeVisible();
    expect(vi.mocked(api.hardwareReview).mock.calls.at(-1)?.[0].samples).toHaveLength(1);
    expect(table().getByRole("row", { name: /Available RAM/ })).toHaveTextContent("12");
    expect(api.hardwareReview).toHaveBeenCalledOnce();
  });

  it("warns before clearing and bounds history without silently dropping previous readings", async () => {
    render(<HardwareChecks />);
    for (let n = 0; n < 12; n++) await take(fixture(5 + n));
    expect(button("Take reading")).toBeDisabled();
    expect(screen.getByText(/12 readings are in use/i)).toBeVisible();
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    await userEvent.click(button("Clear readings"));
    expect(table().getByRole("row", { name: /Available RAM/ })).toHaveTextContent("5 to 16");
    expect(api.hardwareReading).toHaveBeenCalledTimes(12);
    confirm.mockRestore();
  });

  it("keeps the report text selectable if the clipboard is unavailable", async () => {
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("clipboard unavailable"));
    render(<HardwareChecks />);
    await take(fixture());
    await user.click(screen.getByText("Redacted report"));
    await user.click(button("Copy redacted report"));
    expect(await screen.findByText(/select the text above/i)).toBeVisible();
    expect(screen.getByLabelText("Redacted hardware report")).toBeVisible();
    write.mockRestore();
  });

  it("supports CPU-only machines and retries failed analysis without a second hardware call", async () => {
    const a = fixture();
    a.cards = [];
    a.snapshot.adapters = [];
    vi.mocked(api.hardwareReading).mockResolvedValueOnce(a);
    vi.mocked(api.hardwareReview).mockRejectedValueOnce(new Error("failure"));
    render(<HardwareChecks />);
    await userEvent.click(button("Take reading"));
    await userEvent.click(await screen.findByRole("button", { name: "Retry analysis" }));
    await screen.findByRole("table", { name: "Resource comparison" });
    expect(table().queryByText("Free VRAM")).toBeNull();
    expect(screen.queryByLabelText("Adapter to check")).toBeNull();
    expect(api.hardwareReading).toHaveBeenCalledOnce();
  });
});
