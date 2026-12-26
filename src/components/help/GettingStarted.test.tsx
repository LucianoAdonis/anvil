import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockChatApi, mockEngineOpsApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), chatApi: mockChatApi(), engineOpsApi: mockEngineOpsApi() };
});

import { api, chatApi } from "../../lib/api";
import * as f from "../../test/fixtures";
import { NavContext, parseModelIntent } from "../../lib/nav";
import { currentStep } from "./GettingStarted";
import { getEngineSnapshot, publishDetected, refreshEngines } from "../../lib/engineStatus";
import Home from "../../pages/Home";

function fresh() {
  vi.mocked(api.enginesDetect).mockResolvedValue([]);
  publishDetected([]);
  vi.mocked(api.enginesInstalled).mockResolvedValue(f.installed.map((i) => ({ ...i, installation: { ...i.installation, installed: false, path: null } })));
  vi.mocked(api.libraryScan).mockResolvedValue([]);
  vi.mocked(api.resultsList).mockResolvedValue([]);
  vi.mocked(api.downloadsList).mockResolvedValue([]);
  vi.mocked(chatApi.list).mockResolvedValue([]);
}

/** Home reads hardware from the shared engine store, which loads it on a refresh. */
async function withHardware() {
  await refreshEngines({ force: true });
  await waitFor(() => expect(getEngineSnapshot().hardware).not.toBeNull());
}

describe("Get started on Home", () => {
  beforeEach(() => vi.clearAllMocks());

  it("picks the first step not done", () => {
    expect(currentStep({ engine: false, model: false, load: false, chat: false, bench: false })).toBe("engine");
    expect(currentStep({ engine: true, model: true, load: false, chat: false, bench: false })).toBe("load");
    expect(currentStep({ engine: true, model: true, load: true, chat: true, bench: true })).toBeNull();
  });

  it("on an empty machine, offers to install the recommended engine in place, and the header follows the step", async () => {
    fresh();
    await withHardware();
    render(<Home onNavigate={() => {}} />);
    expect(await screen.findByRole("region", { name: "Get started" })).toBeInTheDocument();
    const install = await screen.findByRole("button", { name: "Install llama.cpp (official GitHub release)" });
    // The header no longer offers a benchmark that cannot run yet; the step holds the primary button.
    // It follows one render after the list shows.
    await waitFor(() => expect(screen.getByRole("button", { name: "Install an engine" })).not.toHaveClass("btn-primary"));
    expect(screen.getByRole("banner").querySelector(".btn-primary")).toBeNull();
    expect(screen.getByText(/Install llama.cpp \(recommended for your/)).toBeInTheDocument();
    await userEvent.click(install);
    await waitFor(() => expect(api.engineInstall).toHaveBeenCalledWith("llamacpp"));
  });

  it("keeps the Run dialog through detection and opens Chat with the result", async () => {
    fresh();
    vi.mocked(api.enginesInstalled).mockResolvedValueOnce(f.installed);
    vi.mocked(api.libraryScan).mockResolvedValueOnce(f.library);
    await withHardware();
    const nav = vi.fn();
    render(<NavContext.Provider value={nav}><Home onNavigate={vi.fn()} /></NavContext.Provider>);
    await userEvent.click(await screen.findByRole("button", { name: /Run Qwen3/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Run with LM Studio" }));
    act(() => publishDetected(f.engines));
    const chat = await screen.findByRole("button", { name: "Chat with it" });
    expect(chat).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(nav).toHaveBeenCalledWith("chat", expect.any(String));
    expect(parseModelIntent(nav.mock.lastCall?.[1])).toEqual({ engine_url: "http://127.0.0.1:1234", model: "qwen3.6-35b-a3b" });
  });

  it("is gone once everything is done", async () => {
    publishDetected(f.engines);
    render(<Home onNavigate={() => {}} />);
    await screen.findByText(/2 engines running/i);
    expect(screen.queryByRole("region", { name: "Get started" })).toBeNull();
  });
});
