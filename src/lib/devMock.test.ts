// Every command the UI invokes must have an answer in the browser preview (src/lib/devMock.ts),
// so a new command cannot ship that leaves a blank or broken page in the preview and screenshots.
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Simulated jobs emit events; there is no event bridge in this test.
vi.mock("@tauri-apps/api/event", async (orig) => ({ ...(await orig<typeof import("@tauri-apps/api/event")>()), emit: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/mocks", () => ({ mockIPC: vi.fn() }));

import { previewAnswer, previewFit } from "./devMock";
import responses from "../test/prompt-eval-fixture.json";
import workloads from "../test/workload-fixture.json";
import { hardwareMac, library, results, qualityResult, toolCheckResult, codeCheckResult } from "../test/fixtures";

/** Command names invoked from api.ts (`invoke<...>("name"` and `invoke("name"`). */
function invokedCommands(): string[] {
  const src = readFileSync(join(__dirname, "api.ts"), "utf8");
  const names = new Set<string>();
  for (const m of src.matchAll(/\binvoke(?:<[^(]*?>)?\(\s*"([a-z0-9_]+)"/g)) names.add(m[1]);
  return [...names].sort();
}

describe("browser preview", () => {
  it("uses the simulated Mac memory share in library and profile estimates", () => {
    const gib = 1024 ** 3;
    const mac = { ...hardwareMac, ram_total_bytes: 24 * gib, gpus: [{ ...hardwareMac.gpus[0], vram_total_mb: 18 * 1024 }] };
    const file = library[0];
    expect(previewFit(file.path, 0, mac)).toMatchObject({ vram_bytes: 18 * gib, verdict: "partial_offload" });
    expect(previewFit(file.file_name, 3 * gib, mac).verdict).toBe("does_not_fit");
    expect(previewFit(file.path, 0, hardwareMac).verdict).toBe("fits_vram");
  });

  it("keeps the selected pair in preview comparisons and refuses incompatible runs", () => {
    const a = results[0].id;
    const b = "20261129-180000-qwen3.6-35b-a3b";
    expect(previewAnswer("result_compare", { a, b })).toMatchObject({ a, b, comparable: true });
    expect(previewAnswer("result_compare", { a: b, b: results[1].id })).toMatchObject({ a: b, b: results[1].id, comparable: false });
  });

  it("matches native checks, recipe parsing and cases in the browser preview", () => {
    for (const { req, report } of responses) {
      expect(previewAnswer("prompt_evaluate", { req })).toEqual(report);
      expect(previewAnswer("prompt_recipe_parse", { text: JSON.stringify(req.recipe) })).toEqual(req.recipe);
      expect(previewAnswer("prompt_cases_parse", { text: req.cases.map((c) => JSON.stringify(c)).join("\n") })).toEqual(req.cases);
    }
  });

  it("labels synthetic studies and limits them to supported saved checks", () => {
    for (const r of [qualityResult, toolCheckResult, codeCheckResult]) {
      expect(previewAnswer("check_study", { id: r.id })).toMatchObject({ preview: true, kind: r.run_type?.replace("-check", "") });
    }
    expect(() => previewAnswer("check_study", { id: results[0].id })).toThrow();
  });

  it("matches the native workload fixtures in the browser preview", () => {
    for (const { req, plan } of workloads) expect(previewAnswer("workload_plan", { req })).toEqual(plan);
  });

  it("answers every command api.ts invokes", () => {
    vi.useFakeTimers();
    const cmds = invokedCommands();
    expect(cmds.length).toBeGreaterThan(150);
    const missing: string[] = [];
    for (const cmd of cmds) {
      try {
        previewAnswer(cmd, {});
      } catch (e) {
        if (/not available in the browser preview/.test(String(e instanceof Error ? e.message : e))) missing.push(cmd);
      }
    }
    vi.useRealTimers();
    expect(missing).toEqual([]);
  });

  it("models the router: load and unload change it", () => {
    previewAnswer("router_load", { id: "gemma-fast" });
    const st = previewAnswer("router_status", undefined) as { models: { id: string; state: string }[] };
    expect(st.models.find((m) => m.id === "gemma-fast")?.state).toBe("loaded");
    previewAnswer("router_unload", { id: "gemma-fast" });
    const after = previewAnswer("router_status", undefined) as { models: { id: string; state: string }[] };
    expect(after.models.find((m) => m.id === "gemma-fast")?.state).toBe("unloaded");
  });

  it("does not transfer a Dashboard confirmation to a restarted preview server", () => {
    const fake = { profile: { name: "fixture-launch", engine: "llamacpp" } };
    const launch = () => previewAnswer("engine_start", fake) as { launch_id: string };
    const stop = (launchId: string) => previewAnswer("engine_stop_confirmed", { profile: fake.profile.name, launchId });
    const first = launch();
    expect(stop(first.launch_id)).toMatchObject({ stopped: true });
    const next = launch();
    expect(stop(first.launch_id)).toMatchObject({ stopped: false });
    expect(stop(next.launch_id)).toMatchObject({ stopped: true });
  });

  it("reports a run for every start, so a preview start is ready on the next poll", () => {
    const s = previewAnswer("engine_launch", { req: { engine: "llamacpp", port: 9931, model: "gemma" } }) as { profile: string };
    const runs = previewAnswer("engine_runs", undefined) as { key: string; state: string }[];
    expect(runs.find((r) => r.key === s.profile)?.state).toBe("running");
  });
});
it("rejects positional rule definitions, invalid numbers and malformed Unicode in reply checks", () => {
  expect(() => previewAnswer("prompt_recipe_parse", { text: '{"version":1,"rules":[["object","",""]]}' })).toThrow();
  for (const candidate of ['{"x":1e999}', '{"x":"\\ud800"}']) {
    const req = { recipe: { version: 1, rules: [{ kind: "object" }] }, cases: [{ candidate }] };
    expect(previewAnswer("prompt_evaluate", { req })).toMatchObject({ rows: [{ candidate: ["invalid_json"] }] });
  }
});
