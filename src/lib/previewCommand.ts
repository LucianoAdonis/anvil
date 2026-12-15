// Browser preview only (src/lib/devMock.ts): a TypeScript copy of anvil-core's split_args,
// quote_arg and Profile::command_preview, close enough to show the editor working without Rust.
// The desktop app always asks Rust (profile_command_preview).
import { autoValue, totalContext, type ArgsPreview, type Profile } from "./api";

export function splitArgs(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inWord = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"') {
      inWord = true;
      const end = text.indexOf(c, i + 1);
      if (end < 0) throw new Error(c === "'" ? "unclosed single quote" : "unclosed double quote");
      cur += text.slice(i + 1, end).replace(c === '"' ? /\\(["\\])/g : /$^/, "$1");
      i = end;
    } else if (/\s/.test(c)) {
      if (inWord) out.push(cur);
      cur = "";
      inWord = false;
    } else {
      inWord = true;
      cur += c;
    }
  }
  if (inWord) out.push(cur);
  return out;
}

export function quoteArg(a: string): string {
  return a !== "" && /^[A-Za-z0-9\-_./:=,+@%]+$/.test(a) ? a : `"${a.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

const PROGRAM: Record<string, string> = { llamacpp: "llama-server", lmstudio: "lms", ollama: "ollama", strata: "strata" };

export function previewCommand(profile: Profile, argsText: string | null): ArgsPreview {
  let parsed = profile.args ?? [];
  let parse_error: string | null = null;
  if (argsText != null) {
    try {
      parsed = splitArgs(argsText);
    } catch (e) {
      parse_error = (e as Error).message;
      parsed = [];
    }
  }
  const total = totalContext(profile);
  let lmsRest: { args: string[]; note: string } | null = null;
  const slots = autoValue(profile.parallel);
  let args: string[];
  if (profile.engine === "llamacpp") {
    // Auto (no flag) leaves the size to llama.cpp's --fit, as anvil-core does.
    args = ["-m", profile.model];
    if (total != null) args.push("-c", String(total));
    if (slots != null) args.push("-np", String(slots));
    const gpu = profile.gpu_layers ?? "auto";
    if (gpu !== "auto") args.push("-ngl", gpu === "max" ? "all" : gpu === "off" ? "0" : String(gpu));
    args.push("--host", "127.0.0.1", "--port", String(profile.port ?? 9931));
    if (profile.flash_attention != null) args.push("-fa", profile.flash_attention ? "on" : "off");
    if (profile.kv_cache) args.push("-ctk", profile.kv_cache);
    if (profile.kv_cache_v ?? profile.kv_cache) args.push("-ctv", (profile.kv_cache_v ?? profile.kv_cache) as string);
    if (profile.cpu_moe === "all") args.push("--cpu-moe");
    else if (profile.cpu_moe != null) args.push("--n-cpu-moe", String(profile.cpu_moe));
    const numbers: [string, number | null | undefined][] = [["--batch-size", profile.batch], ["--ubatch-size", profile.ubatch], ["--threads", profile.threads], ["--threads-batch", profile.threads_batch]];
    for (const [flag, v] of numbers) if (v != null) args.push(flag, String(v));
    if (profile.mlock || profile.no_mmap) args.push("--load-mode", profile.mlock ? (profile.no_mmap ? "mlock" : "mmap+mlock") : "none");
    if (profile.fit_target != null) args.push("--fit-target", String(profile.fit_target));
    if (profile.tensor_split) args.push("--tensor-split", profile.tensor_split.trim());
    if (profile.main_gpu != null) args.push("--main-gpu", String(profile.main_gpu));
    const mmproj = profile.mmproj?.trim();
    if (mmproj && !["auto", "off", "none"].includes(mmproj.toLowerCase())) args.push("--mmproj", mmproj);
    const draft = profile.draft_model?.trim();
    if (draft) {
      args.push("--spec-draft-model", draft);
      if (profile.draft_max != null) args.push("--spec-draft-n-max", String(profile.draft_max));
      if (profile.draft_min != null) args.push("--spec-draft-n-min", String(profile.draft_min));
    }
    if (profile.spec_type?.trim()) args.push("--spec-type", profile.spec_type.trim());
    if (profile.moe_cache_mib != null) args.push("--moe-cache-mib", String(profile.moe_cache_mib));
    if (profile.cache_ram_mib != null) args.push("--cache-ram", String(profile.cache_ram_mib));
    args.push("--jinja");
    if (profile.thinking === "off") args.push("--reasoning", "off");
    if (profile.temperature != null) args.push("--temp", String(profile.temperature));
    args.push(...parsed);
  } else if (profile.engine === "lmstudio") {
    args = ["load", profile.model];
    if (total != null) args.push("--context-length", String(total));
    if (slots != null) args.push("--parallel", String(slots));
    if (profile.gpu_layers === "max" || profile.gpu_layers === "off") args.push("--gpu", profile.gpu_layers);
    args.push("--identifier", profile.name, "-y", ...parsed);
    // anvil-core's lmstudio_rest_load: REST unless only lms load can apply the profile.
    const restOnly = profile.batch != null || profile.flash_attention != null || profile.experts != null;
    const cliOnly = slots != null || profile.gpu_layers === "max" || profile.gpu_layers === "off";
    if (parsed.length === 0 && profile.model && (!cliOnly || restOnly)) {
      const body: Record<string, unknown> = {};
      if (total != null) body.context_length = total;
      body.echo_load_config = true;
      if (profile.batch != null) body.eval_batch_size = profile.batch;
      if (profile.flash_attention != null) body.flash_attention = profile.flash_attention;
      body.model = profile.model;
      if (profile.experts != null) body.num_experts = profile.experts;
      lmsRest = { args: ["/api/v1/models/load", JSON.stringify(body)], note: `When LM Studio is older than 0.4 (no REST load), Anvil runs this instead: ${["lms", ...args].map(quoteArg).join(" ")}` };
    }
  } else if (profile.engine === "ollama") {
    args = ["serve"];
  } else {
    args = ["serve", "--profile", profile.model, "--host", "127.0.0.1", "--port", String(profile.port ?? 8080)];
  }
  const warnings: string[] = [];
  const managed = ["-m", "-c", "-np", "-ngl", "--host", "--port", "-fa", "-ctk", "-ctv", "--reasoning", "-rea", "--reasoning-budget", "--temp", "--parallel", "--ctx-size", "--context-length"];
  for (const a of parsed) {
    const flag = a.split("=")[0];
    if (managed.includes(flag)) warnings.push(`${flag} is already set from a profile field; the engine will likely use the last value`);
  }
  if (parsed.length && (profile.engine === "ollama" || profile.engine === "strata")) warnings.push("This engine does not take raw arguments from Anvil; use environment variables instead");
  if (profile.engine === "llamacpp") {
    // anvil-core engines::flags::RENAMED: old spellings current llama.cpp builds refuse.
    const renamed: Record<string, string> = { "--draft": "--spec-draft-n-max", "--draft-n": "--spec-draft-n-max", "--draft-max": "--spec-draft-n-max", "--draft-min": "--spec-draft-n-min", "--draft-n-min": "--spec-draft-n-min", "--mlock": "--load-mode mmap+mlock", "--no-mmap": "--load-mode none", "--mmap": "--load-mode mmap" };
    for (const a of parsed) {
      const flag = a.split("=")[0];
      if (renamed[flag]) warnings.push(`${flag} is an old spelling: current llama.cpp builds refuse it and take ${renamed[flag]}`);
    }
  }
  const program = lmsRest ? "POST" : PROGRAM[profile.engine] ?? "";
  if (lmsRest) args = lmsRest.args;
  const errors: string[] = [];
  for (const k of Object.keys(profile.env ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) errors.push(`environment variable name '${k}' may only contain letters, digits and '_', and must not start with a digit`);
  }
  return {
    parsed,
    parse_error,
    command: {
      program,
      args,
      env: Object.entries(profile.env ?? {}),
      line: lmsRest ? `POST ${args.join(" ")}` : [program, ...args].map(quoteArg).join(" "),
      warnings,
      errors,
      load_note: lmsRest?.note ?? null,
    },
  };
}
