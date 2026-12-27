import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CommandPalette, filterPalette, privatePalette, type PaletteItem } from "./CommandPalette";
import { paletteRuns } from "./paletteRuns";
import { api } from "../../lib/api";
import { NavContext } from "../../lib/nav";
import { qualityResult, codeCheckResult, results } from "../../test/fixtures";
import { deferred } from "../../test/deferred";

vi.mock("../../lib/api", async orig => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});

const run = vi.fn();
const goTo = vi.fn();
const close = vi.fn();
const items: PaletteItem[] = [
  { id: "page-engines", label: "Engines", group: "Pages", keywords: "servers", run },
  { id: "act-backup", label: "Transfer settings", group: "Actions", keywords: "export backup", run },
  { id: "term-prefill", label: "Prefill", group: "Glossary", run },
  { id: "run-stop-secret", label: "Stop private", group: "Profiles", run, confirm: "Stop now?" },
];

function Palette({ commands = items }: { commands?: PaletteItem[] }) {
  const [hide, change] = useState(privatePalette);
  return <NavContext.Provider value={goTo}>
    <CommandPalette items={commands} onClose={close} hideLocal={hide} setHideLocal={change} />
  </NavContext.Provider>;
}

const choices = () => within(screen.getByRole("listbox"));
const input = () => screen.getByRole("combobox", { name: /Type a page/ });
const scope = () => screen.getByLabelText("Search category");

afterEach(() => { localStorage.clear(); vi.clearAllMocks(); });

it("scopes searches and matches separate terms across fields", async () => {
  const user = userEvent.setup();
  render(<Palette />);
  await user.type(input(), "backup transfer");
  expect(choices().getByRole("option")).toHaveTextContent("Transfer settings");
  await user.selectOptions(scope(), "Glossary");
  expect(choices().getByRole("option")).toHaveTextContent("Prefill");
  expect(input()).toHaveFocus();
  expect(api.resultsSummaries).not.toHaveBeenCalled();
});

it("persists built-in favorites without saving queries or profile names", async () => {
  const user = userEvent.setup();
  const { unmount } = render(<Palette />);
  await user.type(input(), "transfer");
  await user.click(screen.getByText("Add favorite"));
  expect(localStorage.getItem("anvil.palette.favorites.v1")).toBe('["act-backup"]');
  unmount();
  render(<Palette />);
  await user.selectOptions(scope(), "Favorites");
  expect(choices().getByRole("option")).toHaveTextContent("Transfer settings");
  await user.click(screen.getByText("Remove favorite"));
  expect(choices().queryByRole("option")).toBeNull();
  await user.selectOptions(scope(), "Profiles");
  expect(screen.queryByText("Add favorite")).toBeNull();
});

it("keeps personal entries hidden between sessions and drops pending history", async () => {
  const user = userEvent.setup();
  const pending = deferred<typeof results>();
  vi.mocked(api.resultsSummaries).mockReturnValueOnce(pending.promise);
  const { unmount } = render(<Palette />);
  await user.selectOptions(scope(), "Saved runs");
  expect(choices().getByText("Reading local history...")).toBeVisible();
  await user.click(screen.getByText("Hide local entries"));
  await act(async () => pending.resolve(results));
  expect(choices().queryByText(/private|qwen/i)).toBeNull();
  unmount();
  render(<Palette />);
  expect(within(scope()).queryByText("Saved runs")).toBeNull();
  expect(screen.getByText("Show local entries")).toBeVisible();
  expect(choices().queryByText(/private/)).toBeNull();
});

it("opens an eligible repeat review on demand and never indexes arbitrary notes or addresses", async () => {
  const user = userEvent.setup();
  const row = { ...results[0], id: "hidden-id", label: "hidden-note", model: "/hidden-path/test.gguf" };
  const data = [row, { ...row, id: "remote", endpoint: "network" }, { ...row, id: "old", source: "llmbench" }];
  vi.mocked(api.resultsSummaries).mockResolvedValueOnce(data);
  const entries = paletteRuns(data, true, goTo);
  expect(entries).toHaveLength(1);
  expect(JSON.stringify(entries)).not.toMatch(/hidden|loopback|8080/);
  expect(filterPalette(entries, "hidden")).toHaveLength(0);
  render(<Palette />);
  await user.selectOptions(scope(), "Repeat this test");
  await choices().findByText(/test · /);
  await user.keyboard("{Enter}");
  expect(goTo).toHaveBeenCalledWith("benchmarks", "repeat:hidden-id");
  expect(api.benchRun).not.toHaveBeenCalled();
});

it("ignores duplicate IDs and keeps a late failure out of another category", async () => {
  const user = userEvent.setup();
  expect(paletteRuns([results[0], results[0]], false, goTo)).toEqual([]);
  const late = deferred<typeof results>();
  vi.mocked(api.resultsSummaries).mockReturnValueOnce(late.promise);
  render(<Palette />);
  await user.selectOptions(scope(), "Saved runs");
  await user.selectOptions(scope(), "Pages");
  await act(async () => late.reject(Error("private path")));
  expect(choices().getByRole("option")).toHaveTextContent("Engines");
  expect(screen.queryByText(/private path/)).toBeNull();
});

it("confirms disruptive operations separately and puts initial focus on Cancel", async () => {
  const user = userEvent.setup();
  render(<Palette />);
  await user.selectOptions(scope(), "Profiles");
  await user.keyboard("{Enter}");
  expect(run).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(close).not.toHaveBeenCalled();
  await user.keyboard("{Enter}");
  await user.click(screen.getByText("Confirm action"));
  expect(run).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it("allows keyboard users to reach entries beyond the initial list", async () => {
  const user = userEvent.setup();
  render(<Palette commands={Array.from({ length: 50 }, (_, i) => ({ ...items[0], id: String(i), label: "Page " + i }))} />);
  expect(choices().getAllByRole("option")).toHaveLength(40);
  await user.click(screen.getByText("Show more"));
  expect(choices().getByText("Page 40").closest('[role="option"]')).toHaveAttribute("aria-selected", "true");
  expect(input()).toHaveFocus();
});


it("distinguishes versioned check suites and separates requested and observed thinking", () => {
  const list = paletteRuns([qualityResult, codeCheckResult], false, goTo);
  expect(list.map(item => item.label).join(" ")).toMatch(/Quality/);
  expect(list.map(item => item.label).join(" ")).toMatch(/Code check/);
  expect(list[0].detail).toMatch(/requested .*observed/);
});
