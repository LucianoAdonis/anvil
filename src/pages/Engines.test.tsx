import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import Engines from "./Engines";

describe("Engines", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists running engines with their chat models, hiding embedding models", async () => {
    render(<Engines />);
    expect(await screen.findByText("http://127.0.0.1:1235")).toBeInTheDocument();
    expect(screen.getByText("qwen3.6-35b-a3b")).toBeInTheDocument();
    expect(screen.getByText("local-coder")).toBeInTheDocument();
    expect(screen.queryByText("text-embedding-nomic")).not.toBeInTheDocument();
    expect(screen.getByText(/llama-swap router/)).toBeInTheDocument();
  });

  it("shows install state and installs llama.cpp", async () => {
    render(<Engines />);
    expect(await screen.findByText(/github\.com\/ggml-org\/llama\.cpp/)).toBeInTheDocument();
    const btn = screen.getByRole("button", { name: /install llama\.cpp/i });
    await userEvent.click(btn);
    expect(api.engineInstall).toHaveBeenCalledWith("llamacpp");
    expect(api.onJobProgress).toHaveBeenCalled();
    expect(api.onJobDone).toHaveBeenCalled();
  });

  it("shows the installer command before it runs", async () => {
    render(<Engines />);
    expect(await screen.findByText(/winget install --id Ollama\.Ollama -e/)).toBeInTheDocument();
  });

  it("refreshes", async () => {
    render(<Engines />);
    await screen.findByText("http://127.0.0.1:1235");
    await userEvent.click(screen.getByRole("button", { name: /refresh/i }));
    await waitFor(() => expect(api.enginesDetect).toHaveBeenCalledTimes(2));
  });

  it("shows an error from detection", async () => {
    vi.mocked(api.enginesDetect).mockRejectedValueOnce("connection refused");
    render(<Engines />);
    expect(await screen.findByText(/connection refused/)).toBeInTheDocument();
  });

  it("creates a starter profile from a loaded model", async () => {
    render(<Engines />);
    await screen.findByText("http://127.0.0.1:1235");
    const buttons = screen.getAllByRole("button", { name: /create profile/i });
    expect(buttons.length).toBe(2);
    await userEvent.click(buttons[0]);
    await waitFor(() => expect(api.profileSave).toHaveBeenCalled());
    const p = vi.mocked(api.profileSave).mock.calls[0][0];
    expect(p.engine).toBe("lmstudio");
    expect(p.model).toBe("qwen3.6-35b-a3b");
    expect(p.port).toBe(1235);
    expect(p.thinking).toBe("off");
    expect(p.context).toBe(32768);
    expect(p.parallel).toBe(1);
    expect(p.name).toMatch(/^[A-Za-z0-9._-]+$/);
    expect(await screen.findByText(/profile .* created/i)).toBeInTheDocument();
  });
});
