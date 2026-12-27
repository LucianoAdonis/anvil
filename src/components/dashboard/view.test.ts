import { describe, expect, it } from "vitest";
import { engines, engineRuns, results, profiles, library } from "../../test/fixtures";
import type { EngineStatus, StartedEngine } from "../../lib/api";
import { activeRun, cleanServer, currentTarget, fileLinks, latestLocal, profileSummary, resultSummary, sameLocal } from "./view";

const server = engines[1];
const launch: StartedEngine = { profile: "local", base_url: server.base_url, engine: server.kind, pid: 123, command: [] };
const running = { ...engineRuns[0], key: "local", pid: 123, base_url: server.base_url };

describe("Dashboard live server context", () => {
  it("recognises local server aliases, hides embedded credentials, paths and parameters", () => {
    expect(sameLocal("http://localhost:8080/v1/", server.base_url)).toBe(true);
    expect(cleanServer("https://a:key@sample.invalid:1234/private?q=secret")).toBe("https://sample.invalid:1234");
    expect(cleanServer("invalid")).toBe("Address unavailable");
    for (const url of ["http://localhost:8090", "https://localhost:8080", "http://0.0.0.0:8080",
      "http://localhost.example:8080", "http://user:secret@localhost:8080", "http://localhost:8080/?api_key=secret",
      "http://localhost:8080/team", "http://[::1]:8080", "http://10.0.0.1:8080"]) {
      expect(sameLocal(url, server.base_url)).toBe(false);
    }
  });

  it("requires one current managed run with the same port, key, engine and process", () => {
    const other = { ...launch, profile: "other", base_url: "http://localhost:8081" };
    expect(activeRun(server, [launch, other], [running])).toEqual(launch);
    expect(activeRun(server, [launch, { ...other, base_url: launch.base_url }], [running])).toBeNull();
    expect(activeRun(server, [launch, { ...other, profile: "local" }], [running])).toBeNull();
    expect(activeRun(server, [launch], null)).toBeNull();
    expect(activeRun(server, [{ ...launch, reused: true }], [running])).toBeNull();
    for (const run of [{ ...running, pid: 999 }, { ...running, key: "stale" }, { ...running, state: "external" as const },
      { ...running, engine: "ollama" as const }, { ...running, base_url: other.base_url }]) {
      expect(activeRun(server, [launch], [run])).toBeNull();
    }
  });

  it("requires a corroborated live local model and excludes remote, duplicate and stale targets", () => {
    const target = (s: EngineStatus[]) => currentTarget(server.kind, server.base_url, "local-coder", s);
    expect(target([server])).toEqual(server);
    for (const change of [{ remote: true }, { loaded: false }, { embedding: true }, { id: "local-coder-cloud" }]) {
      expect(target([{ ...server, models: [{ ...server.models[0], ...change }] }])).toBeNull();
    }
    expect(target([server, server])).toBeNull();
    expect(target([{ ...server, running: false }])).toBeNull();
    expect(target([{ ...server, models: [...server.models, ...server.models] }])).toBeNull();
    expect(currentTarget(server.kind, "https://remote.invalid", "local-coder", [{ ...server, base_url: "https://remote.invalid" }])).toBeNull();
  });
});

describe("Dashboard reading summaries", () => {
  it("links only the same engine, public ID and local port, ignoring imported and undated rows", () => {
    const history = [
      { ...results[1], id: "off-port", endpoint: "loopback:9999" },
      { ...results[1], id: "wrong-kind", engine: "ollama" as const },
      { ...results[1], id: "imported", source: "llmbench" },
      { ...results[1], id: "external", endpoint: "remote:8080" },
      { ...results[1], id: "undated", created_at: "unknown" },
      { ...results[1], id: "similar", model: "local-coder:2" },
    ].map(resultSummary);
    expect(latestLocal(server, server.models[0].id, history)).toBeUndefined();
    const saved = resultSummary({ ...results[1], model: "local.gguf" });
    const newer = { ...saved, id: "newest", time: saved.time + 100 };
    expect(latestLocal(server, "C:/private/local-00001-of-00002.gguf", [saved, newer])?.id).toBe("newest");
    expect(latestLocal(server, "lmstudio-quick", [{ ...saved, model: "lmstudio-quick" }])).toBeUndefined();
    const collision = { ...server, models: ["A", "B"].map((d) => ({ ...server.models[0], id: "/" + d + "/local.gguf" })) };
    expect(latestLocal(collision, "/A/local.gguf", [saved])).toBeUndefined();
    expect(latestLocal(server, "team/local-coder", [resultSummary(results[1])])).toBeUndefined();
  });

  it("keeps only useful context and distinguishes configured slots from observed slots", () => {
    const profile = { ...profiles[0], extra: { key: "sensitive" } };
    const run = resultSummary({ ...results[0], profile, validity_notes: ["sensitive"], thinking_requested: "off",
      thinking_observed: { state: "on", requests: 1, thinking_requests: 1, reasoning_chars: 3, reasoning_tokens: 1, signals: {} } });
    expect(run.thinkingIssue).toBe(true);
    expect(run.slots).toBe("4 configured");
    expect(JSON.stringify([run, profileSummary(profile)])).not.toContain("sensitive");
    expect(resultSummary(results[0]).slots).toBe("unknown");
    expect(resultSummary({ ...results[0], thinking: "default", thinking_observed: {
      state: "off", requests: 1, thinking_requests: 0, reasoning_tokens: 0, reasoning_chars: 0, signals: {},
    } }).thinkingIssue).toBe(false);
  });

  it("matches explicit paths and hard links without guessing a folder or engine-owned ID", () => {
    const file = { ...library[0], also_at: ["D:/folder/A.gguf"] };
    const profile = { ...profiles[0], engine: "llamacpp" as const, model: "D:\\folder\\A.gguf" };
    const p = [profile, { ...profile, model: "E:/folder/A.gguf" }, { ...profile, model: library[2].path },
      { ...profile, model: "A.gguf" }, { ...profile, engine: "lmstudio" as const, model: file.path }].map(profileSummary);
    const linked = fileLinks([file, library[2]], p);
    expect(linked.map((l) => l.status)).toEqual(["Found", "Outside scan", "Extra part"]);
    expect(linked[0].file).toEqual(file);
    expect(fileLinks([{ ...file, shards: 1, shards_expected: 2 }], p)[0].status).toBe("Incomplete");
    expect(fileLinks([{ ...file, mmproj: true }], p)[0].status).toBe("Projector");
  });
});
