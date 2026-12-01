import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockAppuxApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), appuxApi: mockAppuxApi() };
});

import { appuxApi } from "../lib/api";
import { TipsProvider, tipSlug } from "../lib/tips";
import { Tip } from "./Tip";
import TipsButton from "./TipsButton";

function Page({ show = true }: { show?: boolean }) {
  return (
    <TipsProvider>
      {show && (
        <Tip id="storage:keep-models-on-c" title="Keep models on C:">
          <strong>Keep models on C:</strong> It is the fastest drive.
        </Tip>
      )}
      <TipsButton />
    </TipsProvider>
  );
}

describe("tips", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await appuxApi.tipsRestore(null);
  });

  it("makes stable ids from text", () => {
    expect(tipSlug("Keep models on C: (KINGSTON SFYR2S2T0)")).toBe("keep-models-on-c-kingston-sfyr2s2t0");
  });

  it("dismisses a tip, saves it, and restores it from the lightbulb", async () => {
    render(<Page />);
    expect(screen.getByText(/fastest drive/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss tip: Keep models on C:" }));
    expect(screen.queryByText(/fastest drive/)).not.toBeInTheDocument();
    expect(appuxApi.tipDismiss).toHaveBeenCalledWith("storage:keep-models-on-c", "Keep models on C:");

    await userEvent.click(screen.getByRole("button", { name: "Tips: 1 dismissed" }));
    const pop = screen.getByRole("dialog", { name: "Tips" });
    expect(within(pop).getByText("On this page")).toBeInTheDocument();
    await userEvent.click(within(pop).getByRole("button", { name: "Show" }));
    expect(await screen.findByText(/fastest drive/)).toBeInTheDocument();
    expect(appuxApi.tipsRestore).toHaveBeenCalledWith("storage:keep-models-on-c");
  });

  it("stays hidden after a restart and lists tips dismissed on other pages", async () => {
    await appuxApi.tipDismiss("builds:note", "How Your build reads these numbers");
    await appuxApi.tipDismiss("storage:keep-models-on-c", "Keep models on C:");
    render(<Page />);
    await waitFor(() => expect(screen.queryByText(/fastest drive/)).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Tips: 2 dismissed" }));
    const pop = screen.getByRole("dialog", { name: "Tips" });
    expect(within(pop).getByText("Dismissed on other pages")).toBeInTheDocument();
    expect(within(pop).getByText("How Your build reads these numbers")).toBeInTheDocument();
    await userEvent.click(within(pop).getByRole("button", { name: "Restore all" }));
    expect(await screen.findByText(/fastest drive/)).toBeInTheDocument();
    expect(appuxApi.tipsRestore).toHaveBeenLastCalledWith(null);
  });

  it("shows without a close button outside the provider", () => {
    render(<Tip id="x" title="X">Plain advice</Tip>);
    expect(screen.getByText("Plain advice")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
