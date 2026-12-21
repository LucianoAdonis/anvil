import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});

import { api } from "../../lib/api";
import LlamaCppBuilds from "./LlamaCppBuilds";

const row = (tag: string) => screen.getByText(tag, { selector: "td" }).closest("tr") as HTMLElement;

describe("LlamaCppBuilds", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists builds with the active one and external ones marked", async () => {
    render(<LlamaCppBuilds />);
    await screen.findByText("b11600", { selector: "td" });
    expect(within(row("b11600")).getByText("active")).toBeInTheDocument();
    expect(within(row("b11600")).getAllByRole("button").map((b) => b.textContent)).toEqual(["Move b11600"]);
    expect(within(row("b11400")).getByText("external")).toBeInTheDocument();
    expect(within(row("b11400")).queryByRole("button", { name: /remove/i })).not.toBeInTheDocument();
    expect(within(row("b11400")).queryByRole("button", { name: /move/i })).not.toBeInTheDocument();
  });

  it("rolls back with one click", async () => {
    render(<LlamaCppBuilds />);
    await screen.findByText("b11541", { selector: "td" });
    await userEvent.click(within(row("b11541")).getByRole("button", { name: /use b11541/i }));
    expect(api.llamacppSetActive).toHaveBeenCalledWith("b11541");
    expect(await screen.findByText(/b11541 is now the build Anvil launches/)).toBeInTheDocument();
  });

  it("removes an old build only after confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<LlamaCppBuilds />);
    await screen.findByText("b11541", { selector: "td" });
    const button = within(row("b11541")).getByRole("button", { name: /remove b11541/i });
    await userEvent.click(button);
    expect(api.llamacppRemoveBuild).not.toHaveBeenCalled();
    await userEvent.click(button);
    expect(api.llamacppRemoveBuild).toHaveBeenCalledWith("b11541");
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("moves a build to another disk instead of deleting it", async () => {
    let done: ((e: import("../../lib/api").JobDoneEvent) => void) | null = null;
    vi.mocked(api.onJobDone).mockImplementation(async (cb) => { done = cb; return () => {}; });
    render(<LlamaCppBuilds />);
    await screen.findByText("b11600", { selector: "td" });
    await userEvent.click(within(row("b11600")).getByRole("button", { name: /move b11600/i }));
    const field = await screen.findByRole("textbox", { name: /folder/i });
    await userEvent.clear(field);
    await userEvent.type(field, "E:\\Anvil\\engines\\llamacpp");
    await userEvent.click(screen.getByRole("button", { name: /^move$/i }));
    expect(api.llamacppMoveBuild).toHaveBeenCalledWith("b11600", "E:\\Anvil\\engines\\llamacpp");
    act(() => done!({ job: 8, kind: "move", ok: true, message: "done", value: "E:\\Anvil\\engines\\llamacpp\\b11600" }));
    expect(await screen.findByText(/Moved llama.cpp b11600 .* still the build Anvil launches/)).toBeInTheDocument();
  });
});
