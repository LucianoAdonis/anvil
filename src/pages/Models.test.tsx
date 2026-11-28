import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import Models from "./Models";

describe("Models", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists library files, hiding vision projectors and extra shards", async () => {
    render(<Models />);
    expect(await screen.findByText("Qwen3.6-UD-Q4_K_XL.gguf")).toBeInTheDocument();
    expect(screen.getByText("22.1 GB")).toBeInTheDocument();
    expect(screen.queryByText("mmproj-F16.gguf")).not.toBeInTheDocument();
    expect(screen.queryByText("Big-Q8_0-00002-of-00002.gguf")).not.toBeInTheDocument();
  });

  it("opens a file: header details and a fit estimate", async () => {
    render(<Models />);
    await userEvent.click(await screen.findByText("Qwen3.6-UD-Q4_K_XL.gguf"));
    expect(await screen.findByText(/qwen3moe/)).toBeInTheDocument();
    expect(api.ggufInfo).toHaveBeenCalledWith(expect.stringContaining("Qwen3.6-UD-Q4_K_XL.gguf"));
    await waitFor(() => expect(api.fitEstimate).toHaveBeenCalled());
    expect(await screen.findByText(/fits in VRAM/i)).toBeInTheDocument();
  });

  it("exposes a file to LM Studio", async () => {
    render(<Models />);
    await userEvent.click(await screen.findByText("Qwen3.6-UD-Q4_K_XL.gguf"));
    await userEvent.click(await screen.findByRole("button", { name: /add to lm studio/i }));
    expect(api.modelExpose).toHaveBeenCalledWith(expect.stringContaining("Qwen3.6"), "lmstudio", false);
    expect(await screen.findByText(/hard link/i)).toBeInTheDocument();
  });

  it("searches Hugging Face and downloads a file", async () => {
    render(<Models />);
    const box = await screen.findByPlaceholderText(/search hugging face/i);
    await userEvent.type(box, "qwen3.6{Enter}");
    expect(api.hfSearch).toHaveBeenCalledWith("qwen3.6");
    await userEvent.click(await screen.findByText("unsloth/Qwen3.6-35B-A3B-GGUF"));
    expect(api.hfFiles).toHaveBeenCalledWith("unsloth/Qwen3.6-35B-A3B-GGUF");
    expect(await screen.findByText("UD-Q4_K_XL")).toBeInTheDocument();
    const dl = screen.getAllByRole("button", { name: /download/i });
    await userEvent.click(dl[0]);
    expect(api.hfDownload).toHaveBeenCalledWith("unsloth/Qwen3.6-35B-A3B-GGUF", "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", "abc");
  });
});
