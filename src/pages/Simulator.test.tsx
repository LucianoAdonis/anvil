import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import { setIntent } from "../lib/intents";
import { NavContext } from "../lib/nav";
import { feelIntent } from "../lib/simulator";
import { results } from "../test/fixtures";
import { FeelLink, ResultFeelLink } from "../components/simulator/FeelLink";
import { SpeedFeel } from "../components/simulator/SpeedFeel";
import Simulator from "./Simulator";

const rowOf = (name: string | RegExp) => screen.getByRole("rowheader", { name }).closest("tr") as HTMLElement;
const columnIndex = (label: string) => screen.getAllByRole("columnheader").findIndex((h) => h.textContent?.startsWith(label));

describe("Speed simulator", () => {
  beforeEach(() => vi.clearAllMocks());

  it("puts This PC on top with your own benchmark and the matched row", async () => {
    render(<Simulator />);
    const pc = await screen.findByRole("rowheader", { name: /This PC: NVIDIA GeForce RTX 5090/ });
    expect(within(pc).getByText(/Matched to RTX 5090 32 GB/)).toBeInTheDocument();
    const row = pc.closest("tr") as HTMLElement;
    const lms = within(row).getAllByRole("cell")[columnIndex("LM Studio") - 1];
    expect(within(lms).getByText("212")).toBeInTheDocument();
    expect(within(lms).getByText("Your run")).toBeInTheDocument();
    expect(api.hardware).toHaveBeenCalled();
    expect(api.resultsList).toHaveBeenCalled();
    expect(lms).toHaveTextContent("Quant unknown · Thinking requested off · observed not recorded · Slots unknown");
    fireEvent.change(screen.getByLabelText("Quant"), { target: { value: "Q8_0" } });
    expect(within(row).queryByText("Your run")).toBeNull();
  });

  it("opens a reference-only planner on This PC without substituting the local benchmark", async () => {
    render(<Simulator />);
    await screen.findByText("Your run", { selector: ".sim-cell .sim-tag" });
    fireEvent.click(screen.getByRole("button", { name: "Plan response time" }));
    const planner = within(screen.getByRole("dialog", { name: "Plan response time" }));
    expect(planner.getByLabelText("Reference machine")).toHaveValue("this-pc");
    fireEvent.change(planner.getByLabelText("Reference engine"), { target: { value: "lmstudio" } });
    await planner.findByText("First complete reply");
    expect(planner.getByText(/Uses catalog rates only/)).toBeInTheDocument();
    expect(planner.queryByText("Your run")).toBeNull();
    const request = vi.mocked(api.workloadPlan).mock.lastCall![0];
    expect(request.rates.length).toBeLessThanOrEqual(512);
    expect(request.rates.some((r) => r.decode[0] === 212.4 && r.prefill[0] === 900)).toBe(false);
    fireEvent.click(planner.getByText("Explore other quants"));
    fireEvent.click(planner.getByRole("button", { name: "Q8_0" }));
    await planner.findByText("First complete reply");
    expect(screen.getByLabelText("Quant")).toHaveValue("Q8_0");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows measured cells with a source link, estimates as ranges, and won't fit", async () => {
    const user = userEvent.setup();
    render(<Simulator />);
    await screen.findByRole("rowheader", { name: /This PC/ });
    await user.selectOptions(screen.getByLabelText("Model"), "8b");
    const r4090 = rowOf(/^RTX 4090 24 GB/);
    const llama = within(r4090).getAllByRole("cell")[columnIndex("llama.cpp") - 1];
    expect(within(llama).getByText("128")).toBeInTheDocument();
    expect(within(llama).getByRole("link", { name: /Measured: github.com/ })).toHaveAttribute("href", "https://github.com/XiongjieDai/GPU-Benchmarks-on-LLM-Inference");
    // Machines without room for the model are left out until asked for.
    expect(screen.queryByRole("rowheader", { name: /^M1 \(8-core GPU\), 8 GB/ })).toBeNull();
    await user.click(screen.getByLabelText(/^Only where it runs \(\d+ hidden\)$/));
    const m1 = rowOf(/^M1 \(8-core GPU\), 8 GB/);
    expect(within(m1).getAllByText("Won't fit").length).toBeGreaterThan(0);
    const m4 = rowOf(/^M4 Max \(40-core GPU\), 48, 64 or 128 GB/);
    const est = within(m4).getAllByRole("cell")[columnIndex("llama.cpp") - 1];
    expect(within(est).getAllByText(/\d+ to \d+/).length).toBe(2);
    expect(within(est).queryByText("Measured")).toBeNull();
    expect(screen.getByText(/A range is an estimate/)).toBeInTheDocument();
  });

  it("drops measured cells at another quant", async () => {
    const user = userEvent.setup();
    render(<Simulator />);
    await screen.findByRole("rowheader", { name: /This PC/ });
    await user.selectOptions(screen.getByLabelText("Model"), "8b");
    await user.selectOptions(screen.getByLabelText("Quant"), "Q8_0");
    const llama = within(rowOf(/^RTX 4090 24 GB/)).getAllByRole("cell")[columnIndex("llama.cpp") - 1];
    expect(within(llama).queryByRole("link", { name: /Measured/ })).toBeNull();
    expect(llama).toHaveTextContent(/^\d+ to \d+/);
  });

  it("filters by platform, and hides engines that no visible row can run", async () => {
    const user = userEvent.setup();
    render(<Simulator />);
    await screen.findByRole("rowheader", { name: /This PC/ });
    expect(screen.getByRole("columnheader", { name: /^MLX/ })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Platform"), "mac");
    expect(screen.queryByRole("rowheader", { name: /^RTX 4090/ })).toBeNull();
    expect(screen.getAllByRole("rowheader", { name: /^M2 Ultra \(76-core GPU\), 64, 128 or 192 GB/ }).length).toBe(1);
    await user.selectOptions(screen.getByLabelText("Platform"), "pc");
    expect(screen.queryByRole("rowheader", { name: /^M2 Ultra/ })).toBeNull();
    // This PC is an NVIDIA PC, so MLX applies to no row.
    expect(screen.queryByRole("columnheader", { name: /^MLX/ })).toBeNull();
  });

  it("filters by memory, budget and where it runs, and toggles engine columns", async () => {
    const user = userEvent.setup();
    render(<Simulator />);
    await screen.findByRole("rowheader", { name: /This PC/ });
    await user.selectOptions(screen.getByLabelText("Budget"), "workstation");
    expect(screen.queryByRole("rowheader", { name: /^RTX 3060/ })).toBeNull();
    expect(screen.getByRole("rowheader", { name: /^RTX 5090/ })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Budget"), "all");
    await user.selectOptions(screen.getByLabelText("Memory at least"), "64");
    expect(screen.queryByRole("rowheader", { name: /^RTX 4090/ })).toBeNull();
    await user.selectOptions(screen.getByLabelText("Memory at least"), "0");
    expect(screen.queryByRole("rowheader", { name: /^M1 \(8-core GPU\)/ })).toBeNull();
    await user.click(screen.getByLabelText(/^Only where it runs/));
    expect(screen.getByRole("rowheader", { name: /^M1 \(8-core GPU\), 8 or 16 GB/ })).toBeInTheDocument();
    await user.click(within(screen.getByRole("group", { name: "Engine columns" })).getByLabelText("Ollama"));
    expect(screen.queryByRole("columnheader", { name: /^Ollama/ })).toBeNull();
  });

  it("shows the quant ladder as typical values with sources, and picks a quant from it", async () => {
    const user = userEvent.setup();
    render(<Simulator />);
    await screen.findByRole("rowheader", { name: /This PC/ });
    expect(screen.getByText(/Typical values\./)).toBeInTheDocument();
    expect(screen.getAllByText("Noticeable on hard tasks").length).toBeGreaterThan(0);
    expect(within(screen.getByRole("list", { name: "Quality sources" })).getAllByRole("link")[0]).toHaveAttribute("href", expect.stringContaining("gist.github.com/Artefact2"));
    await user.click(screen.getByRole("button", { name: "Use Q6_K" }));
    expect(screen.getByLabelText("Quant")).toHaveValue("Q6_K");
  });

  it("opens the speed guide with a benchmark's numbers", async () => {
    setIntent("simulator", feelIntent(61, 300));
    render(<Simulator />);
    await screen.findByRole("rowheader", { name: /This PC/ });
    expect(screen.getByText("61 tok/s")).toBeInTheDocument();
    expect(screen.getByText("300 tok/s")).toBeInTheDocument();
    expect(screen.getAllByText("Quick").length).toBeGreaterThan(0);
  });
});

describe("Speed guide", () => {
  it("turns speeds into waits", () => {
    render(<SpeedFeel decode={20} prefill={500} />);
    const writing = screen.getByRole("table", { name: "Time to write an answer" });
    expect(within(writing).getByText("15 s")).toBeInTheDocument();
    expect(within(writing).getByText("50 s")).toBeInTheDocument();
    expect(within(writing).getByText("3 min 20 s")).toBeInTheDocument();
    const reading = screen.getByRole("table", { name: "Wait before the first token" });
    expect(within(reading).getByText("8 s")).toBeInTheDocument();
    expect(within(reading).getByText("2 min 11 s")).toBeInTheDocument();
    expect(screen.getByText("Comfortable")).toBeInTheDocument();
    expect(screen.getByText(/faster than a person reads/)).toBeInTheDocument();
  });

  it("moves with the sliders", () => {
    render(<SpeedFeel decode={20} prefill={500} />);
    fireEvent.change(screen.getByLabelText("Decode speed, tokens per second"), { target: { value: "0" } });
    expect(screen.getByText("1 tok/s")).toBeInTheDocument();
    expect(screen.getByText("Slow")).toBeInTheDocument();
    expect(screen.getByText(/Slower than a person reads/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Decode speed, tokens per second"), { target: { value: "1000" } });
    expect(screen.getByText("400 tok/s")).toBeInTheDocument();
    expect(screen.getByText("Very quick")).toBeInTheDocument();
  });
});

describe("What does this feel like? link", () => {
  it("sends the speeds to the simulator", async () => {
    const goTo = vi.fn();
    render(
      <NavContext.Provider value={goTo}>
        <FeelLink decode={42.34} prefill={1234.4} />
        <ResultFeelLink result={results[0]} />
      </NavContext.Provider>,
    );
    const links = screen.getAllByRole("button", { name: "What does this feel like?" });
    await userEvent.click(links[0]);
    expect(goTo).toHaveBeenLastCalledWith("simulator", feelIntent(42.3, 1234));
    await userEvent.click(links[1]);
    expect(goTo).toHaveBeenLastCalledWith("simulator", feelIntent(212.4, 900));
  });

  it("renders nothing without a speed", () => {
    const { container } = render(<FeelLink decode={0} />);
    expect(container).toBeEmptyDOMElement();
  });
});
