// Development browser and component tests only. The app evaluates in anvil-core.
// Golden fixtures exercise the same checks, counts and user-safe report in both.
import type { ResponseCase, ResponseCounts, ResponseRecipe, ResponseReport, ResponseRequest, ResponseRule, ResponseRuleKind, ResponseStatus } from "./api";

const labels: Record<ResponseRuleKind, string> = {
  object: "JSON object", field: "JSON field", string_at: "JSON string value", max_chars: "Character limit",
  contains: "Required text", excludes: "Forbidden text", expected: "Exact answer", starts_with: "Prefix",
};

function parse(text: string, message: string): unknown {
  try {
    const value = JSON.parse(text, (key, item: unknown) => {
      if ((typeof item === "number" && !Number.isFinite(item)) || /[\uD800-\uDFFF]/u.test(key) ||
        (typeof item === "string" && /[\uD800-\uDFFF]/u.test(item))) throw new Error();
      return item;
    }) as unknown;
    // JSON.parse keeps the last duplicate. Scan the already validated syntax
    // again to reject repeated keys, including equivalent escaped spellings.
    const levels: Set<string>[] = [];
    for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
      const word = token[0];
      if (word === "{") levels.push(new Set());
      if (word === "}") levels.pop();
      if (word.endsWith(":")) {
        const key = JSON.parse(word.slice(0, -1)) as string;
        const keys = levels[levels.length - 1];
        if (keys.has(key)) throw new Error();
        keys.add(key);
      }
    }
    return value;
  } catch { throw new Error(message); }
}

function only(v: unknown, keys: string[]) {
  return !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).every(k => keys.includes(k));
}

function validate(recipe: ResponseRecipe) {
  if (!only(recipe, ["version", "rules"]) || recipe?.version !== 1 || !Array.isArray(recipe.rules) || !recipe.rules.length || recipe.rules.length > 12) {
    throw new Error("Use version 1 and between 1 and 12 rules.");
  }
  const seen = new Set<string>();
  recipe.rules.forEach((r, i) => {
    const fail = (message: string) => { throw new Error(`Rule ${i + 1}. ${message}`); };
    if (!only(r, ["kind", "pointer", "value"]) || typeof r.kind !== "string" || !Object.prototype.hasOwnProperty.call(labels, r.kind)) fail("Use a supported check.");
    const { kind, pointer = "", value = "" } = r;
    if (typeof pointer !== "string" || typeof value !== "string" || [...value].length > 1024) fail("Check the rule text.");
    if (kind === "field" || kind === "string_at") {
      if (!pointer.startsWith("/") || /~(?![01])/.test(pointer) || new TextEncoder().encode(pointer).length > 256) fail("Use a JSON Pointer starting with / and up to 256 bytes.");
    } else if (pointer) fail("This rule does not accept a JSON Pointer.");
    if (["starts_with", "contains", "excludes"].includes(kind) && !value) fail("Enter the text to check.");
    if (["object", "field", "expected"].includes(kind) && value) fail("This rule takes no text.");
    if (kind === "max_chars" && (!/^\d+$/.test(value) || +value < 1 || +value > 32768)) fail("Use a character limit from 1 to 32,768.");
    const key = JSON.stringify([kind, pointer, value]);
    if (seen.has(key)) fail("Remove the duplicate rule.");
    seen.add(key);
  });
}

export function previewRecipe(text: string): ResponseRecipe {
  if (new TextEncoder().encode(text).length > 131072) throw new Error("Use a recipe up to 128 KiB.");
  const recipe = parse(text, "Check the recipe JSON.") as ResponseRecipe;
  validate(recipe);
  return recipe;
}

function validateCase(c: ResponseCase, n: number) {
  if (!only(c, ["baseline", "candidate", "expected"]) || Object.values(c).some(v => v != null && (typeof v !== "string" || [...v].length > 32768))) {
    throw new Error(`Case ${n} needs only baseline, candidate and expected strings of up to 32,768 characters or null.`);
  }
  if (c.baseline == null && c.candidate == null) throw new Error(`Case ${n} needs at least one reply.`);
}

export function previewCases(text: string): ResponseCase[] {
  if (new TextEncoder().encode(text).length > 4194304) throw new Error("Keep the case list under 4 MiB.");
  const rows = text.split("\n").flatMap((line, i) => {
    if (!line.trim()) return [];
    const c = parse(line, `Check line ${i + 1}.`) as ResponseCase;
    validateCase(c, i + 1);
    return [{ baseline: c.baseline ?? null, candidate: c.candidate ?? null, expected: c.expected ?? null }];
  });
  if (!rows.length || rows.length > 40) throw new Error("Use 1 to 40 cases.");
  return rows;
}

function assess(text: string | null, rules: ResponseRule[], expected: string | null): ResponseStatus[] | null {
  if (text == null) return null;
  if (!text.trim()) return rules.map(() => "empty");
  let root: unknown;
  if (rules.some(r => ["field", "string_at", "object"].includes(r.kind))) {
    try { root = parse(text, "Invalid JSON"); } catch { root = undefined; }
  }
  return rules.map(({ kind, value = "", pointer = "" }): ResponseStatus => {
    switch (kind) {
      case "contains": return text.includes(value) ? "passed" : "missing_text";
      case "starts_with": return text.startsWith(value) ? "passed" : "prefix";
      case "excludes": return text.includes(value) ? "forbidden" : "passed";
      case "expected": return text === expected ? "passed" : "different";
      case "max_chars": return [...text].length > +value ? "too_long" : "passed";
      default: {
        if (root === undefined) return "invalid_json";
        if (!root || typeof root !== "object" || Array.isArray(root)) return "wrong_type";
        if (kind === "object") return "passed";
        let v: unknown = root;
        for (const part of pointer.slice(1).split("/")) {
          const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
          if (Array.isArray(v) && !/^(0|[1-9]\d*)$/.test(key)) return "missing_field";
          if (!v || typeof v !== "object" || !Object.prototype.hasOwnProperty.call(v, key)) return "missing_field";
          v = (v as Record<string, unknown>)[key];
        }
        if (kind === "field") return "passed";
        return typeof v !== "string" ? "wrong_type" : v === value ? "passed" : "different";
      }
    }
  });
}

export function previewReport(req: ResponseRequest): ResponseReport {
  validate(req?.recipe);
  const rules = req.recipe.rules;
  if (!req.cases.length || req.cases.length > 40) throw new Error("Use 1 to 40 cases.");
  const rows = req.cases.map((c, i) => {
    validateCase(c, i + 1);
    if (rules.some(r => r.kind === "expected") && !c.expected?.trim()) throw new Error(`Case ${i + 1} needs an expected answer for exact matching.`);
    return { baseline: assess(c.baseline, rules, c.expected), candidate: assess(c.candidate, rules, c.expected) };
  });
  const count = (i?: number): ResponseCounts => {
    const c = { baseline_n: 0, candidate_n: 0, baseline_pass: 0, candidate_pass: 0, both_pass: 0, both_fail: 0, gained: 0, lost: 0 };
    const ok = (v: ResponseStatus[] | null) => v && (i == null ? v.every(s => s === "passed") : v[i] === "passed");
    for (const row of rows) {
      const a = ok(row.baseline), b = ok(row.candidate);
      if (a != null) c.baseline_n++;
      if (b != null) c.candidate_n++;
      if (a) c.baseline_pass++;
      if (b) c.candidate_pass++;
      if (a != null && b != null) c[a ? (b ? "both_pass" : "lost") : (b ? "gained" : "both_fail")]++;
    }
    return c;
  };
  const overall = count();
  const per_rule = rules.map((_, i) => count(i));
  const line = (label: string, c: ResponseCounts) =>
    `| ${label} | ${c.baseline_pass} / ${c.baseline_n} | ${c.candidate_pass} / ${c.candidate_n} | ${c.both_pass} | ${c.gained} | ${c.lost} | ${c.both_fail} |`;
  const markdown = [
    "# Response checks v1", "", `${rows.length} cases. Counts use supplied replies only. Missing replies are excluded. Blank replies fail.`, "",
    "| Check | Baseline passed / supplied | Candidate passed / supplied | Both pass | Gained | Lost | Both fail |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |", line("All checks", overall),
    ...per_rule.map((c, i) => line(`${i + 1}. ${labels[rules[i].kind]}`, c)), "",
    "Changes count only cases with both replies. These checks describe supplied outputs. They cannot establish general model quality or verify generation settings.", "",
  ].join("\n");
  return { overall, per_rule, rows, markdown };
}
