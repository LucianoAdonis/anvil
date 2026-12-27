import type { WorkloadBand, WorkloadProjection } from "../../lib/api";

export const deadlines: Record<WorkloadProjection["deadline"], string> = {
  within: "Within target",
  uncertain: "Depends on speed",
  over: "Over target",
};

function seconds(n: number) {
  if (n === 0) return "0 s";
  if (n < 0.001) return "<1 ms";
  if (n < 1) return `${Math.round(n * 1000)} ms`;
  if (n < 120) return `${Number(n.toFixed(2))} s`;
  if (n < 3600) return `${Number((n / 60).toFixed(2))} min`;
  return `${Number((n / 3600).toFixed(2))} h`;
}

export function duration([low, high]: WorkloadBand) {
  const a = seconds(low);
  const b = seconds(high);
  return a === b ? a : `${a} to ${b}`;
}
