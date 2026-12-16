import { describe, expect, it } from "vitest";
import { loaderEnvVar, shellLine } from "./AdvancedEditor";

describe("shellLine", () => {
  it("puts the environment in front of the copied command", () => {
    expect(shellLine([], "llama-server -m a.gguf", "posix")).toBe("llama-server -m a.gguf");
    expect(shellLine([["CUDA_VISIBLE_DEVICES", "1"]], "llama-server -m a.gguf", "posix")).toBe("CUDA_VISIBLE_DEVICES=1 llama-server -m a.gguf");
    expect(shellLine([["A", "two words"], ["B", "it's"]], "x", "posix")).toBe(`A='two words' B='it'\\''s' x`);
  });

  it("writes PowerShell's $env: form", () => {
    expect(shellLine([["CUDA_VISIBLE_DEVICES", "1"], ["X", 'a"$b']], "llama-server.exe", "powershell")).toBe('$env:CUDA_VISIBLE_DEVICES="1"; $env:X="a`"`$b"; llama-server.exe');
  });
});

describe("loaderEnvVar", () => {
  it("matches the variables anvil-core refuses without the opt-in", () => {
    for (const k of ["PATH", "Path", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES", "PYTHONPATH", "NODE_OPTIONS", "MY_PRELOAD", "BASH_ENV"]) expect(loaderEnvVar(k)).toBe(true);
    for (const k of ["CUDA_VISIBLE_DEVICES", "OLLAMA_NUM_PARALLEL", "HIP_VISIBLE_DEVICES", ""]) expect(loaderEnvVar(k)).toBe(false);
  });
});
