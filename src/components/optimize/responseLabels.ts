import type { ResponseRuleKind, ResponseStatus } from "../../lib/api";

export const checkLabels: Record<ResponseRuleKind, string> = {
  object: "Valid JSON object",
  field: "JSON field exists",
  string_at: "JSON string equals",
  expected: "Exact expected answer",
  contains: "Contains text",
  excludes: "Excludes text",
  starts_with: "Starts with",
  max_chars: "Character limit",
};

export const outcomes: Record<ResponseStatus, string> = {
  passed: "Pass", empty: "Blank reply", different: "Different text", missing_text: "Required text missing",
  forbidden: "Contains forbidden text", prefix: "Wrong prefix", too_long: "Over character limit",
  invalid_json: "Invalid JSON or duplicate key", wrong_type: "Wrong JSON type", missing_field: "Missing field",
};
