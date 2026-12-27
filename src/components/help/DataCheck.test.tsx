import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../../lib/api";
import { DataCheck, dataSummary } from "./DataCheck";

vi.mock("../../lib/api", async orig => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});

async function open() {
  const user = userEvent.setup();
  render(<DataCheck />);
  await user.click(screen.getByText("Check saved data before a backup"));
  return user;
}

describe("local record check", () => {
  it("scans on request and clears the previous report if a new request fails", async () => {
    vi.clearAllMocks();
    const user = await open();
    expect(api.auditData).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Check saved data" }));
    expect(await screen.findByText(/No issues found/)).toBeVisible();
    vi.mocked(api.auditData).mockRejectedValueOnce(new Error("Desktop only"));
    await user.click(screen.getByText("Check again"));
    expect(await screen.findByText("Desktop only")).toBeVisible();
    expect(screen.queryByText(/No issues found/)).toBeNull();
    expect(screen.queryByText("Copy counts as JSON")).toBeNull();
  });

  it("explains missing baselines and copies just the allowlisted counts", async () => {
    const r = await api.auditData();
    const results = { files: 3, readable: 2, bytes: 4096, issues: { unresolved_baseline: 1, limit: 1 }, path: "PRIVATE" };
    vi.mocked(api.auditData).mockResolvedValueOnce({ ...r, results });
    const user = await open();
    await user.click(screen.getByText("Check saved data"));
    expect(await screen.findByText(/Cannot open the original/)).toBeVisible();
    expect(screen.getByText(/Scan limit reached/)).toBeVisible();
    expect(screen.getByText("4.0 KiB")).toBeVisible();
    await user.click(screen.getByText("Copy counts as JSON"));
    const summary = await navigator.clipboard.readText();
    expect(summary).not.toContain("PRIVATE");
    expect(JSON.parse(summary).results.issues.unresolved_baseline).toBe(1);
  });

  it("fails closed on unknown issue types or nonnumeric counts", async () => {
    const r = await api.auditData();
    expect(() => dataSummary({ ...r, chats: { ...r.chats, bytes: Number.NaN } })).toThrow();
    const issues = { limit: 0, private_note: 1 };
    expect(() => dataSummary({ ...r, profiles: { ...r.profiles, issues } })).toThrow();
  });
});
