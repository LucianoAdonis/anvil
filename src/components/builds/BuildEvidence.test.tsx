import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildView } from "../../test/fixtures";
import { deferred } from "../../test/deferred";
import BuildEvidence, { redactedReport, Source } from "./BuildEvidence";

const inspect = () => screen.getByLabelText("Inspect a report");
const details = () => within(screen.getByRole("region", { name: "Report details" }));
async function open(view = buildView) {
  render(<BuildEvidence view={view} />);
  await userEvent.click(screen.getByRole("button", { name: "Review evidence" }));
}

describe("Bundled build evidence", () => {
  afterEach(() => vi.restoreAllMocks());

  it("distinguishes proxy speed from same-model support and resets the active evidence for each pick", async () => {
    await open();
    expect(details().getByText(/Used · Proxy/)).toBeVisible();
    expect(screen.getByText(/No contributor matches all four/)).toBeVisible();
    await userEvent.selectOptions(screen.getByLabelText("Evidence selection"), "exact");
    expect(screen.getByText(/Showing 0 of 0/)).toBeVisible();
    expect(screen.queryByLabelText("Inspect a report")).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText("Model pick"), "offload");
    expect(details().getByText(/Used · Same catalog model and tier/)).toBeVisible();
    expect(details().getByText("Quant label differs from the pick.")).toBeVisible();
    expect(screen.getByLabelText("Evidence selection")).toHaveValue("used");
  });

  it("traces included and excluded rows and treats unknown context as unverified", async () => {
    await open();
    await userEvent.selectOptions(screen.getByLabelText("Evidence selection"), "tier");
    await userEvent.selectOptions(inspect(), "1");
    expect(details().getByText(/Excluded · Placement outside/)).toBeVisible();
    await userEvent.selectOptions(inspect(), "2");
    expect(details().getByText(/Context unknown/)).toBeVisible();
    const input = screen.getByLabelText("Minimum reported context");
    fireEvent.change(input, { target: { value: "65536" } });
    expect(screen.getByText(/Showing 2 of 7/)).toHaveTextContent("Unknown values are excluded");
    expect(inspect()).toHaveValue("0");
    fireEvent.change(input, { target: { value: "1e3" } });
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByLabelText("Inspect a report")).toBeNull();
  });

  it("limits direct support to identical model, tier, placement group and quant", async () => {
    const view = structuredClone(buildView);
    const book = view.evidence!;
    book.offload!.assessments[1].quant_match = true;
    book.rows[1].report.quant = view.plan.offload!.quant;
    await open(view);
    await userEvent.selectOptions(screen.getByLabelText("Model pick"), "offload");
    await userEvent.selectOptions(screen.getByLabelText("Evidence selection"), "exact");
    expect(screen.getByText(/Showing 1 of 1/)).toBeVisible();
    expect(details().getByText("Quant label matches the pick.")).toBeVisible();
    expect(screen.queryByText(/No contributor matches all four/)).toBeNull();
  });

  it("discloses an entire source dependency and shows missing prefill after exclusion", async () => {
    const view = structuredClone(buildView);
    view.evidence!.offload!.withheld = [{ source_row: 1, removed: 2, remaining: 3, decode: [26, 45.2], prefill: null }];
    await open(view);
    await userEvent.click(screen.getByText("Check dependence on a source"));
    await userEvent.selectOptions(screen.getByLabelText("Withhold source"), "0");
    expect(screen.getByText(/No contributors remain/)).toBeVisible();
    await userEvent.selectOptions(screen.getByLabelText("Model pick"), "offload");
    await userEvent.click(screen.getByText("Check dependence on a source"));
    await userEvent.selectOptions(screen.getByLabelText("Withhold source"), "1");
    expect(screen.getByText(/Remaining decode 26 to 45.2/)).toHaveTextContent("prefill unreported");
    expect(screen.getByText(/2 removed · 3 remaining/)).toBeVisible();
  });

  it("groups reported labels across tiers without estimating missing context or comparing their speeds", async () => {
    await open();
    await userEvent.selectOptions(screen.getByLabelText("Evidence selection"), "related");
    await userEvent.click(screen.getByText(/Compare matching report labels/));
    const table = within(screen.getByRole("table", { name: "Matching report labels" }));
    expect(table.getAllByRole("row")).toHaveLength(3);
    expect(table.getByText("RTX 5080 16 GB")).toBeVisible();
    expect(table.getAllByText("Unknown")).toHaveLength(2);
    expect(table.getAllByRole("link")).toHaveLength(2);
    expect(screen.getByText(/separate observations/)).toBeVisible();
  });

  it("never copies source text, URLs, notes, device details, raw flags or unsupported categories", async () => {
    const view = structuredClone(buildView);
    const report = view.evidence!.rows[0].report;
    Object.assign(report, { flags: "PRIVATE", model: "PRIVATE", engine: "PRIVATE", setup: "PRIVATE", note: "PRIVATE",
      source_url: "https://PRIVATE.invalid/secret", placement: "PRIVATE", context: 0 });
    expect(redactedReport(report)).not.toMatch(/PRIVATE|secret/);
    expect(JSON.parse(redactedReport(report))).toMatchObject({ placement: null, reported_context: null, decode_tps: 72.5 });
    const user = userEvent.setup();
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    render(<BuildEvidence view={view} />);
    await user.click(screen.getByRole("button", { name: "Review evidence" }));
    await user.click(screen.getByText("Prepare a reproduction checklist"));
    const preview = screen.getByLabelText("Reproduction checklist preview").textContent;
    expect(preview).toBe(redactedReport(report));
    expect(copy).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Copy checklist" }));
    expect(copy).toHaveBeenCalledExactlyOnceWith(preview);
  });

  it("does not claim the new report was copied when a previous clipboard request settles late", async () => {
    const user = userEvent.setup();
    const pending = deferred<void>();
    vi.spyOn(navigator.clipboard, "writeText").mockReturnValueOnce(pending.promise);
    render(<BuildEvidence view={buildView} />);
    await user.click(screen.getByRole("button", { name: "Review evidence" }));
    await user.selectOptions(screen.getByLabelText("Evidence selection"), "tier");
    await user.click(screen.getByText("Prepare a reproduction checklist"));
    await user.click(screen.getByRole("button", { name: "Copy checklist" }));
    await user.selectOptions(inspect(), "1");
    await act(async () => pending.resolve());
    expect(screen.queryByText("Copied.")).toBeNull();
  });

  it("discards an offload selection when a new plan only offers GPU weights", async () => {
    const page = render(<BuildEvidence view={buildView} />);
    await userEvent.click(screen.getByRole("button", { name: "Review evidence" }));
    await userEvent.selectOptions(screen.getByLabelText("Model pick"), "offload");
    const next = structuredClone(buildView);
    next.plan.offload = null;
    next.evidence!.offload = null;
    page.rerender(<BuildEvidence view={next} />);
    await userEvent.click(screen.getByRole("button", { name: "Review evidence" }));
    expect(screen.queryByLabelText("Model pick")).toBeNull();
    expect(details().getByText(/Used · Proxy/)).toBeVisible();
    expect(screen.getByText(/Proxy reports can lack architecture/)).toBeVisible();
  });

  it("never offers unfamiliar URLs as active source links", () => {
    render(<><Source url="javascript:alert(1)" /><Source url="https://user:pass@host.test/" /><Source url="??" /></>);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getAllByText("Source unavailable")).toHaveLength(3);
  });

  it("withholds attribution to stale pick metadata and supports review without a pick", async () => {
    const view = structuredClone(buildView);
    view.evidence!.full_gpu!.model_id = "replaced";
    await open(view);
    expect(screen.getByText(/does not identify the current pick/)).toBeVisible();
    expect(screen.queryByText(/Used · /)).toBeNull();
    expect(screen.getByLabelText("Evidence selection")).toHaveValue("tier");
  });
});
