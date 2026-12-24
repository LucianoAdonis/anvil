import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { sweepResult } from "../../test/fixtures";
import GpuTimeline from "./GpuTimeline";

const gpu = sweepResult.gpu!;

it("distinguishes sampled draw, peak, energy and coverage", () => {
  render(<GpuTimeline gpu={{ ...gpu, power_max_w: 285, power: { ...gpu.power!, partial: true } }} />);
  expect(screen.getByText("250 W")).toBeInTheDocument();
  expect(screen.getByText("285 W")).toBeInTheDocument();
  expect(screen.getByText("0.208 Wh")).toBeInTheDocument();
  expect(screen.getByText(/Gaps in sampling are excluded/)).toBeInTheDocument();
});

it("keeps a lone reading as a peak and never invents missing energy", () => {
  const peak = { ...gpu, power: undefined, samples: gpu.samples.slice(0, 1) };
  const { rerender } = render(<GpuTimeline gpu={peak} />);
  expect(screen.getByText("250 W")).toBeInTheDocument();
  expect(screen.queryByText("Estimated energy")).not.toBeInTheDocument();
  rerender(<GpuTimeline gpu={{ ...peak, power_max_w: null }} />);
  expect(screen.getByText(/GPU power was unavailable/)).toBeInTheDocument();
  expect(screen.queryByText(/ W$/)).not.toBeInTheDocument();
});
