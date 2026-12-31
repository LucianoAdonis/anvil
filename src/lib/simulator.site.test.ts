// @vitest-environment node
// The landing page's speed simulator (site/simulator/) runs the app's own estimator, built by
// vite.site.config.ts into site/simulator/sim.js. This test builds that bundle fresh and checks it
// gives the app's numbers for every machine, model and engine, so the website cannot drift from
// the app silently. It also checks that the site's scripts only import what the bundle exports.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "vite";
import * as app from "./simulator";
import raw from "../../data/simulator.json";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
let out = "";
let code = "";
let site: typeof app;

beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), "anvil-site-sim-"));
  await build({ root, configFile: join(root, "vite.site.config.ts"), logLevel: "silent", build: { outDir: out } });
  const file = join(out, "sim.js");
  code = readFileSync(file, "utf8");
  site = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as typeof app;
}, 60_000);

afterAll(() => {
  if (out) rmSync(out, { recursive: true, force: true });
});

describe("site simulator bundle", () => {
  it("is one self-contained module with the generated banner", () => {
    expect(code.startsWith("// Generated from src/lib/simulator.ts")).toBe(true);
    expect(code).not.toMatch(/^\s*import\s/m);
    // Importing under Node would otherwise hide a crash on the landing page.
    expect(code).not.toContain("process.env");
    expect(code).not.toContain(String.fromCharCode(0x2014));
  });

  it("carries the same dataset", () => {
    expect(site.SIM).toEqual(raw);
    expect(site.SIM.updated).toBe(app.SIM.updated);
  });

  it("reproduces every app cell at every quant", () => {
    let n = 0;
    for (const m of app.SIM.machines) {
      for (const model of app.SIM.models) {
        for (const quant of model.quants) {
          expect(site.estimateDecode(m, model, quant)).toEqual(app.estimateDecode(m, model, quant));
          for (const e of app.SIM.engines) {
            expect(site.simCell(m, model, quant, e)).toEqual(app.simCell(m, model, quant, e));
            n++;
          }
        }
      }
    }
    expect(n).toBeGreaterThan(10_000);
  });

  it("matches a few published app estimates", () => {
    const m = (id: string) => site.SIM.machines.find((x) => x.id === id)!;
    const model = (id: string) => site.SIM.models.find((x) => x.id === id)!;
    expect(Math.round(site.estimateDecode(m("m4-max-40c-128gb"), model("a3b")).tps!)).toBe(69);
    expect(Math.round(site.estimateDecode(m("2x-rtx-3090"), model("70b")).tps!)).toBe(17);
    expect(site.estimateDecode(m("rtx-3060-12"), model("27b")).status).toBe("offload");
    expect(site.estimateDecode(m("m1-8c-8gb"), model("8b")).status).toBe("no_fit");
    expect(site.fmtDuration(95)).toBe(app.fmtDuration(95));
    expect(site.feelBand(25).label).toBe("Comfortable");
  });

  it("exports everything the site's scripts import", () => {
    const dir = join(root, "site", "simulator");
    const scripts = readdirSync(dir).filter((f) => f.endsWith(".js") && f !== "sim.js");
    expect(scripts.length).toBeGreaterThan(0);
    for (const f of scripts) {
      const src = readFileSync(join(dir, f), "utf8");
      for (const imp of src.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']\.\/sim\.js["']/g)) {
        for (const name of imp[1].split(",").map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean)) {
          expect(site, `${f} imports ${name}`).toHaveProperty(name);
        }
      }
    }
  });
});
