// The release job supplies presence flags. The API token stays in the signing steps.
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function windowsSigner(env) {
  const mode = (env.WINDOWS_SIGNING || "auto").trim().toLowerCase();
  const required = (env.REQUIRE_WINDOWS_SIGNED || "false").trim().toLowerCase();
  if (!["true", "false"].includes(required)) throw Error("REQUIRE_WINDOWS_SIGNED must be true or false.");
  if (mode === "azure") {
    if (env.HAS_AZURE !== "true") throw Error("Missing Azure signing settings. See docs/WINDOWS-SIGNING.md.");
    return "azure";
  }
  if (mode === "auto" || mode === "signpath") {
    const configured = {
      SIGNPATH_API_TOKEN: env.HAS_SIGNPATH_TOKEN === "true",
      SIGNPATH_ORGANIZATION_ID: env.SIGNPATH_ORGANIZATION_ID?.trim(),
      SIGNPATH_PROJECT_SLUG: env.SIGNPATH_PROJECT_SLUG?.trim(),
      SIGNPATH_SIGNING_POLICY_SLUG: env.SIGNPATH_SIGNING_POLICY_SLUG?.trim(),
    };
    const missing = Object.keys(configured).filter((key) => !configured[key]);
    if (!missing.length) return "signpath";
    if (mode === "signpath" || missing.length < Object.keys(configured).length) {
      throw Error(`Missing ${missing.join(", ")}. See docs/SIGNING.md.`);
    }
  } else if (mode !== "none") {
    throw Error("WINDOWS_SIGNING must be auto, signpath, azure or none.");
  }
  if (required === "true") throw Error("REQUIRE_WINDOWS_SIGNED forbids unsigned Windows builds.");
  return "none";
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const mode = windowsSigner(process.env);
  if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `WIN_SIGNER=${mode}\n`);
  console.log(mode === "none"
    ? "::warning::Windows builds are unsigned. See docs/SIGNING.md."
    : `Windows signing: ${mode}`);
}
