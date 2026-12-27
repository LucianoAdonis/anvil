import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { api, type WorkloadPlan } from "../../lib/api";
import { SIM } from "../../lib/simulator";
import { previewWorkload } from "../../lib/previewWorkload";
import { deferred } from "../../test/deferred";
import { WorkloadPlanner } from "./WorkloadPlanner";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});

const machine = (id: string) => SIM.machines.find((m) => m.id === id)!;
function Example({ ids = ["rtx-4090-24", "m1-8c-16gb"], preset = "8b", start }: { ids?: string[]; preset?: string; start?: string }) {
  const model = SIM.models.find((m) => m.id === preset)!;
  const [quant, onQuant] = useState(start ?? model.quant);
  return <WorkloadPlanner model={model} quant={quant} rows={ids.map(machine)}
    engines={SIM.engines.filter((e) => e.id === "llamacpp" || e.id === "mlx")} thisPc={null} onQuant={onQuant} />;
}

const click = (text: string | RegExp) => fireEvent.click(screen.getByRole("button", { name: text }));
const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const request = () => vi.mocked(api.workloadPlan).mock.lastCall![0];
async function open() {
  click("Plan response time");
  await screen.findByText("First complete reply");
}

describe("Offline workload planner", () => {
  beforeEach(() => vi.clearAllMocks());

  it("separates first-request stages and sends only numbers and session mode to the command", async () => {
    render(<Example />);
    expect(api.workloadPlan).not.toHaveBeenCalled();
    await open();
    expect(request()).toEqual({
      answer: 256, thinking: 0, prefix: 0, prompt: 512, turns: 1, deadline_s: 10, conversation: false,
      rates: expect.any(Array),
    });
    expect(request().rates[0]).toEqual({ prefill: [6899, 6899], decode: [127.7, 127.7] });
    expect(JSON.stringify(request())).not.toMatch(/RTX|llama|Studio|https|M1/);
    expect(screen.getAllByRole("link", { name: "measured" })).toHaveLength(2);
    expect(screen.getByRole("status")).toHaveTextContent("2.08 s");
    set("Hidden thinking", "128");
    expect(await screen.findByText("Think · 1 s")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("3.08 s");
    expect(screen.getByRole("status")).toHaveTextContent("Read input · 74 ms");
    click("Reset workload");
    expect(await screen.findByText("Think · 0 s")).toBeInTheDocument();
  });

  it("applies a whole-token deadline budget and explains when a single faster stage cannot help", async () => {
    render(<Example />);
    await open();
    click("Use 1,267 tokens at slower rates");
    await screen.findByText("Within target");
    expect(screen.getByLabelText("Visible reply")).toHaveValue(1267);
    set("First reply target (s)", "0.01");
    await screen.findByText("Over target");
    expect(screen.queryByRole("button", { name: /at slower rates/ })).toBeNull();
    fireEvent.click(screen.getByText("Speed needed to meet this target"));
    expect(screen.getAllByText(/other stage already takes the whole target/)).toHaveLength(2);
    set("First reply target (s)", "12");
    expect(await screen.findByText(/Writing alone · [0-9.]+ tok\/s/)).toBeInTheDocument();
  });

  it("gives independent jobs only the shared prefix discount, then replays visible history in a chat", async () => {
    render(<Example />);
    await open();
    set("Shared prefix", "128");
    set("Requests", "3");
    expect(await screen.findByText("3 independent requests")).toBeInTheDocument();
    expect(screen.getByText("1,920 input tokens")).toBeInTheDocument();
    expect(screen.getByText("256 input tokens reused")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Continue one conversation"));
    await screen.findByText("3 conversation turns");
    expect(screen.getByText("4,224 input tokens")).toBeInTheDocument();
    expect(screen.getByText("2,560 input tokens reused")).toBeInTheDocument();
    expect(screen.getByText(/Last reply with a full reread/)).toHaveTextContent("from 640 to 2,176 tokens");
    expect(screen.getByText(/Peak context/)).toHaveTextContent("2,432 of 8,192");
  });

  it("withholds projections outside 8K and restores only the turns that fit", async () => {
    render(<Example />);
    await open();
    set("Requests", "20");
    fireEvent.click(screen.getByLabelText("Continue one conversation"));
    await screen.findByText(/needs 15,360 tokens/);
    expect(screen.queryByText("First complete reply")).toBeNull();
    click("Use 10 fitting turns");
    await screen.findByText("10 conversation turns");
    set("Shared prefix", "8192");
    await screen.findByText(/Even the first request/);
    expect(screen.queryByRole("button", { name: /fitting turns/ })).toBeNull();
    expect(screen.queryByText(/Explore other quants/)).toBeNull();
  });

  it("shortlists by first-reply feasibility and evidence, honoring available columns and fit", async () => {
    render(<Example ids={["rtx-4090-24", "m1-8c-16gb", "m1-8c-8gb"]} />);
    await open();
    click("Find setups by target");
    const table = within(screen.getByRole("table", { name: /Setups by first/ }));
    expect(table.getAllByRole("button")).toHaveLength(3);
    expect(table.queryByText(/8 GB ·/)).toBeNull();
    expect(table.queryByText(/LM Studio/)).toBeNull();
    set("Rate sources", "measured");
    expect(table.getAllByRole("button")).toHaveLength(1);
    set("First reply", "over");
    expect(screen.getByText(/0 of 3 setups match/)).toBeInTheDocument();
    set("First reply", "any");
    set("Rate sources", "any");
    click(/M1 .* · MLX/);
    await screen.findByText("First complete reply");
    expect(screen.getByLabelText("Reference engine")).toHaveValue("mlx");
    expect(screen.getByLabelText("Reference machine")).toHaveFocus();
    expect(screen.getByLabelText("Reference machine")).toHaveValue("m1-8c-16gb");
  });

  it("discloses reference-format differences and retains panel filters through recalculations", async () => {
    render(<Example ids={["cpu-ddr5"]} />);
    await open();
    expect(screen.getByText(/Reference measurements may use/)).toHaveTextContent("Q4_0");
    click("Find setups by target");
    set("Rate sources", "decode");
    set("First reply", "over");
    set("New input", "");
    expect(screen.queryByRole("table")).toBeNull();
    set("New input", "160");
    await screen.findByText("First complete reply");
    expect(screen.getByLabelText("Rate sources")).toHaveValue("decode");
    expect(screen.getByLabelText("First reply")).toHaveValue("over");
    expect(screen.getByText(/Measured and reported sources can use/)).toBeInTheDocument();
  });

  it("marks unsupported quants, switches the table quant and drops default-quant measurements", async () => {
    render(<Example ids={["m1-8c-8gb"]} start="Q2_K" />);
    await open();
    click("Explore other quants");
    const table = within(screen.getByRole("table", { name: /Quant estimates/ }));
    expect(table.getByText("Q8_0").closest("tr")).toHaveTextContent("Won't fit");
    expect(table.queryByRole("button", { name: "Q8_0" })).toBeNull();
    click("IQ2_XXS");
    await screen.findByText("First complete reply");
    expect(screen.getByText(/8B dense · IQ2_XXS/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "measured" })).toBeNull();
  });

  it("omits alternative quants for a native-only model and discloses mixed rate sources", async () => {
    const view = render(<Example preset="gptoss20" />);
    await open();
    expect(screen.queryByText("Explore other quants")).toBeNull();
    view.rerender(<Example key="mixed" preset="27b" ids={["rtx-5090-32"]} />);
    await open();
    expect(screen.getAllByRole("link", { name: "measured" })).toHaveLength(1);
    expect(screen.getByText(/tok\/s · estimate/)).toHaveTextContent("Reading");
  });

  it("handles no viable setup without sending a partial request", () => {
    render(<Example ids={["m1-8c-8gb"]} />);
    click("Plan response time");
    expect(screen.getByText(/No visible setup/)).toBeInTheDocument();
    expect(api.workloadPlan).not.toHaveBeenCalled();
  });

  it("clears stale results and keeps blank, fractional or out-of-range inputs local", async () => {
    render(<Example />);
    await open();
    for (const input of ["", "0", "1.1", "8193"]) {
      set("New input", input);
      expect(screen.getByRole("alert")).toHaveTextContent("whole number from 1 to 8192");
      expect(screen.queryByText("First complete reply")).toBeNull();
    }
    expect(api.workloadPlan).toHaveBeenCalledTimes(1);
    set("New input", "128");
    await screen.findByText("First complete reply");
    expect(request().prompt).toBe(128);
  });

  it("ignores a late result and retries a failed calculation without losing the workload", async () => {
    const old = deferred<WorkloadPlan>();
    vi.mocked(api.workloadPlan).mockReturnValueOnce(old.promise);
    render(<Example />);
    click("Plan response time");
    const previous = request();
    set("First reply target (s)", "0.5");
    await screen.findByText("Over target");
    await act(async () => old.resolve(previewWorkload(previous)));
    expect(screen.getByText("Over target")).toBeInTheDocument();
    vi.mocked(api.workloadPlan).mockRejectedValueOnce(new Error("local bridge failed"));
    set("Visible reply", "132");
    await screen.findByRole("alert");
    click("Retry");
    await screen.findByText("First complete reply");
    expect(request().answer).toBe(132);
  });
});
