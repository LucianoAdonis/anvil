import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { api, optimizeApi, type ResponseReport } from "../../lib/api";
import { previewReport } from "../../lib/previewResponses";
import { deferred } from "../../test/deferred";
import { ResponseChecks } from "./ResponseChecks";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockOptimizeApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), optimizeApi: mockOptimizeApi() };
});

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const edit = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const checked = () => screen.findByRole("table", { name: "Counts by rule" });
const cases = () => within(screen.getByRole("table", { name: "Cases by outcome" }));

describe("Response checks", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it("checks nested escaped JSON fields, string types, duplicate keys and individual rule changes", async () => {
    render(<ResponseChecks active />);
    edit("Rule 1", "string_at");
    edit("JSON Pointer 1", "/labels/0/a~1b");
    edit("Text for rule 1", "yes");
    click("Add rule");
    edit("Rule 2", "field");
    edit("JSON Pointer 2", "/labels/0/a~1b");
    edit("Baseline reply", '{"labels":[{"a/b":true}]}');
    edit("Candidate reply", '{"labels":[{"a/b":"yes"}]}');
    click("Check responses");
    await checked();
    expect(cases().getByText("1. Wrong JSON type")).toBeInTheDocument();
    expect(cases().getByText("Gained")).toBeInTheDocument();
    edit("Inspect rule", "1");
    expect(cases().getByText("Both pass")).toBeInTheDocument();
    edit("Candidate reply", '{"labels":[],"labels":[{"a/b":"yes"}]}');
    expect(screen.queryByText("Check results")).toBeNull();
    click("Check responses");
    await checked();
    expect(cases().getByText(/Invalid JSON or duplicate key/)).toBeInTheDocument();
  });

  it("preserves literal whitespace, counts Unicode code points and distinguishes blanks from absent replies", async () => {
    render(<ResponseChecks active />);
    edit("Rule 1", "expected");
    edit("Expected answer", "A.🐝");
    edit("Candidate reply", "A.🐝");
    click("Add rule");
    edit("Rule 2", "max_chars");
    edit("Maximum characters 2", "3");
    click("Check responses");
    const table = await checked();
    expect(table).toHaveTextContent("Missing");
    expect(cases().getByText("Unpaired")).toBeInTheDocument();
    expect(cases().getByText("Pass")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Count baseline reply as blank"));
    edit("Candidate reply", "A.🐝 ");
    click("Check responses");
    await checked();
    expect(cases().getByText(/Blank reply/)).toBeInTheDocument();
    expect(cases().getByText(/Different text/)).toHaveTextContent("Over character limit");
    expect(cases().getByText("Both fail")).toBeInTheDocument();
  });

  it("imports a batch only after review and navigates paired gains and regressions without scoring unpaired rows", async () => {
    render(<ResponseChecks active />);
    edit("Rule 1", "expected");
    edit("Candidate reply", "old draft");
    click("Import cases");
    edit("Reply cases as JSON Lines", [
      '{"baseline":"one","candidate":"wrong","expected":"one"}',
      '{"baseline":"No","candidate":"yes","expected":"yes"}',
      '{"candidate":"green","expected":"green"}',
    ].join("\n"));
    click("Validate import");
    await screen.findByText(/3 cases ready/);
    expect(screen.getByLabelText("Candidate reply")).toHaveValue("old draft");
    click("Replace cases");
    click("Check responses");
    await checked();
    expect(screen.getByRole("status")).toHaveTextContent("2 of 3 complete pairs · 1 gained · 1 lost");
    edit("Show cases", "Gained");
    expect(cases().queryByText("Review 1")).toBeNull();
    click("Review 2");
    expect(screen.getByLabelText("Expected answer")).toHaveValue("yes");
    expect(screen.getByLabelText("Baseline reply")).toHaveValue("No");
    edit("Show cases", "Lost");
    expect(cases().getByText("Review 1")).toBeInTheDocument();
    edit("Show cases", "Unpaired");
    expect(cases().getByText("Review 3")).toBeInTheDocument();
  });

  it("rejects malformed batches without echoing unknown fields or replacing current replies", async () => {
    render(<ResponseChecks active />);
    edit("Candidate reply", "original");
    click("Import cases");
    edit("Reply cases as JSON Lines", '{"candidate":"ok"}\n{"prompt":"private-value"}');
    click("Validate import");
    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveTextContent("private-value");
    expect(screen.queryByText("Replace cases")).toBeNull();
    click("Cancel");
    expect(screen.getByLabelText("Candidate reply")).toHaveValue("original");
    expect(optimizeApi.evaluate).not.toHaveBeenCalled();
  });

  it("round trips reusable rules with an explicit privacy warning and no case data", async () => {
    render(<ResponseChecks active />);
    edit("Rule 1", "excludes");
    edit("Text for rule 1", "sensitive-literal");
    edit("Candidate reply", "private-answer");
    click("Export recipe");
    const preview = await screen.findByLabelText("Recipe preview") as HTMLTextAreaElement;
    expect(screen.getByText(/Includes rule text/)).toBeInTheDocument();
    expect(JSON.parse(preview.value)).toEqual({ version: 1, rules: [{ kind: "excludes", value: "sensitive-literal" }] });
    const text = preview.value;
    click("Save JSON");
    await screen.findByText(/Saved to/);
    expect(api.exportSave).toHaveBeenCalledWith("anvil-check-recipe.json", expect.any(Blob));
    click("Close");
    edit("Rule 1", "starts_with");
    click("Import recipe");
    edit("Check recipe as JSON", text);
    click("Validate import");
    await screen.findByText(/rules ready/);
    click("Replace rules");
    expect(screen.getByLabelText("Text for rule 1")).toHaveValue("sensitive-literal");
    expect(screen.getByLabelText("Candidate reply")).toHaveValue("private-answer");
  });

  it("saves exactly the counts preview and no replies, rule values or field names", async () => {
    render(<ResponseChecks active />);
    edit("Rule 1", "string_at");
    edit("JSON Pointer 1", "/sensitive-field");
    edit("Text for rule 1", "private-expectation");
    edit("Candidate reply", '{"sensitive-field":"secret-reply"}');
    click("Check responses");
    await checked();
    click("Export counts");
    const preview = screen.getByLabelText("Counts preview") as HTMLTextAreaElement;
    expect(preview.value).toContain("JSON string value");
    expect(preview.value).not.toMatch(/sensitive-field|private-expectation|secret-reply/);
    click("Save Markdown");
    await screen.findByText(/Saved to/);
    const [file, blob] = vi.mocked(api.exportSave).mock.calls[0];
    expect(file).toBe("anvil-response-summary.md");
    expect(await blob.text()).toBe(preview.value);
    expect(optimizeApi.promptSave).not.toHaveBeenCalled();
    expect(api.enginesDetect).not.toHaveBeenCalled();
  });

  it("keeps rules when clearing cases and preserves edits through switching views", async () => {
    const view = render(<ResponseChecks active />);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    edit("Rule 1", "starts_with");
    edit("Text for rule 1", "OK");
    edit("Candidate reply", "OK");
    click("Add case");
    edit("Baseline reply", "OK");
    view.rerender(<ResponseChecks active={false} />);
    expect(screen.queryByDisplayValue("OK")).toBeNull();
    view.rerender(<ResponseChecks active />);
    expect(screen.getByLabelText("Baseline reply")).toHaveValue("OK");
    click("Clear replies");
    expect(screen.getByLabelText("Baseline reply")).toHaveValue("OK");
    confirm.mockReturnValue(true);
    click("Remove case");
    expect(screen.getByLabelText("Candidate reply")).toHaveValue("OK");
    click("Clear replies");
    expect(screen.getByLabelText("Candidate reply")).toHaveValue("");
    expect(screen.getByLabelText("Text for rule 1")).toHaveValue("OK");
  });

  it("hides an obsolete response, displays a validation error and allows correction", async () => {
    const stale = deferred<ResponseReport>();
    vi.mocked(optimizeApi.evaluate).mockReturnValueOnce(stale.promise);
    render(<ResponseChecks active />);
    edit("Candidate reply", "{}");
    click("Check responses");
    const before = vi.mocked(optimizeApi.evaluate).mock.calls[0][0];
    edit("Rule 1", "contains");
    click("Check responses");
    expect(await screen.findByRole("alert")).toHaveTextContent("Rule 1");
    await act(async () => stale.resolve(previewReport(before)));
    expect(screen.queryByText("Check results")).toBeNull();
    edit("Text for rule 1", "ok");
    click("Check responses");
    await checked();
    expect(cases().getByText(/Required text missing/)).toBeInTheDocument();
  });
});
it("rejects invalid UTF-8 rather than replacing literal characters during import", async () => {
  render(<ResponseChecks active />);
  click("Import cases");
  const file = { size: 2, arrayBuffer: async () => new Uint8Array([0xff, 0xff]).buffer };
  fireEvent.change(screen.getByLabelText("Choose a local file"), { target: { files: [file] } });
  expect(await screen.findByRole("alert")).toHaveTextContent("UTF-8");
  expect(screen.getByRole("button", { name: "Validate import" })).toBeDisabled();
});
