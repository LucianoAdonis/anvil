import { describe, expect, it, vi, beforeEach } from "vitest";
import { api } from "./api";
import * as f from "../test/fixtures";
import { consumeProfileStart, paletteModel, profileStartIntent, routerAction, sameProfile } from "./paletteActions";

vi.mock("./api", async orig => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("./api")>()), api: mockApi() };
});

const model = { ...f.routerStatus.models[0], profile: f.profiles[0].name };
const router = { ...f.routerStatus, models: [model] };
const owner = { ...f.engineRuns[0], base_url: router.base_url!, key: router.key };
beforeEach(() => vi.clearAllMocks());

describe("palette action identity", () => {
  it("does not dispatch private profile values and cannot reuse a confirmation", () => {
    const p = { ...f.profiles[0], model: "private" };
    const id = profileStartIntent(p);
    expect(id).not.toContain("private");
    expect(consumeProfileStart(id)).toEqual(p);
    expect(consumeProfileStart(id)).toBeNull();
    expect(sameProfile(p, [p, p])).toBe(false);
    expect(sameProfile(p, [{ ...p, parallel: 3 }])).toBe(false);
  });

  it("rejects ad hoc address-like identifiers and removes folder names", () => {
    for (const id of ["host.local:8080", "[::1]:1234", "host/user:pass@site", "//host/weights", "abc?key=1"]) {
      expect(paletteModel(id)).toBe("Model");
    }
    expect(paletteModel("C:\\private\\model.gguf")).toBe("model");
    expect(paletteModel("/private/llama.gguf")).toBe("llama");
  });

  it.each(["pid", "started", "state", "profile", "duplicate"])("rejects changed router %s", async field => {
    const act = routerAction(router, model, [owner], f.profiles)!;
    vi.mocked(api.routerStatus).mockResolvedValueOnce({ ...router, models: field === "state" ? [{ ...model, state: "sleeping" }] : field === "duplicate" ? [model, model] : [model] });
    vi.mocked(api.engineRuns).mockResolvedValueOnce([{ ...owner, pid: field === "pid" ? 4567 : owner.pid, started_at: field === "started" ? "new" : owner.started_at }]);
    vi.mocked(api.profilesList).mockResolvedValueOnce(field === "profile" ? [] : f.profiles);
    await expect(act()).rejects.toThrow(/changed/);
    expect(api.routerUnload).not.toHaveBeenCalled();
    expect(api.routerLoad).not.toHaveBeenCalled();
  });

  it("offers direct action only on a uniquely identified process and mapped profile", async () => {
    expect(routerAction(router, model, [], f.profiles)).toBeNull();
    expect(routerAction(router, model, [owner, owner], f.profiles)).toBeNull();
    expect(routerAction(router, model, [owner], [])).toBeNull();
    const act = routerAction(router, model, [owner], f.profiles)!;
    vi.mocked(api.routerStatus).mockResolvedValueOnce(router);
    vi.mocked(api.engineRuns).mockResolvedValueOnce([owner]);
    vi.mocked(api.profilesList).mockResolvedValueOnce(f.profiles);
    await act();
    expect(api.routerUnload).toHaveBeenCalledWith(model.id);
  });
});
