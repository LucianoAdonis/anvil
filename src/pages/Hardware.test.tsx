import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import Hardware from "./Hardware";

describe("Hardware", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows CPU, memory, GPU and disks", async () => {
    render(<Hardware />);
    expect(await screen.findByText(/Ryzen 9 9950X3D/)).toBeInTheDocument();
    expect(screen.getByText(/16 cores/)).toBeInTheDocument();
    expect(screen.getByText(/137 GB/)).toBeInTheDocument();
    expect(screen.getByText("NVIDIA GeForce RTX 5090")).toBeInTheDocument();
    expect(screen.getByText(/32607 MiB/)).toBeInTheDocument();
    expect(screen.getByText(/621\.01/)).toBeInTheDocument();
    expect(screen.getByText("C:\\")).toBeInTheDocument();
  });

  it("shows a message while reading and on error", async () => {
    vi.mocked(api.hardware).mockRejectedValueOnce("nvidia-smi failed");
    render(<Hardware />);
    expect(screen.getByText(/reading/i)).toBeInTheDocument();
    expect(await screen.findByText(/nvidia-smi failed/)).toBeInTheDocument();
  });
});
