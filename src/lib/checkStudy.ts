import type { Validity } from "./api";

/** Canonical task identifiers, status codes and counts from anvil_core::bench::study.
 * Saved prompts, answers, tool arguments, edits, paths and raw errors stay out. */
export type Outcome = "passed" | "wrong" | "empty" | "failed" | "ungraded" | "missing";
export type Counts = Record<Outcome, number>;
export type Pattern = "passes" | "misses" | "changes" | "split" | "insufficient";
export type Exclusion = "duplicate" | "target" | "version" | "settings" | "passes" | "thinking" | "items" | "diagnostic" | "older";
export type Flag = "capped" | "text_call" | "invalid_call" | "repeated_call" | "no_edits" | "no_tests" | "failed_call";

export interface CheckRow {
  task: string;
  group: string;
  flags: Record<Flag,number>;
  graded: number;
  missed: number;
  split: number;
  pattern: Pattern;
  /** Trial first, then pass number within a trial. */
  outcomes: Outcome[][];
}

export interface CheckStudyReport {
  kind: "quality" | "tool" | "code";
  requested: string;
  observed: string;
  slots: number | null;
  reported_slots: boolean;
  build_known: boolean;
  passes: number;
  trials: { time: string; validity: Validity; clean: boolean; anchor: boolean; counts: Counts }[];
  skipped: Partial<Record<Exclusion,number>>;
  rows: CheckRow[];
  groups: { group: string; tasks: number; recurring: number; unstable: number; counts: Counts }[];
  counts: Counts;
  tool_pairs: { both: number; neither: number; loadout_only: number; all_only: number; excluded: number } | null;
  by_pass: Counts[];
  markdown: string;
  preview?: boolean;
}
