import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});

import { api } from "../../lib/api";
import EngineBuilds from "./EngineBuilds";

const table = (name: string) => screen.getByRole("table", { name: `${name} versions` });
const row = (name: string, tag: string) => within(table(name)).getByText(tag, { selector: "td" }).closest("tr") as HTMLElement;

describe("EngineBuilds", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists the versions of each engine Anvil keeps, with active, external and pinned marked", async () => {
    render(<EngineBuilds />);
    await screen.findByRole("table", { name: "llama.cpp versions" });
    expect(within(row("llama.cpp", "b11600")).getByText("active")).toBeInTheDocument();
    expect(within(row("llama.cpp", "b11600")).queryByRole("button")).not.toBeInTheDocument();
    expect(within(row("llama.cpp", "b11400")).getByText("external")).toBeInTheDocument();
    expect(within(row("llama.cpp", "b11400")).queryByRole("button", { name: /remove/i })).not.toBeInTheDocument();
    // A version a profile is pinned to can be used but not removed.
    expect(within(row("llama.cpp", "b11500")).getByText("pinned by old-gemma")).toBeInTheDocument();
    expect(within(row("llama.cpp", "b11500")).queryByRole("button", { name: /remove/i })).not.toBeInTheDocument();
    // KoboldCpp's install from before versions were kept is listed by its tag.
    expect(within(row("KoboldCpp", "v1.100")).getByRole("button", { name: /use v1.100/i })).toBeInTheDocument();
    // Engines with nothing installed get no table.
    expect(screen.queryByRole("table", { name: "llamafile versions" })).not.toBeInTheDocument();
    expect(api.engineBuilds).toHaveBeenCalledWith("llamaswap");
  });

  it("rolls back with one click", async () => {
    render(<EngineBuilds />);
    await screen.findByRole("table", { name: "llama.cpp versions" });
    await userEvent.click(within(row("llama.cpp", "b11541")).getByRole("button", { name: /use b11541/i }));
    expect(api.engineBuildUse).toHaveBeenCalledWith("llamacpp", "b11541");
    expect(await screen.findByText(/b11541 is now the version Anvil launches/)).toBeInTheDocument();
  });

  it("removes an old version only after confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<EngineBuilds />);
    await screen.findByRole("table", { name: "KoboldCpp versions" });
    const button = within(row("KoboldCpp", "v1.100")).getByRole("button", { name: /remove v1.100/i });
    await userEvent.click(button);
    expect(api.engineBuildRemove).not.toHaveBeenCalled();
    await userEvent.click(button);
    expect(api.engineBuildRemove).toHaveBeenCalledWith("koboldcpp", "current");
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("drives Strata's own engine versions: use one, follow updates, remove", async () => {
    vi.spyOn(window, "confirm").mockReturnValueOnce(true);
    render(<EngineBuilds />);
    await screen.findByRole("table", { name: "Strata engine versions" });
    expect(within(row("Strata engine", "0.1.67")).getByText("held")).toBeInTheDocument();
    expect(within(row("Strata engine", "0.1.67")).queryByRole("button", { name: /remove/i })).not.toBeInTheDocument();
    await userEvent.click(within(row("Strata engine", "0.1.73")).getByRole("button", { name: "Use 0.1.73" }));
    expect(api.strataEngineUse).toHaveBeenCalledWith("qwen", "0.1.73-windows-x86_64-cuda-cuda13");
    await userEvent.click(screen.getByRole("button", { name: "Follow updates" }));
    expect(api.strataEngineUse).toHaveBeenLastCalledWith("", "newest");
    expect(await screen.findByText(/follows updates again/)).toBeInTheDocument();
    await userEvent.click(within(row("Strata engine", "0.1.73")).getByRole("button", { name: "Remove 0.1.73" }));
    expect(api.strataEngineRemove).toHaveBeenCalledWith("qwen", "0.1.73-windows-x86_64-cuda-cuda13");
  });

  it("shows the MLX-LM pin and installs a chosen version or follows updates again", async () => {
    const onInstall = vi.fn();
    render(<EngineBuilds onInstall={onInstall} />);
    expect(await screen.findByText(/held at 0.31.2/)).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: "Follow updates" }).at(-1)!);
    expect(onInstall).toHaveBeenCalledWith("mlxlm", "latest");
    vi.mocked(api.engineReleases).mockResolvedValueOnce([{ tag: "0.32.2", published_at: null, notes_url: "" }, { tag: "0.31.2", published_at: null, notes_url: "" }]);
    await userEvent.click(screen.getByRole("button", { name: "Install another MLX-LM version" }));
    expect(api.engineReleases).toHaveBeenCalledWith("mlxlm");
    await userEvent.click(await screen.findByRole("button", { name: "Install 0.32.2" }));
    expect(onInstall).toHaveBeenCalledWith("mlxlm", "0.32.2");
  });

  it("installs an older release next to the current one, reading releases only when asked", async () => {
    const onInstall = vi.fn();
    render(<EngineBuilds onInstall={onInstall} />);
    await screen.findByRole("table", { name: "llama.cpp versions" });
    expect(api.engineReleases).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Install another llama.cpp version" }));
    expect(api.engineReleases).toHaveBeenCalledWith("llamacpp");
    const select = await screen.findByRole("combobox", { name: "llama.cpp release to install" });
    // b11600 is installed, so it cannot be picked; the first one not installed is preselected.
    expect(within(select).getByRole("option", { name: /b11600.*installed/ })).toBeDisabled();
    expect(select).toHaveValue("b11610");
    await userEvent.selectOptions(select, "b11450");
    await userEvent.click(screen.getByRole("button", { name: "Install b11450" }));
    expect(onInstall).toHaveBeenCalledWith("llamacpp", "b11450");
  });
});
