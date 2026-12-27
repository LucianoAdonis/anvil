import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});

import { api, type ModelMaintenance } from "../../lib/api";
import { GIB } from "../../lib/format";
import { deferred } from "../../test/deferred";
import { library, maintenance } from "../../test/fixtures";
import Maintenance from "./Maintenance";
import { capacityBytes, redactedCounts } from "./maintenancePlan";

const roots = maintenance(null).roots;
const [primary, secondary] = roots;
const button = (name: string) => screen.getByRole("button", { name });
const props = { library, onDownloads: vi.fn() };
const select = () => screen.getByRole("combobox", { name: "Model folder" });

async function choose() {
  await userEvent.click(button("Choose a folder"));
  await userEvent.selectOptions(select(), primary);
}

async function inspect(reply?: ModelMaintenance) {
  const view = render(<Maintenance {...props} />);
  await choose();
  if (reply) vi.mocked(api.modelMaintenance).mockResolvedValueOnce(reply);
  await userEvent.click(button("Check folder"));
  return view;
}

describe("Model folder check", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it("lists names first and never starts a check just by changing folders", async () => {
    render(<Maintenance {...props} />);
    expect(api.modelMaintenance).not.toHaveBeenCalled();
    await userEvent.click(button("Choose a folder"));
    expect(button("Check folder")).toBeDisabled();
    await userEvent.selectOptions(select(), primary);
    expect(api.modelMaintenance).toHaveBeenCalledExactlyOnceWith(null);
    await userEvent.click(button("Check folder"));
    expect(api.modelMaintenance).toHaveBeenLastCalledWith(primary);
    expect(screen.getByText("Target name missing")).toBeVisible();
    expect(screen.getByText("gone/Small-Q4.gguf")).toBeVisible();
    expect(screen.getByText(/Verify its release and contents/)).toBeVisible();
    expect(screen.getByText("Shared file identity")).toBeVisible();
    await userEvent.selectOptions(select(), secondary);
    expect(screen.queryByText("Target name missing")).toBeNull();
    expect(api.modelMaintenance).toHaveBeenCalledTimes(2);
    await userEvent.click(button("Check folder"));
    expect(screen.getByText(/No recognized model or recovery/)).toBeVisible();
    expect(screen.queryByText("Ordinary copies")).toBeNull();
    for (const action of [api.hfModelInfo, api.downloadEnqueue, api.libraryHash, api.libraryDedupe, api.libraryLinkAll]) {
      expect(action).not.toHaveBeenCalled();
    }
  });

  it("compares ordinary and link-preserving budgets and shows what each path contributes", async () => {
    await inspect();
    const capacity = screen.getByRole("textbox", { name: "Destination free space (GiB)" });
    fireEvent.change(capacity, { target: { value: "6.5" } });
    expect(screen.getByText("1.5 GiB short")).toBeVisible();
    expect(screen.getByText("2.5 GiB left before overhead")).toBeVisible();
    fireEvent.change(capacity, { target: { value: "8" } });
    expect(screen.getByText("No room for overhead")).toBeVisible();
    fireEvent.change(capacity, { target: { value: "1e3" } });
    expect(capacity).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByText(/left before overhead/)).toBeNull();
    const filter = screen.getByLabelText("Show folder entries");
    await userEvent.selectOptions(filter, "Backup files");
    expect(screen.getAllByText(/In estimate/)).toHaveLength(2);
    expect(screen.queryByText("old.gguf")).toBeNull();
    await userEvent.selectOptions(filter, "Excluded entries");
    expect(screen.getAllByText(/^Excluded( ·|$)/)).toHaveLength(2);
    expect(screen.getByText("old.gguf")).toBeVisible();
  });

  it("converts exact fractions conservatively and rejects malformed, negative or excessive inputs", () => {
    expect(capacityBytes("0")).toBe(0);
    expect(capacityBytes("1.25")).toBe(1.25 * GIB);
    expect(capacityBytes("0.000001")).toBe(1073);
    for (const input of ["-2", "Infinity", "8388608", "0,3", "0.0000001", "1.", " "]) {
      expect(capacityBytes(input)).toBeNull();
    }
  });

  it("distinguishes incomplete and unverified counts from available space", async () => {
    const data = maintenance(primary);
    Object.assign(data.report!, { limited: true, skipped: 3, other_links: 2, linked_bytes: null });
    await inspect(data);
    expect(screen.getByText(/Partial inventory/)).toHaveTextContent("3 entries or folders");
    expect(screen.getByText(/2 other links/)).toBeVisible();
    expect(screen.getByText("Unknown")).toBeVisible();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "30" } });
    expect(screen.getByText("Total space needed is unknown")).toBeVisible();
    expect(screen.queryByText(/left before overhead/)).toBeNull();
  });

  it("keeps the checklist temporary and resets it on every fresh check", async () => {
    await inspect();
    await userEvent.click(screen.getByLabelText("Reviewed old.gguf"));
    expect(screen.getByText(/Reviewed 1 of 3/)).toBeVisible();
    const filter = screen.getByLabelText("Show folder entries");
    await userEvent.selectOptions(filter, "Unreviewed");
    expect(screen.queryByText("old.gguf")).toBeNull();
    await userEvent.selectOptions(filter, "Downloads");
    expect(screen.getByText("Paused transfer")).toBeVisible();
    expect(screen.queryByText("Shared file identity")).toBeNull();
    await userEvent.click(button("Check again"));
    expect(screen.getByText(/Reviewed 0 of 3/)).toBeVisible();
    expect(screen.getByLabelText("Reviewed old.gguf")).not.toBeChecked();
  });

  it("marks a late folder check as stale if the library has already refreshed", async () => {
    const pending = deferred<ModelMaintenance>();
    const page = render(<Maintenance {...props} />);
    await choose();
    vi.mocked(api.modelMaintenance).mockReturnValueOnce(pending.promise);
    await userEvent.click(button("Check folder"));
    expect(select()).toBeDisabled();
    expect(button("Reload folders")).toBeDisabled();
    page.rerender(<Maintenance {...props} library={[...library]} />);
    await act(async () => pending.resolve(maintenance(primary)));
    expect(screen.getByText(/The library refreshed/)).toBeVisible();
    expect(screen.queryByText("old.gguf")).toBeNull();
    await userEvent.click(button("Check again"));
    expect(screen.getByText("old.gguf")).toBeVisible();
  });

  it("drops stale results and keeps native errors private when a folder is removed", async () => {
    await inspect();
    vi.mocked(api.modelMaintenance).mockRejectedValueOnce(new Error("/sensitive/location"));
    await userEvent.click(button("Check again"));
    expect(screen.getByRole("alert")).toHaveTextContent("Could not check this folder");
    expect(screen.queryByText(/sensitive|old.gguf/)).toBeNull();
    vi.mocked(api.modelMaintenance).mockResolvedValueOnce({ ...maintenance(primary), roots: [secondary] });
    await userEvent.click(button("Check folder"));
    expect(screen.getByRole("alert")).toHaveTextContent("folder is unavailable");
    expect(screen.queryByText("old.gguf")).toBeNull();
  });

  it("surfaces settings limits, offers a retry and keeps long lists bounded", async () => {
    const data = maintenance(primary);
    const first = data.report!.assets[2];
    data.report!.assets = Array.from({ length: 13 }, (_, i) => ({ ...first, path: String(i) + ".gguf" }));
    vi.mocked(api.modelMaintenance).mockRejectedValueOnce(new Error("PRIVATE"));
    render(<Maintenance {...props} />);
    await userEvent.click(button("Choose a folder"));
    expect(screen.getByRole("alert")).toHaveTextContent("Could not read");
    await choose();
    vi.mocked(api.modelMaintenance).mockResolvedValueOnce({ ...data, settings_known: false });
    await userEvent.click(button("Check folder"));
    expect(screen.getByText(/Some configured folders/)).toBeVisible();
    expect(screen.queryByText("12.gguf")).toBeNull();
    await userEvent.click(button("Show more (12 of 13)"));
    expect(screen.getByText("12.gguf")).toBeVisible();
  });

  it("copies only previewed category counts and reports a clipboard failure", async () => {
    await inspect();
    const user = userEvent.setup();
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("private")).mockResolvedValueOnce();
    await user.click(screen.getByText("Preview redacted counts"));
    const preview = screen.getByLabelText("Folder check counts").textContent!;
    expect(preview).toEqual(redactedCounts(maintenance(primary).report!));
    expect(preview).not.toMatch(/[.]gguf|Users|Anvil|4294967296|private/i);
    expect(JSON.parse(preview).flags).toEqual({ alias: 1, missing_link: 1, paused: 1 });
    expect(copy).not.toHaveBeenCalled();
    await user.click(button("Copy counts"));
    expect(screen.getByText(/copy it manually/)).toBeVisible();
    await user.click(button("Copy counts"));
    expect(copy).toHaveBeenLastCalledWith(preview);
    expect(screen.getByText("Copied.")).toBeVisible();
  });
});
