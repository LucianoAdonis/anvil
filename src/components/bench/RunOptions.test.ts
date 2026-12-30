import { expect, it } from "vitest";
import { hostedAddressProblem, DEFAULT_RUN_OPTIONS, hostedSpend, hostedTarget, paidRunQuestion } from "./RunOptions";

const v = { ...DEFAULT_RUN_OPTIONS, runType: "code-check" as const, hostedUrl: "https://api.example.com/v1/", hostedModel: "frontier-1" };

it("sends prices with the limit, and no limit without prices", () => {
  expect(hostedTarget(v)).toEqual({ base_url: "https://api.example.com", model: "frontier-1" });
  expect(hostedTarget({ ...v, runType: "tool-check" })).toBeNull();
  expect(hostedSpend(v)).toEqual({ spend: { price: null, limit_usd: null }, problem: null });
  expect(hostedSpend({ ...v, priceIn: "5", priceCached: "0,5", priceOut: "25" })).toEqual({ spend: { price: { input_per_m: 5, cached_per_m: 0.5, output_per_m: 25 }, limit_usd: 2 }, problem: null });
  expect(hostedSpend({ ...v, priceIn: "5", priceOut: "25", limitUsd: "" }).spend.limit_usd).toBeNull();
});

it("says what is wrong instead of dropping it", () => {
  for (const bad of [{ priceIn: "5" }, { priceIn: "five", priceOut: "1" }, { priceCached: "1" }, { priceIn: "-1", priceOut: "2" }, { limitUsd: "0" }]) {
    expect(hostedSpend({ ...v, ...bad }).problem, JSON.stringify(bad)).not.toBeNull();
  }
});

it("asks with the provider, the charge and the limit", () => {
  const { spend } = hostedSpend({ ...v, priceIn: "5", priceOut: "25", limitUsd: "1.5" });
  expect(paidRunQuestion("https://api.example.com", "frontier-1", 3, spend)).toMatch(/frontier-1 at api\.example\.com\?.*3 times each.*charges your account.*\$1\.50/);
  expect(paidRunQuestion("https://api.example.com", "frontier-1", 1, { price: null, limit_usd: null })).toContain("There is no spending limit");
});

it("refuses the addresses a code check refuses", () => {
  for (const ok of ["https://api.example.com", "http://localhost:8000", "http://192.168.1.20:8080", "http://box.local"]) expect(hostedAddressProblem(ok)).toBeNull();
  expect(hostedAddressProblem("http://api.example.com:443")).toMatch(/https/);
  expect(hostedAddressProblem("api.example.com")).toMatch(/whole address/);
});
