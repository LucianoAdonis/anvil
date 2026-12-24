import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockEngineMoreApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), engineMoreApi: mockEngineMoreApi() };
});

import { api, engineMoreApi } from "../../lib/api";
import EngineVersions from "./EngineVersions";

const onChanged = vi.fn();
const open = (kind: "llamacpp" | "strata" = "llamacpp") => render(<EngineVersions kind={kind} onClose={() => {}} onChanged={onChanged} />);

describe("EngineVersions", () => {
  beforeEach(() => vi.clearAllMocks());

  it("downloads several versions as one job and says the one in use did not change", async () => {
    let done: (e: { job: number; kind: string; ok: boolean; message: string; value: null }) => void = () => {};
    vi.mocked(api.onJobDone).mockImplementation(async (cb) => { done = cb as typeof done; return () => {}; });
    open();
    await userEvent.click(await screen.findByRole("checkbox", { name: /b11600/ }));
    await userEvent.click(screen.getByRole("checkbox", { name: /b11620/ }));
    await userEvent.type(screen.getByRole("textbox", { name: /older release/i }), "b9000");
    await userEvent.click(screen.getByRole("button", { name: /download 3 versions/i }));
    expect(engineMoreApi.versionsDownload).toHaveBeenCalledWith("llamacpp", ["b11600", "b11620", "b9000"]);
    expect(await screen.findByRole("button", { name: "Stop" })).toBeInTheDocument();
    act(() => done({ job: 21, kind: "install", ok: true, message: "done", value: null }));
    expect(await screen.findByText(/still starts the version marked/i)).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
  });

  it("does not offer what is here already or has no build for this PC", async () => {
    open();
    expect(await screen.findByRole("checkbox", { name: /b11541/ })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /b11640/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Download" })).toBeDisabled();
  });

  it("switches, and removes only versions Anvil downloaded that are not in use", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    open();
    await userEvent.click(await screen.findByRole("button", { name: "Use b11490" }));
    expect(engineMoreApi.versionUse).toHaveBeenCalledWith("llamacpp", "b11490");
    expect(screen.queryByRole("button", { name: "Remove b11541" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove b11400" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Remove b11490" }));
    expect(engineMoreApi.versionsRemove).toHaveBeenCalledWith("llamacpp", ["b11490"]);
  });

  it("lists Strata's own versions without a download list, and takes a folder", async () => {
    open("strata");
    const row = (await screen.findByText("0.2.33")).closest("tr") as HTMLElement;
    expect(within(row).getByRole("button", { name: "Use 0.2.33" })).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: /remove/i })).toBeNull();
    expect(engineMoreApi.releases).not.toHaveBeenCalled();
    await userEvent.type(screen.getByRole("textbox", { name: /folder where you keep/i }), "E:/ai/strata");
    await userEvent.click(screen.getByRole("button", { name: /add folder/i }));
    expect(engineMoreApi.versionsAddFolder).toHaveBeenCalledWith("strata", "E:/ai/strata");
    expect(await screen.findByText(/found 2 versions/i)).toBeInTheDocument();
  });

  it("shows why a download failed", async () => {
    vi.mocked(engineMoreApi.versionsDownload).mockRejectedValueOnce("'x' is not a llama.cpp build");
    open();
    await userEvent.type(await screen.findByRole("textbox", { name: /older release/i }), "x");
    await userEvent.click(screen.getByRole("button", { name: /download x/i }));
    expect(await screen.findByText(/not a llama\.cpp build/)).toBeInTheDocument();
  });
});
