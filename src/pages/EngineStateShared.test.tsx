// The Dashboard and the Engines page show the same engine state: both read the shared store
// (src/lib/engineStatus.ts), so one answer updates both, and a start shows "Starting" until the
// server answers instead of the state from before.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockEngineOpsApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), engineOpsApi: mockEngineOpsApi() };
});

import { api, engineOpsApi, type EnginePresence, type EngineStatus, type PresenceView } from "../lib/api";
import Dashboard from "./Dashboard";
import Engines from "./Engines";

const LMS = "http://127.0.0.1:1234";

function lmsStatus(loaded: string | null): EngineStatus {
  return { kind: "lmstudio", base_url: LMS, running: true, version: null, note: null, models: [{ id: loaded ?? "qwen3-4b", loaded: !!loaded, context_length: 8192, quantization: null, embedding: false }] };
}

function lmsPresence(server: EnginePresence["server"], loaded: string | null): PresenceView {
  const p: EnginePresence = {
    kind: "lmstudio", base_url: server === "off" ? null : LMS, app: "background", server, loaded: loaded ? [{ id: loaded, context_length: 8192 }] : [], available: 1, version: null,
    label: server === "model_loaded" ? "Model loaded" : server === "no_model" ? "Server on, no model" : "In background, server off",
    detail: server === "model_loaded" ? `LM Studio is serving ${loaded} at ${LMS}.` : "LM Studio detail.",
    tone: server === "model_loaded" ? "ok" : server === "no_model" ? "idle" : "off",
  };
  return { engines: [p], summary: p.label };
}

function serve(server: EnginePresence["server"], loaded: string | null) {
  vi.mocked(api.enginesDetect).mockResolvedValue(server === "off" ? [] : [lmsStatus(loaded)]);
  vi.mocked(engineOpsApi.presence).mockResolvedValue(lmsPresence(server, loaded));
}

function both() {
  return render(
    <>
      <section aria-label="Dashboard page"><Dashboard onNavigate={() => {}} /></section>
      <section aria-label="Engines page"><Engines /></section>
    </>,
  );
}

const dashboardCard = () => within(screen.getByRole("region", { name: "Dashboard page" })).findByRole("article", { name: "LM Studio dashboard" });
/** The Engines page's "Running now" table. */
async function runningTable(): Promise<HTMLElement> {
  const page = screen.getByRole("region", { name: "Engines page" });
  return within(page).findByRole("table", { name: "Running engines" });
}
const enginesCard = () => within(screen.getByRole("region", { name: "Engines page" })).findByRole("article", { name: "LM Studio" });

describe("shared engine state", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.enginesStarted).mockResolvedValue([]);
  });

  it("renders the same state on the Dashboard and the Engines page from one answer", async () => {
    serve("no_model", null);
    both();
    expect(within(await dashboardCard()).getByText("Server on, no model")).toBeInTheDocument();
    expect(within(await enginesCard()).getByText("Server on, no model")).toBeInTheDocument();
    // One fetch serves both pages.
    expect(api.enginesDetect).toHaveBeenCalledTimes(1);

    // A model is loaded elsewhere; one refresh updates both pages and the running table.
    serve("model_loaded", "qwen3-4b");
    await userEvent.click(within(screen.getByRole("region", { name: "Engines page" })).getByRole("button", { name: /^refresh$/i }));
    await waitFor(async () => expect(within(await dashboardCard()).getByText("Model loaded")).toBeInTheDocument());
    expect(within(await enginesCard()).getByText("Model loaded")).toBeInTheDocument();
    expect(await runningTable()).toHaveTextContent("qwen3-4b");
  });

  it("shows Starting after a launch until the server answers with the model, then the new state everywhere", async () => {
    serve("off", null);
    // LM Studio's model list cannot be read here: the dialog falls back to a typed key.
    vi.mocked(engineOpsApi.localModels).mockResolvedValue([]);
    vi.mocked(api.engineLaunch).mockResolvedValue({ profile: "lmstudio-quick", engine: "lmstudio", base_url: LMS, pid: null, command: ["lms", "server", "start"] });
    both();
    const engCard = await enginesCard();
    expect(within(engCard).getByText("In background, server off")).toBeInTheDocument();

    await userEvent.click(within(engCard).getByRole("button", { name: /launch lm studio/i }));
    await userEvent.type(within(await screen.findByRole("dialog", { name: /launch lm studio/i })).getByLabelText(/^model/i), "qwen3-4b");
    await userEvent.click(screen.getByRole("button", { name: /^start$/i }));
    expect(api.engineLaunch).toHaveBeenCalledTimes(1);

    // Not the old state: Starting, with progress, and no Launch to press again.
    expect(await within(engCard).findByRole("status", { name: /lm studio is starting/i })).toBeInTheDocument();
    expect(within(engCard).getByText("Starting")).toBeInTheDocument();
    expect(within(engCard).queryByRole("button", { name: /launch lm studio/i })).not.toBeInTheDocument();
    expect(within(await dashboardCard()).getByText("Starting")).toBeInTheDocument();

    // The server comes up with the model: the fast poll picks it up on both pages.
    serve("model_loaded", "qwen3-4b");
    await waitFor(() => expect(within(engCard).getByText("Model loaded")).toBeInTheDocument(), { timeout: 5000 });
    expect(within(await dashboardCard()).getByText("Model loaded")).toBeInTheDocument();
    // Running: the card says where and with what, and still offers no second Launch.
    expect(within(engCard).getByText(/^Running on :1234, qwen3-4b/)).toBeInTheDocument();
    expect(within(engCard).queryByRole("button", { name: /launch lm studio/i })).not.toBeInTheDocument();
    expect(api.engineLaunch).toHaveBeenCalledTimes(1);
  });

  it("never shows a quick launch's run name as a model", async () => {
    serve("model_loaded", "lmstudio-quick");
    both();
    const dash = await dashboardCard();
    await waitFor(() => expect(within(dash).getByText("Quick launch (default settings)")).toBeInTheDocument());
    const table = await runningTable();
    expect(table).toHaveTextContent("Quick launch (default settings)");
    expect(within(table).queryByText("lmstudio-quick")).not.toBeInTheDocument();
    expect(within(dash).queryByText("lmstudio-quick")).not.toBeInTheDocument();
  });
});
