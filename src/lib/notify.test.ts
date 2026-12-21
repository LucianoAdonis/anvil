import { describe, it, expect } from "vitest";
import type { DownloadItem, JobDoneEvent } from "./api";
import { downloadNotices, jobNotice, queueNotice } from "./notify";

const job = (over: Partial<JobDoneEvent>): JobDoneEvent => ({ job: 7, kind: "bench", ok: true, message: "done", value: null, ...over });
const dl = (id: string, state: DownloadItem["state"], error: string | null = null) => ({ id, state, error, path: `unsloth/Qwen/${id}.gguf` }) as DownloadItem;

describe("notifications", () => {
  it("speaks for long jobs and stays quiet for chat, suggestions and stopped runs", () => {
    expect(jobNotice(job({}))).toEqual({ title: "Benchmark finished", body: "Open Benchmarks to see the result." });
    expect(jobNotice(job({ ok: false, message: "the engine stopped answering (timeout)" }))?.title).toBe("Benchmark failed");
    expect(jobNotice(job({ kind: "install", ok: false, message: "checksum mismatch" }))).toEqual({ title: "Install failed", body: "checksum mismatch" });
    expect(jobNotice(job({ kind: "move" }))?.title).toBe("Move finished");
    expect(jobNotice(job({ kind: "chat" }))).toBeNull();
    expect(jobNotice(job({ kind: "suggest" }))).toBeNull();
    expect(jobNotice(job({ ok: false, message: "cancelled" }))).toBeNull();
    expect(jobNotice(job({ kind: "move", ok: false, message: "invalid input: cancelled" }))).toBeNull();
  });

  it("leaves runs of the benchmark queue to the queue's own notice", () => {
    expect(jobNotice(job({ job: 7 }), [3, 7])).toBeNull();
    expect(jobNotice(job({ job: 8 }), [3, 7])).not.toBeNull();
  });

  it("tells about downloads that finished or failed since the last look, once", () => {
    const prev = new Map([["a", "running"], ["b", "running"], ["c", "queued"], ["d", "done"]]);
    const next = [dl("a", "done"), dl("b", "failed", "disk full"), dl("c", "running"), dl("d", "done"), dl("e", "done")];
    expect(downloadNotices(prev, next)).toEqual([
      { title: "Download finished", body: "a.gguf is in your library." },
      { title: "Download failed", body: "b.gguf: disk full" },
    ]);
  });

  it("sums up the benchmark queue when it ends", () => {
    expect(queueNotice([{ state: "done" }, { state: "done" }, { state: "skipped" }])).toEqual({
      title: "Benchmark queue finished",
      body: "2 runs done. Open Benchmarks to see the results.",
    });
    expect(queueNotice([{ state: "done" }, { state: "failed" }])?.title).toBe("Benchmark queue finished with errors");
    expect(queueNotice([{ state: "cancelled" }])).toBeNull();
  });
});
