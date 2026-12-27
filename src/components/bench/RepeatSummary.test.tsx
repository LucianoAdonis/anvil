import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { repeatReview } from "../../test/fixtures";
import { RepeatSummary } from "./RepeatTest";

it("isolates regressions and review reasons without suppressing run warnings or recalculating trends", async () => {
  const user = userEvent.setup();
  render(<RepeatSummary review={{
    notes: ["Verify slots before drawing conclusions."],
    measures: [...repeatReview.measures, {
      metric: "4K prompt · writing", before: "90 tok/s", after: "125 tok/s",
      delta: "", trend: "review", detail: "Only two samples."
    }]
  }} />);
  const rows = within(screen.getByRole("table", { name: "Changes since baseline" }));
  const select = screen.getByRole("combobox", { name: "Show measures" });
  await user.selectOptions(select, "regressed");
  expect(rows.getByText("+50.0%")).toBeVisible();
  expect(rows.queryByText("+12.1%")).toBeNull();
  expect(screen.getByText(/1 improved · 1 regressed/)).toBeVisible();
  expect(screen.getByText(/Verify slots/)).toBeVisible();
  await user.selectOptions(select, "review");
  expect(rows.getByText("Only two samples.")).toBeVisible();
  expect(rows.queryByText(/%/)).toBeNull();
  await user.selectOptions(select, "all");
  expect(rows.getAllByRole("row")).toHaveLength(5);
});

it("exposes the recorded sample counts and noise rule on demand", async () => {
  render(<RepeatSummary review={{ notes: [], measures: [{
    ...repeatReview.measures[2], detail: "5 and 3 samples. Noise threshold 2.4%."
  }] }} />);
  expect(screen.queryByRole("combobox")).toBeNull();
  await userEvent.click(screen.getByText("How this was judged"));
  expect(screen.getByText(/Noise threshold 2.4%/)).toBeVisible();
});
