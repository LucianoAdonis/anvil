// Browser preview only (src/lib/devMock.ts): a TypeScript copy of anvil-core's split_args,
// quote_arg and Profile::command_preview, close enough to show the editor working without Rust.
// The desktop app always asks Rust (profile_command_preview).
import type { ArgsPreview, Profile } from "./api";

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
  const total = String(profile.context * profile.parallel);
  let args: string[];
  if (profile.engine === "llamacpp") {
    const ngl = profile.gpu_layers === "max" ? "all" : profile.gpu_layers === "off" ? "0" : String(profile.gpu_layers);
    args = ["-m", profile.model, "-c", total, "-np", String(profile.parallel), "-ngl", ngl, "--host", "127.0.0.1", "--port", String(profile.port ?? 8080)];
    if (profile.flash_attention != null) args.push("-fa", profile.flash_attention ? "on" : "off");
    if (profile.kv_cache) args.push("-ctk", profile.kv_cache, "-ctv", profile.kv_cache);
    args.push("--jinja");
    if (profile.thinking === "off") args.push("--reasoning-budget", "0");
    if (profile.temperature != null) args.push("--temp", String(profile.temperature));
    args.push(...parsed);
  } else if (profile.engine === "lmstudio") {
    args = ["load", profile.model, "-c", total, "--parallel", String(profile.parallel)];
    if (profile.gpu_layers === "max" || profile.gpu_layers === "off") args.push("--gpu", profile.gpu_layers);
    args.push("--identifier", profile.name, "-y", ...parsed);
  } else if (profile.engine === "ollama") {
    args = ["serve"];
  } else {
    args = ["serve", "--profile", profile.model, "--host", "127.0.0.1", "--port", String(profile.port ?? 8080)];
  }
  const warnings: string[] = [];
  const managed = ["-m", "-c", "-np", "-ngl", "--host", "--port", "-fa", "-ctk", "-ctv", "--reasoning-budget", "--temp", "--parallel", "--ctx-size"];
  for (const a of parsed) {
    const flag = a.split("=")[0];
    if (managed.includes(flag)) warnings.push(`${flag} is already set from a profile field; the engine will likely use the last value`);
  }
  if (parsed.length && (profile.engine === "ollama" || profile.engine === "strata")) warnings.push("This engine does not take raw arguments from Anvil; use environment variables instead");
  const program = PROGRAM[profile.engine] ?? "";
  const errors: string[] = [];
  for (const k of Object.keys(profile.env ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) errors.push(`environment variable name '${k}' may only contain letters, digits and '_', and must not start with a digit`);
  }
  return {
    parsed,
    parse_error,
    command: { program, args, env: Object.entries(profile.env ?? {}), line: [program, ...args].map(quoteArg).join(" "), warnings, errors },
  };
}
