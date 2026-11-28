import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api } from "../lib/api";
import Benchmarks from "./Benchmarks";

describe("Benchmarks", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists saved results with their verdicts", async () => {
    render(<Benchmarks />);
    expect(await screen.findByText("20261128-120000-qwen3.6-35b-a3b")).toBeInTheDocument();
    expect(screen.getByText("212.4")).toBeInTheDocument();
    expect(screen.getByText("valid")).toBeInTheDocument();
    expect(screen.getByText("noisy")).toBeInTheDocument();
  });

  it("runs the quick suite against the selected engine and model, thinking off", async () => {
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    await waitFor(() => expect((screen.getByLabelText(/^model/i) as HTMLSelectElement).value).toBe("qwen3.6-35b-a3b"));
    expect((screen.getByLabelText(/^thinking/i) as HTMLSelectElement).value).toBe("off");
    expect((screen.getByLabelText(/^suite/i) as HTMLSelectElement).value).toBe("quick");
    await userEvent.click(screen.getByRole("button", { name: /^run/i }));
    expect(api.benchRun).toHaveBeenCalledWith({
      base_url: "http://127.0.0.1:1235",
      model: "qwen3.6-35b-a3b",
      suite: "quick",
      engine: "lmstudio",
      engine_version: null,
      profile: null,
      thinking: "off",
    });
    expect(api.onJobProgress).toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: /cancel/i })).toBeInTheDocument();
  });

  it("opens a result as a report", async () => {
    render(<Benchmarks />);
    await userEvent.click(await screen.findByText("20261128-120000-qwen3.6-35b-a3b"));
    expect(api.resultMarkdown).toHaveBeenCalledWith("20261128-120000-qwen3.6-35b-a3b", null);
    expect(await screen.findByText(/# Anvil benchmark/)).toBeInTheDocument();
  });

  it("compares two results", async () => {
    render(<Benchmarks />);
    await screen.findByText("20261128-120000-qwen3.6-35b-a3b");
    const boxes = screen.getAllByRole("checkbox");
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);
    await userEvent.click(screen.getByRole("button", { name: /compare/i }));
    expect(api.resultMarkdown).toHaveBeenCalledWith("20261128-120000-qwen3.6-35b-a3b", "20261127-090000-local-coder");
  });
});
