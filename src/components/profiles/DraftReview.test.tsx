import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockDefaultsApi, mockEffectiveApi, mockUxApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), defaultsApi: mockDefaultsApi(), uxApi: mockUxApi(), effectiveApi: mockEffectiveApi() };
});

import { api, type Profile } from "../../lib/api";
import { profiles } from "../../test/fixtures";
import { deferred } from "../../test/deferred";
import Profiles from "../../pages/Profiles";

const source: Profile = { ...profiles[0], name: "baseline", context: 8192, parallel: 1, top_k: 12 };
const sample: Profile = {
  ...source, name: "candidate", model: "another", context: 65536, parallel: 4, top_k: 40, top_p: 0.95, port: 9940,
  thinking: "on", env: { PRIVATE_KEY: "secret-value" }, args: ["--api-key", "hidden-argument"], extra: { flag: "hidden-flag" },
};
const other: Profile = { ...sample, engine: "ollama", name: "other" };

async function open() {
  vi.mocked(api.profilesList).mockResolvedValue([source, sample, other]);
  render(<Profiles />);
  await userEvent.click(await screen.findByText("baseline"));
}

const field = (name: string) => screen.getByRole("textbox", { name });
const button = (name: string) => screen.getByRole("button", { name });

describe("profile drafts", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reviews and selectively restores fields, including returning a port to its saved value", async () => {
    await open();
    fireEvent.change(field("Context"), { target: { value: "16384" } });
    fireEvent.change(screen.getByLabelText("Port"), { target: { value: "7777" } });
    await userEvent.click(screen.getByText("2 unsaved changes"));
    const review = within(screen.getByRole("table", { name: "Unsaved settings" }));
    expect(review.getByRole("row", { name: /Context/ })).toHaveTextContent("8,192");
    await userEvent.click(review.getByRole("button", { name: "Restore Context" }));
    expect(field("Context")).toHaveValue("8192");
    expect(screen.getByLabelText("Port")).toHaveValue(7777);
    await userEvent.click(button("Revert draft"));
    expect(screen.getByLabelText("Port")).toHaveValue(1235);
    await userEvent.click(button("Undo revert"));
    expect(screen.getByLabelText("Port")).toHaveValue(7777);
    expect(api.profileSave).not.toHaveBeenCalled();
  });

  it("retains unsaved advanced text and an unfinished rename across New and default selections within the page", async () => {
    await open();
    fireEvent.change(field("Name"), { target: { value: "variant" } });
    await userEvent.click(screen.getByRole("switch", { name: "Show advanced options" }));
    fireEvent.change(screen.getByLabelText("Raw arguments"), { target: { value: '--alias "not done' } });
    await userEvent.click(button("New profile"));
    fireEvent.change(field("Name"), { target: { value: "secondary" } });
    await userEvent.click(button("Fast chat (LM Studio)"));
    const held = within(screen.getByRole("region", { name: "Unsaved drafts" }));
    expect(held.getByRole("button", { name: "Resume secondary" })).toBeVisible();
    await userEvent.click(held.getByRole("button", { name: "Resume variant" }));
    expect(field("Name")).toHaveValue("variant");
    expect(screen.getByLabelText("Raw arguments")).toHaveValue('--alias "not done');
    expect(button("Save as copy")).toBeVisible();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(api.profileSave).not.toHaveBeenCalled();
    expect(api.engineStart).not.toHaveBeenCalled();
  });

  it("stages just the selected same-engine settings, omits private values and undoes the transfer", async () => {
    await open();
    await userEvent.click(button("Compare settings"));
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.selectOptions(dialog.getByLabelText("Source profile"), "candidate");
    fireEvent.keyDown(dialog.getByLabelText("Source profile"), { ctrlKey: true, key: "Enter" });
    fireEvent.keyDown(dialog.getByLabelText("Source profile"), { ctrlKey: true, key: "s" });
    expect(api.profileValidate).not.toHaveBeenCalled();
    expect(dialog.getByText(/thinking differs/i)).toBeVisible();
    expect(dialog.getByText(/262,144 total tokens/)).toBeVisible();
    expect(screen.getByRole("dialog").textContent).not.toMatch(/hidden-flag|secret-value|hidden-argument|PRIVATE_KEY/);
    expect(dialog.queryByLabelText("Use Environment variables")).toBeNull();
    expect(dialog.queryByLabelText("Use Port")).toBeNull();
    expect(dialog.queryByLabelText("Use Model")).toBeNull();
    await userEvent.click(dialog.getByLabelText("Use Context"));
    await userEvent.click(dialog.getByLabelText("Use Parallel"));
    await userEvent.click(dialog.getByRole("button", { name: "Apply 2 settings" }));
    expect(field("Context")).toHaveValue("65536");
    expect(field("Parallel")).toHaveValue("4");
    expect(screen.getByLabelText("Thinking")).toHaveValue("off");
    expect(field("Model")).toHaveValue(source.model);
    expect(screen.getByLabelText("Port")).toHaveValue(1235);
    expect(api.profileSave).not.toHaveBeenCalled();
    expect(api.engineStart).not.toHaveBeenCalled();
    await userEvent.click(button("Undo transfer"));
    expect(field("Context")).toHaveValue("8192");
    expect(field("Parallel")).toHaveValue("1");
  });

  it("clears a pending transfer on switching to a different engine and offers comparison only", async () => {
    await open();
    await userEvent.click(button("Compare settings"));
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.selectOptions(dialog.getByLabelText("Source profile"), "candidate");
    await userEvent.click(dialog.getByLabelText("Use Context"));
    await userEvent.selectOptions(dialog.getByLabelText("Source profile"), "other");
    expect(dialog.getByText(/different engines/i)).toBeVisible();
    expect(dialog.queryByRole("checkbox")).toBeNull();
    expect(dialog.queryByRole("button", { name: /^Apply/ })).toBeNull();
    await userEvent.selectOptions(dialog.getByLabelText("Source profile"), "candidate");
    expect(dialog.getByLabelText("Use Context")).not.toBeChecked();
  });

  it("allows a preset to be undone including environment rows and arguments", async () => {
    await open();
    await userEvent.click(button("New profile"));
    await userEvent.click(screen.getByRole("switch", { name: "Show advanced options" }));
    fireEvent.change(screen.getByLabelText("Raw arguments"), { target: { value: "--verbose" } });
    await userEvent.click(button("Add environment variable"));
    await userEvent.type(screen.getByLabelText("Environment variables 1 name"), "TEST");
    await userEvent.type(screen.getByLabelText("Environment variables 1 value"), "1");
    await userEvent.selectOptions(screen.getByLabelText("Task preset"), "lmstudio-agents-x4");
    await userEvent.click(button("Use preset"));
    expect(field("Parallel")).toHaveValue("4");
    await userEvent.click(button("Undo preset"));
    expect(screen.getByLabelText("Raw arguments")).toHaveValue("--verbose");
    expect(screen.getByLabelText("Environment variables 1 value")).toHaveValue("1");
    expect(field("Parallel")).toHaveValue("");
  });

  it("keeps collisions in a new draft from exposing actions for the saved profile", async () => {
    await open();
    await userEvent.click(button("New profile"));
    fireEvent.change(field("Name"), { target: { value: "candidate" } });
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
    expect(screen.getByText(/already uses this name/i)).toBeVisible();
    fireEvent.keyDown(field("Name"), { ctrlKey: true, key: "Enter" });
    expect(api.engineStart).not.toHaveBeenCalled();
    expect(api.profileDelete).not.toHaveBeenCalled();
  });

  it("drops stale validations after a draft switch", async () => {
    await open();
    const waiting = deferred<string[]>();
    vi.mocked(api.profileValidate).mockReturnValueOnce(waiting.promise);
    await userEvent.click(button("Save"));
    await waitFor(() => expect(api.profileValidate).toHaveBeenCalled());
    await userEvent.click(button("New profile"));
    await act(async () => waiting.resolve([]));
    expect(api.profileSave).not.toHaveBeenCalled();
    expect(field("Name")).toHaveValue("new-profile");
  });

  it("asks before replacing a saved profile changed while a draft was set aside", async () => {
    await open();
    fireEvent.change(field("Context"), { target: { value: "2048" } });
    await userEvent.click(within(screen.getByRole("region", { name: "Saved profiles" })).getByText("baseline"));
    fireEvent.change(field("Context"), { target: { value: "4096" } });
    vi.mocked(api.profilesList).mockResolvedValueOnce([source, sample, other]).mockResolvedValue([{ ...source, context: 4096 }, sample, other]);
    await userEvent.click(button("Save"));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalledTimes(1));
    await userEvent.click(button("Resume baseline"));
    expect(field("Context")).toHaveValue("2048");
    expect(screen.getByText(/already uses this name/i)).toBeVisible();
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    await userEvent.click(button("Save"));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Replace it"));
    expect(api.profileSave).toHaveBeenCalledTimes(1);
    expect(api.profileDelete).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("avoids deleting the only file on a case-only rename", async () => {
    await open();
    fireEvent.change(field("Name"), { target: { value: "BASELINE" } });
    fireEvent.change(field("Context"), { target: { value: "2048" } });
    await userEvent.click(button("Rename"));
    expect(await screen.findByText(/capitalization alone/i)).toBeVisible();
    expect(api.profileDelete).not.toHaveBeenCalled();
    expect(api.profileSave).not.toHaveBeenCalled();
    await userEvent.click(button("Keep saved spelling"));
    expect(field("Name")).toHaveValue("baseline");
    expect(field("Context")).toHaveValue("2048");
  });

  it("can dismiss an unsaved draft after confirmation without touching saved profiles", async () => {
    await open();
    fireEvent.change(field("Context"), { target: { value: "2048" } });
    await userEvent.click(button("New profile"));
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    await userEvent.click(button("Discard baseline"));
    expect(button("Resume baseline")).toBeVisible();
    await userEvent.click(button("Discard baseline"));
    expect(screen.queryByRole("region", { name: "Unsaved drafts" })).toBeNull();
    expect(api.profileDelete).not.toHaveBeenCalled();
    expect(api.profileSave).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("undoes only untouched parts of a transfer and keeps later changes", async () => {
    await open();
    await userEvent.click(button("Compare settings"));
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.click(dialog.getByLabelText("Use Context"));
    await userEvent.click(dialog.getByLabelText("Use Parallel"));
    await userEvent.click(dialog.getByRole("button", { name: "Apply 2 settings" }));
    fireEvent.change(field("Context"), { target: { value: "2048" } });
    fireEvent.change(field("Model"), { target: { value: "edited-later" } });
    await userEvent.click(button("Undo transfer"));
    expect(field("Context")).toHaveValue("2048");
    expect(field("Model")).toHaveValue("edited-later");
    expect(field("Parallel")).toHaveValue("1");
    await userEvent.click(button("Redo"));
    expect(field("Parallel")).toHaveValue("4");
    expect(field("Context")).toHaveValue("2048");
  });

  it("requires a fresh profile list before saving even when another profile appears after mount", async () => {
    await open();
    await userEvent.click(button("New profile"));
    vi.mocked(api.profilesList).mockRejectedValueOnce(new Error("read failed"));
    await userEvent.click(button("Save"));
    expect(await screen.findByText(/could not verify saved profiles/i)).toBeVisible();
    expect(api.profileSave).not.toHaveBeenCalled();
    vi.mocked(api.profilesList).mockResolvedValueOnce([{ ...source, name: "new-profile" }]);
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    await userEvent.click(button("Save"));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Replace it"));
    expect(api.profileSave).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("retains the draft without overwriting a changed source or deleting it on rename", async () => {
    await open();
    fireEvent.change(field("Name"), { target: { value: "renamed" } });
    vi.mocked(api.profilesList).mockResolvedValueOnce([{ ...source, context: 4096 }]);
    await userEvent.click(button("Rename"));
    expect(await screen.findByText(/changed or disappeared/i)).toBeVisible();
    expect(field("Name")).toHaveValue("renamed");
    expect(api.profileSave).not.toHaveBeenCalled();
    expect(api.profileDelete).not.toHaveBeenCalled();
  });

  it("blocks delete while a save is pending", async () => {
    await open();
    const saving = deferred<void>();
    vi.mocked(api.profileSave).mockReturnValueOnce(saving.promise);
    await userEvent.click(button("Save"));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalledOnce());
    expect(button("Delete")).toBeDisabled();
    fireEvent.click(button("Delete"));
    expect(api.profileDelete).not.toHaveBeenCalled();
    await act(async () => saving.resolve());
  });

  it("blocks keyboard save during a pending deletion", async () => {
    await open();
    const deleting = deferred<void>();
    vi.mocked(api.profileDelete).mockReturnValueOnce(deleting.promise);
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(true);
    await userEvent.click(button("Delete"));
    await waitFor(() => expect(api.profileDelete).toHaveBeenCalledOnce());
    expect(button("Save")).toBeDisabled();
    fireEvent.keyDown(field("Name"), { ctrlKey: true, key: "s" });
    expect(api.profileValidate).not.toHaveBeenCalled();
    await act(async () => deleting.resolve());
    confirm.mockRestore();
  });

  it("reports a partially saved rename and refreshes the two stored names", async () => {
    await open();
    fireEvent.change(field("Name"), { target: { value: "renamed" } });
    vi.mocked(api.profilesList).mockResolvedValueOnce([source]).mockResolvedValueOnce([source, { ...source, name: "renamed" }]);
    vi.mocked(api.profileDelete).mockRejectedValueOnce(new Error("file busy"));
    await userEvent.click(button("Rename"));
    expect(await screen.findByText(/saved.*renamed.*could not remove.*baseline/i)).toBeVisible();
    const saved = within(screen.getByRole("region", { name: "Saved profiles" }));
    expect(saved.getByText("baseline")).toBeVisible();
    expect(saved.getByText("renamed")).toBeVisible();
    expect(api.profileSave).toHaveBeenCalledOnce();
    expect(api.profileDelete).toHaveBeenCalledOnce();
  });
});
