import type { ResponseRuleKind, ResponseStatus } from "../../lib/api";
import { msg } from "../../lib/i18n";

export const checkLabels: Record<ResponseRuleKind, string> = {
  object: msg("Valid JSON object"),
  field: msg("JSON field exists"),
  string_at: msg("JSON string equals"),
  expected: msg("Exact expected answer"),
  contains: msg("Contains text"),
  excludes: msg("Excludes text"),
  starts_with: msg("Starts with"),
  max_chars: msg("Character limit"),
};

export const outcomes: Record<ResponseStatus, string> = {
  passed: msg("Pass##outcome"), empty: msg("Blank reply"), different: msg("Different text"), missing_text: msg("Required text missing"),
  forbidden: msg("Contains forbidden text"), prefix: msg("Wrong prefix"), too_long: msg("Over character limit"),
  invalid_json: msg("Invalid JSON or duplicate key"), wrong_type: msg("Wrong JSON type"), missing_field: msg("Missing field"),
};
