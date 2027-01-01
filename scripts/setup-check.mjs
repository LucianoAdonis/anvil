// "Set it up for me" on a computer with nothing on it: the real app installs llama.cpp, downloads
// the first model, loads it and answers, with a stop and a window reload in every step. Then Chat
// gets a scan, fetches the model's vision file and answers about the picture.
//
// It downloads about 3.5 GB and runs a real model, so it is for a throwaway machine, never for a
// person's computer. Windows only, where app-check.mjs can join the window.
//
//   node scripts/setup-check.mjs [--app PATH] [--out FOLDER]
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window, appEnv, need, pdf, sleep, startDriver } from "./app-check.mjs";

if (process.argv.includes("--out")) mkdirSync(process.argv[process.argv.indexOf("--out") + 1], { recursive: true });
const work = mkdtempSync(join(tmpdir(), "anvil-setup-check-"));
const home = join(work, "anvil");
mkdirSync(home);
writeFileSync(join(work, "scan.pdf"), pdf([null]));
const driver = await startDriver(appEnv(work, home));
let w;
let failed = 0;
const minutes = (n) => n * 60_000;

const panel = () => w.js(() => document.querySelector("[data-setup-panel]")?.innerText ?? "");
const command = (name, args = {}) => w.call("POST", "/execute/async", { script: "const [n, a, done] = arguments; window.__TAURI_INTERNALS__.invoke(n, a).then(done, (e) => done({ failed: String(e.message ?? e) }));", args: [name, args] });
const has = (text) => w.js((t) => document.body.innerText.includes(t), text);
async function wait(what, ms, test) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { const v = await test(); if (v) return v; }
  throw new Error(`waited ${ms / 1000} s for ${what}. The setup says: ${await panel()}`);
}
const phase = async () => { const t = await panel(); return /Installing the engine/.test(t) ? "engine" : /Downloading the model/.test(t) ? "model" : /Loading the model/.test(t) ? "load" : /Set it up for me|Continue the setup/.test(t) ? "offer" : "none"; };
const reload = async () => { await w.call("POST", "/refresh", {}); await w.until("the menu", () => document.querySelectorAll("nav button").length > 3); };
const model = async () => (await command("downloads_list")).find((d) => !/mmproj/.test(d.path));
async function step(name, run) {
  const from = Date.now();
  try { await run(); console.log(`ok    ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)`); }
  catch (e) { failed++; console.log(`FAIL  ${name}: ${e.message}`); await w?.picture(`failed-${failed}`).catch(() => undefined); if (!w && name !== "the engine ends with the app") throw new Error("no window to go on with"); }
}
async function ask(text, ms) {
  const before = await w.js(() => document.querySelectorAll(".msg.assistant").length);
  await w.type(".composer textarea", text);
  await w.press("Send");
  await wait("the whole reply", ms, () => w.js((n) => document.querySelectorAll(".msg.assistant").length > n && !document.querySelector(".composer .btn-danger, .typing"), before));
  await sleep(1000);
  return w.js(() => [...document.querySelectorAll(".msg.assistant")].pop().innerText);
}

try {
  await step("the guide offers the setup and says what it does", async () => {
    w = await Window.open();
    await w.until("the guide", () => document.querySelector("[role=dialog]")?.innerText.includes("Welcome to Anvil"));
    // A steady speed, so each step lasts long enough to be interrupted.
    const settings = await command("settings_get");
    await command("settings_save", { settings: { ...settings, downloads: { ...settings.downloads, speed_limit_mbps: 40 } } });
    await w.js(() => document.querySelector("[role=dialog] .level-choice").click());
    await w.until("the offer", () => document.querySelector("[role=dialog]")?.innerText.includes("Set it up for me"));
    console.log(`      ${await w.js(() => [...document.querySelectorAll("[role=dialog] .recommend-card")].map((c) => c.innerText).find((x) => x.includes("Set up everything")))}`);
    await w.picture("guide-offer");
    await w.press("Skip the guide");
    await wait("the offer on Home", 30_000, async () => (await phase()) === "offer");
    console.log(`      ${(await panel()).replaceAll("\n", " | ")}`);
  });
  need(!failed, "the setup was not offered, so there is nothing to go on with");
  await step("Stop while the engine installs leaves the offer", async () => {
    await w.press("Set it up for me");
    await w.press("Stop");
    await wait("the offer", 15_000, async () => (await phase()) === "offer");
    await sleep(3000);
    need((await phase()) === "offer", `it went on: ${await panel()}`);
    console.log(`      engine installed after the stop: ${(await command("engines_installed")).some((i) => i.installation.kind === "llamacpp" && i.installation.installed)}`);
  });
  await step("the engine step goes on after a reload", async () => {
    await w.press("Set it up for me");
    const at = await wait("a step", 10_000, async () => { const p = await phase(); return p !== "offer" && p !== "none" && p; });
    await w.picture("engine");
    await reload();
    console.log(`      reloaded during: ${at}`);
    await wait("the model step", minutes(5), async () => { const p = await phase(); need(p !== "offer", `the setup was lost: ${await panel()}`); return p === "model"; });
  });
  await step("Stop and Continue keep what was downloaded", async () => {
    await wait("100 MB", minutes(3), async () => ((await model())?.downloaded ?? 0) > 100e6);
    await w.press("Stop");
    await w.until("Continue the setup", () => document.querySelector("[data-setup-panel]")?.innerText.includes("Continue the setup"));
    await sleep(1500);
    const stopped = (await model()).downloaded;
    await sleep(2000);
    need((await model()).downloaded === stopped, "it kept downloading");
    await w.press("Continue the setup");
    await sleep(1500);
    need((await model()).downloaded >= stopped, `it started over: ${(await model()).downloaded} after ${stopped}`);
  });
  await step("the model step goes on after a reload", async () => {
    await wait("the model step", 20_000, async () => (await phase()) === "model");
    const before = await model();
    await reload();
    await wait("the model step", 20_000, async () => (await phase()) === "model");
    const all = (await command("downloads_list")).filter((d) => d.path === before.path);
    need(all.length === 1 && all[0].downloaded >= before.downloaded, `downloads after the reload: ${JSON.stringify(all)}`);
    await w.picture("model");
  });
  await step("the load step goes on after a reload, and a chat opens", async () => {
    await wait("the load step", minutes(15), async () => (await phase()) === "load" || (await has("Downloading the model") ? false : w.js(() => !!document.querySelector(".composer textarea"))));
    if ((await phase()) === "load") { await reload(); console.log("      reloaded while loading"); } else console.log("      it loaded too fast to reload");
    await wait("the chat", minutes(5), () => w.js(() => !!document.querySelector(".composer textarea")));
    await w.picture("chat");
  });
  await step("the model answers", async () => {
    const reply = await ask("What is the capital of Chile? Answer in one sentence.", minutes(6));
    console.log(`      ${reply.replaceAll("\n", " | ")}`);
    need(/Santiago/.test(reply), "a wrong or empty answer");
  });
  await step("a scan: Anvil downloads the vision file and loads the model again", async () => {
    await w.type("[data-testid=attach-input]", join(work, "scan.pdf"));
    await w.until("the offer", () => [...document.querySelectorAll(".composer button, main button")].some((b) => /^Add it \(/.test(b.textContent.trim())));
    await w.picture("vision-offer");
    await w.js(() => [...document.querySelectorAll("button")].find((b) => /^Add it \(/.test(b.textContent.trim())).click());
    await wait("the vision file", minutes(6), async () => (await command("downloads_list")).some((d) => /mmproj/.test(d.path) && d.state === "done"));
    await wait("the model again", minutes(4), async () => !(await has("Loading the model again")) && !(await has("The model loads again when it is done")) && !(await has("needs one more file")));
    await w.picture("vision-ready");
  });
  await step("the model answers about the scan", async () => {
    const reply = await ask("This page shows one large shape. Which shape and color is it? Answer in a few words.", minutes(15));
    console.log(`      ${reply.replaceAll("\n", " | ")}`);
    need(/rectang|square|block|box/i.test(reply) && /black/i.test(reply), "it did not see the picture");
    await w.picture("vision-answer");
  });
  await step("the engine ends with the app", async () => {
    await w.close();
    w = null;
    const { execFileSync } = await import("node:child_process");
    need(!/llama-server/i.test(execFileSync("tasklist", { encoding: "utf8" })), "llama-server still runs");
  });
} finally {
  await w?.close().catch(() => undefined);
  driver.kill();
  const errors = readdirSync(home, { recursive: true }).filter((f) => /\.log$/.test(f)).flatMap((f) => readFileSync(join(home, f), "utf8").split("\n")).filter((l) => /\[ERROR\]|panicked/.test(l));
  if (errors.length) console.log(`errors in the log:\n${errors.slice(0, 10).join("\n")}`);
}
process.exit(failed ? 1 : 0);
