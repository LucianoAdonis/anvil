import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});

import { api } from "../../lib/api";
import AdoptFolders from "./AdoptFolders";

const LM = "C:/Users/me/.lmstudio/models/unsloth/Q/Qwen3.6-Q4.gguf";
const row = (path: string) => screen.getByRole("row", { name: path });

describe("AdoptFolders", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists engine folders with what adopting each file would do", async () => {
    render(<AdoptFolders />);
    expect(await screen.findByText(/1 files \(20\.5 GiB\) can join the library without copying/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "C:/ai/models" })).toBeInTheDocument();
    expect(within(row(LM)).getByText("ready")).toBeInTheDocument();
    expect(within(row("C:/ai/models/unsloth/Q/Qwen3.6-Q4.gguf")).getByText("second copy")).toBeInTheDocument();
    expect(within(row("C:/ai/models/x/y/linked.gguf")).getByText("in the library")).toBeInTheDocument();
    expect(within(row("D:/models/a/b/far.gguf")).getByText("other drive")).toBeInTheDocument();
    expect(within(row("D:/models/a/b/far.gguf")).queryByRole("button", { name: /^link/i })).not.toBeInTheDocument();
  });

  it("links a file without asking, since nothing in the engine folder changes", async () => {
    const onAdopted = vi.fn();
    render(<AdoptFolders onAdopted={onAdopted} />);
    await screen.findByText(/can join the library/);
    await userEvent.click(within(row(LM)).getByRole("button", { name: /^link/i }));
    expect(api.libraryAdopt).toHaveBeenCalledWith(LM, "link", false);
    expect(await screen.findByText(/linked into the library \(verified\)/)).toBeInTheDocument();
    expect(onAdopted).toHaveBeenCalled();
  });

  it("moves a file only after confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<AdoptFolders />);
    await screen.findByText(/can join the library/);
    const move = within(row(LM)).getByRole("button", { name: /^move/i });
    await userEvent.click(move);
    expect(api.libraryAdopt).not.toHaveBeenCalled();
    await userEvent.click(move);
    expect(api.libraryAdopt).toHaveBeenCalledWith(LM, "move_and_link_back", true);
    expect(confirm.mock.calls[0][0]).toMatch(/no copy/);
  });

  it("adds every ready file at once and hashes on request", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<AdoptFolders />);
    await userEvent.click(await screen.findByRole("button", { name: /add 1 to the library/i }));
    expect(api.libraryAdopt).toHaveBeenCalledTimes(1);
    await userEvent.click(within(row("D:/models/a/b/far.gguf")).getByRole("button", { name: /^hash/i }));
    expect(api.libraryHash).toHaveBeenCalledWith("D:/models/a/b/far.gguf");
    expect(await screen.findByText(/sha256 ba7816bf/)).toBeInTheDocument();
  });

  it("shows errors from adopting", async () => {
    vi.mocked(api.libraryAdopt).mockRejectedValueOnce("could not hard-link (different drive?)");
    render(<AdoptFolders />);
    await screen.findByText(/can join the library/);
    await userEvent.click(within(row(LM)).getByRole("button", { name: /^link/i }));
    expect(await screen.findByText(/different drive/)).toBeInTheDocument();
  });
});
