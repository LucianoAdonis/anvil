// Every start path outside the Engines page handles the start guard the same way: a server that
// already serves it is used and said so, a refusal offers "Use port N" and "Replace" (the Engines
// page itself is covered in EnginesLifecycle.test.tsx; Run, the models drawer and Benchmarks next
// to their components).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockUxApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), uxApi: mockUxApi() };
});

import { api, type StartPreflight } from "../lib/api";
import { StartEngine } from "../components/chat/StartEngine";
import Profiles from "./Profiles";

const REASON = "LM Studio already serves qwen3.6-35b-a3b on :1235 (started outside Anvil); starting this profile would load a second copy. Stop it first, or use port 1236 to load a second copy.";
const refuse = (canReplace: boolean): StartPreflight => ({ action: "refuse", reason: REASON, suggested_port: 1236, can_replace: canReplace, examined_port: 1235, default_port: 1234, key: "qwen36-lmstudio", message: null });

describe("A profile's Start on the Profiles page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.profileValidate).mockReset().mockResolvedValue([]);
  });

  it("offers the free port after a refusal and starts there", async () => {
    vi.mocked(api.engineStart).mockRejectedValueOnce(REASON);
    vi.mocked(api.enginePreflight).mockResolvedValueOnce(refuse(false));
    render(<Profiles />);
    await userEvent.click(await screen.findByText("qwen36-lmstudio"));
    await userEvent.click(screen.getByRole("button", { name: /^start/i }));
    expect(await screen.findByText(REASON)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Replace" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Use port 1236" }));
    await waitFor(() => expect(api.engineStart).toHaveBeenLastCalledWith(expect.objectContaining({ name: "qwen36-lmstudio", port: 1236 })));
    expect(await screen.findByText(/loaded into LM Studio/)).toBeInTheDocument();
  });

  it("replaces Anvil's own run when asked", async () => {
    vi.mocked(api.engineStart).mockRejectedValueOnce(REASON);
    vi.mocked(api.enginePreflight).mockResolvedValueOnce(refuse(true));
    render(<Profiles />);
    await userEvent.click(await screen.findByText("qwen36-lmstudio"));
    await userEvent.click(screen.getByRole("button", { name: /^start/i }));
    await userEvent.click(await screen.findByRole("button", { name: "Replace" }));
    await waitFor(() => expect(api.engineStart).toHaveBeenLastCalledWith(expect.objectContaining({ name: "qwen36-lmstudio", port: 1235 }), { replace: true }));
  });

  it("says nothing was started when the profile already runs", async () => {
    const note = "Profile \"qwen36-lmstudio\" is already running on :1235; nothing new was started.";
    vi.mocked(api.engineStart).mockResolvedValueOnce({ profile: "qwen36-lmstudio", engine: "lmstudio", base_url: "http://127.0.0.1:1235", pid: null, command: [], reused: true, note });
    render(<Profiles />);
    await userEvent.click(await screen.findByText("qwen36-lmstudio"));
    await userEvent.click(screen.getByRole("button", { name: /^start/i }));
    expect(await screen.findByText(note)).toBeInTheDocument();
  });
});

describe("Start from Chat", () => {
  beforeEach(() => vi.clearAllMocks());

  it("uses what already runs and says that nothing was started", async () => {
    const note = "LM Studio already serves qwen3.6-35b-a3b on :1235 (started outside Anvil); nothing new was started.";
    vi.mocked(api.engineStart).mockResolvedValueOnce({ profile: "", engine: "lmstudio", base_url: "http://127.0.0.1:1235", pid: null, command: [], reused: true, note });
    const onStarted = vi.fn().mockResolvedValue(true);
    render(<StartEngine onStarted={onStarted} />);
    await userEvent.click(await screen.findByRole("button", { name: "Start" }));
    expect(await screen.findByText(note)).toBeInTheDocument();
    await waitFor(() => expect(onStarted).toHaveBeenCalled());
    expect(screen.queryByText(/not answering/)).not.toBeInTheDocument();
  });

  it("offers the free port after a refusal", async () => {
    vi.mocked(api.engineStart).mockRejectedValueOnce(REASON).mockImplementationOnce(() => new Promise(() => {}));
    vi.mocked(api.enginePreflight).mockResolvedValueOnce(refuse(false));
    render(<StartEngine onStarted={vi.fn().mockResolvedValue(false)} />);
    await userEvent.click(await screen.findByRole("button", { name: "Start" }));
    await userEvent.click(await screen.findByRole("button", { name: "Use port 1236" }));
    expect(api.engineStart).toHaveBeenLastCalledWith(expect.objectContaining({ name: "qwen36-lmstudio", port: 1236 }));
  });
});
