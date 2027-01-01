// Runs the real desktop app on Linux or Windows and uses it: every page, a PDF, a scan and a folder in Chat, and what a
// restart must keep. The unit tests replace the Rust side and the browser preview has sample data;
// this is the only check where the window, the commands and the files on disk work together.
//
//   pnpm build && cargo build -p anvil-app --features tauri/custom-protocol
//   dbus-run-session -- xvfb-run -a node scripts/app-check.mjs [--app PATH] [--out FOLDER]
//
// Needs `webkit2gtk-driver` and `xvfb`. On Windows, run it with node and give the folder of a
// msedgedriver.exe that matches the WebView2 version in EDGEWEBDRIVER. There, the language and
// text size belong to the person and not to the data folder, and this changes both. No engine, model or download: a small server here answers
// as llama.cpp would. Everything the app stores goes to a new temporary folder.
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const flag = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const WIN = process.platform === "win32";
const APP = resolve(flag("--app") ?? `target/debug/anvil-app${WIN ? ".exe" : ""}`);
const OUT = flag("--out");
const ENGINE_PORT = 8080; // Where Anvil looks for llama.cpp.
const DRIVER_PORT = 4445;
const DEBUG_PORT = 9333; // WebView2 only.
const MODEL = "stand-in";
const SECOND = "another-stand-in";
const ANSWER = "Refunds are paid within ten days.";
const WRITTEN = "**Refunds** are paid within ten days."; // As a model writes it.
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A one-font PDF with a line of text per page; a page of null is only a picture, as a scan. */
export function pdf(pages) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  pages.forEach((text, i) => {
    const stream = text === null ? "q 400 0 0 200 60 400 cm BI /W 1 /H 1 /CS /G /BPC 1 ID 0 EI Q" : `BT /F1 14 Tf 60 700 Td (${text}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  let out = "%PDF-1.4\n";
  const at = objects.map((o, i) => { const from = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return from; });
  const table = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return out;
}

/** Answers the few addresses Anvil asks llama.cpp, and keeps every chat request. */
function standIn(requests) {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; }).on("end", () => {
      const json = (o) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
      if (req.url.includes("/chat/completions")) {
        const asked = JSON.parse(body);
        requests.push(asked);
        const usage = { prompt_tokens: 300, completion_tokens: 8 };
        if (!asked.stream) return json({ choices: [{ message: { role: "assistant", content: WRITTEN }, finish_reason: "stop" }], usage });
        res.setHeader("content-type", "text/event-stream");
        for (const w of WRITTEN.split(/(?<= )/)) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: w } }] })}\n\n`);
        return res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage })}\n\ndata: [DONE]\n\n`);
      }
      if (req.url.startsWith("/health")) return json({ status: "ok" });
      if (req.url.startsWith("/props")) return json({ default_generation_settings: { n_ctx: 16384 }, total_slots: 1, model_path: `/models/${MODEL}.gguf`, build_info: "b11541", modalities: { vision: true } });
      if (req.url.startsWith("/v1/models")) return json({ object: "list", data: [{ id: MODEL, object: "model", owned_by: "llamacpp", meta: { n_ctx_train: 16384 } }, { id: SECOND, object: "model", owned_by: "llamacpp", meta: { n_ctx_train: 16384 } }] });
      res.statusCode = 404;
      res.end("{}");
    });
  });
  return new Promise((ok, no) => server.once("error", no).listen(ENGINE_PORT, "127.0.0.1", () => ok(server)));
}

/** A data folder of its own for the app, and nothing of the person's. */
export function appEnv(work, home) {
  const env = { ...process.env, ANVIL_HOME: home };
  return WIN ? env : { ...env, HOME: work, XDG_DATA_HOME: join(work, "data"), XDG_CONFIG_HOME: join(work, "config"), XDG_CACHE_HOME: join(work, "cache"), LANG: "en_US.UTF-8", TAURI_AUTOMATION: "true", TAURI_WEBVIEW_AUTOMATION: "true", LIBGL_ALWAYS_SOFTWARE: "1" };
}

export async function startDriver(env) {
  Window.env = env;
  const bin = WIN ? join(process.env.EDGEWEBDRIVER ?? "", "msedgedriver.exe") : "WebKitWebDriver";
  const driver = spawn(bin, [`--port=${DRIVER_PORT}`], { env, stdio: "ignore" });
  const gone = new Promise((_, no) => driver.once("error", () => no(new Error(`${bin} is missing (see the top of scripts/app-check.mjs)`))));
  await Promise.race([sleep(1500), gone]);
  return driver;
}

/** One run of the app, through WebDriver. WebKit's driver starts the app itself; on Windows the app
 *  starts as a person starts it, and the driver joins its WebView2. */
export class Window {
  static async open() {
    const w = new Window();
    let match = { "webkitgtk:browserOptions": { binary: APP, args: [] } };
    if (WIN) {
      w.app = w.launch();
      for (let i = 0; ; i++) {
        if (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`).then((r) => r.ok, () => false)) break;
        if (w.app.exitCode !== null) throw new Error(`the app ended with code ${w.app.exitCode}`);
        if (i > 120) { const why = w.state(); w.app.kill(); throw new Error(`WebView2 did not listen within a minute. ${why}`); }
        await sleep(500);
      }
      match = { browserName: "webview2", "ms:edgeOptions": { debuggerAddress: `127.0.0.1:${DEBUG_PORT}` } };
    }
    const { sessionId } = await w.call("POST", "/session", { capabilities: { alwaysMatch: match } });
    w.base = `/session/${sessionId}`;
    // By title and once: another window of the app's can come first while this one is minimized.
    if (WIN) w.handle = w.win32("$h.ToInt64()");
    await w.until("the menu", () => document.querySelectorAll("nav button").length > 3);
    await w.js(() => { window.failures = []; addEventListener("error", (e) => window.failures.push(e.message)); addEventListener("unhandledrejection", (e) => window.failures.push(String(e.reason))); });
    return w;
  }
  static env = process.env;
  base = "";
  launch() { return spawn(APP, [], { env: { ...Window.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${DEBUG_PORT}` }, stdio: "ignore" }); }
  /** Windows only: run user32 calls on the app's own window, as $h. */
  win32(body) {
    const script = `Add-Type -Namespace W -Name U -MemberDefinition '
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, int[] r);
[DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int t, bool p);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
[DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr a, IntPtr b);'
${this.handle ? `$h = [IntPtr]${this.handle}` : `$h = [W.U]::FindWindow([NullString]::Value, 'Anvil')`}
${body}`;
    return execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" }).trim();
  }
  /** What Windows says about the app and its WebView2, for a start that went wrong. */
  state() {
    return execFileSync("powershell", ["-NoProfile", "-Command", `Get-Process -Id ${this.app.pid} | Format-List MainWindowTitle, MainWindowHandle, Responding; Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Select-Object -First 2 | ForEach-Object { $_.CommandLine }; Get-NetTCPConnection -State Listen | Where-Object LocalPort -in 9333, 4445, 8080 | Format-Table LocalAddress, LocalPort, OwningProcess; [Environment]::GetEnvironmentVariables().Keys -match 'WEBVIEW'`], { encoding: "utf8" });
  }
  rect() { return this.win32("$r = New-Object int[] 4; [void][W.U]::GetWindowRect($h, $r); $r -join ','"); }
  async resize(width, height) {
    if (WIN) this.win32(`[void][W.U]::MoveWindow($h, 40, 30, ${width}, ${height}, $true)`);
    else await this.call("POST", "/window/rect", { width, height });
    await sleep(500);
  }
  async call(method, path, body) {
    const r = await fetch(`http://127.0.0.1:${DRIVER_PORT}${this.base}${path}`, { method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(90_000) });
    const { value } = await r.json();
    if (value?.error) throw new Error(`${value.error}: ${value.message}`);
    return value;
  }
  js(fn, ...args) { return this.call("POST", "/execute/sync", { script: `return (${fn}).apply(null, arguments)`, args }); }
  async until(what, fn, ...args) {
    for (let i = 0; i < 60; i++) {
      if (await this.js(fn, ...args)) return;
      await sleep(250);
    }
    throw new Error(`waited 15 seconds for ${what}`);
  }
  /** Press the first visible button with this text or label. */
  async press(name) {
    await this.until(`the button "${name}"`, (n) => {
      const b = [...document.querySelectorAll("button, summary, [role=menuitem]")].find((x) => x.offsetParent && !x.disabled && (x.textContent.trim() === n || x.getAttribute("aria-label") === n));
      b?.click();
      return !!b;
    }, name);
  }
  async element(css) { return Object.values(await this.call("POST", "/element", { using: "css selector", value: css }))[0]; }
  async type(css, text) { await this.call("POST", `/element/${await this.element(css)}/value`, { text }); }
  async click(css) { await this.call("POST", `/element/${await this.element(css)}/click`, {}); }
  text(css = "body") { return this.js((c) => document.querySelector(c)?.innerText ?? "", css); }
  async picture(name) { if (OUT) writeFileSync(join(OUT, `${name}.png`), Buffer.from(await this.call("GET", "/screenshot"), "base64")); }
  async close() {
    await this.call("DELETE", "");
    if (WIN && this.app.exitCode === null) {
      // The close button's message, so the app ends as it does for a person.
      const ended = new Promise((ok) => this.app.once("exit", () => ok(true)));
      this.win32("[void][W.U]::PostMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)");
      if (!(await Promise.race([ended, sleep(20000).then(() => false)]))) { const why = this.state(); this.app.kill(); throw new Error(`the app did not end 20 seconds after its window was closed. ${why}`); }
    }
    await sleep(1000);
  }
}

export const need = (ok, what) => { if (!ok) throw new Error(what); };

async function main() {
  need(existsSync(APP), `no app at ${APP}: build it first (see the top of this file)`);
  if (OUT) mkdirSync(OUT, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), "anvil-app-check-"));
  const home = join(work, "anvil");
  const shop = join(work, "tea-shop");
  mkdirSync(join(shop, "docs"), { recursive: true });
  mkdirSync(home);
  writeFileSync(join(shop, "README.md"), "# Tea shop\n\nSells tea online.\n");
  writeFileSync(join(shop, "stock.ts"), "export const countBoxes = () => 3;\n");
  writeFileSync(join(shop, "prod.env"), "BANK_KEY=never-read-this\n");
  writeFileSync(join(shop, "docs", "supplier.pdf"), pdf(["Supplier agreement", "Refunds for damaged tea are paid within ten days"]));
  writeFileSync(join(work, "scan.pdf"), pdf([null]));
  writeFileSync(join(work, "handbook.txt"), Array.from({ length: 60 }, (_, i) => `[Page ${i + 1}]\n${"A line of the handbook. ".repeat(90)}`).join("\n\n"));
  copyFileSync(new URL("./fixtures/budget.xlsx", import.meta.url), join(work, "budget.xlsx"));
  writeFileSync(join(work, "lease.pdf"), pdf(["Lease of the shop, signed in March by both sides, with two annexes", null, "Annex", null]));

  const requests = [];
  const server = await standIn(requests);
  const driver = await startDriver(appEnv(work, home));

  let w;
  let failed = 0;
  const step = async (name, run) => {
    const from = Date.now();
    try {
      await run();
      console.log(`ok    ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)`);
    } catch (e) {
      failed++;
      console.log(`FAIL  ${name}: ${e.message}`);
      await w?.picture(`failed-${failed}`).catch(() => undefined);
      if (!w) throw new Error("no window to go on with");
    }
  };
  const send = async (text) => {
    const before = requests.filter((r) => r.stream).length;
    await w.type(".composer textarea", text);
    await w.press(await w.js(() => document.documentElement.lang === "es") ? "Enviar" : "Send");
    for (let i = 0; i < 60 && requests.filter((r) => r.stream).length === before; i++) await sleep(250);
    need(requests.filter((r) => r.stream).length > before, "no request reached the engine");
    await w.until("the reply", (a) => [...document.querySelectorAll(".msg.assistant")].pop()?.innerText.includes(a) && !document.querySelector(".composer .btn-danger, .typing"), ANSWER);
    return requests.filter((r) => r.stream).pop().messages.pop().content;
  };

  try {
    await step("the first start shows the guide and finds the engine", async () => {
      w = await Window.open();
      await w.until("the guide", () => document.querySelector("[role=dialog]")?.innerText.includes("Welcome to Anvil"));
      await w.picture("first-start");
      await w.js(() => [...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent.includes("I run llama.cpp myself")).click());
      await w.until("the model in the status bar", (m) => document.body.innerText.includes(m), MODEL);
    });
    await step("every page opens", async () => {
      // The shorter menu for newcomers keeps the rest behind More.
      await w.js(() => { if (document.querySelectorAll("nav button").length < 15) [...document.querySelectorAll("nav button")].find((b) => b.textContent.trim() === "More")?.click(); });
      await sleep(300);
      const pages = await w.js(() => [...document.querySelectorAll("nav button")].map((b) => b.textContent.trim().replace(/\d+$/, "")).filter(Boolean));
      need(pages.length >= 15, `only ${pages.length} pages in the menu: ${pages}`);
      for (const page of pages) {
        await w.js((p) => [...document.querySelectorAll("nav button")].find((b) => b.textContent.trim().replace(/\d+$/, "") === p).click(), page);
        await sleep(700);
        const text = await w.text("main");
        await w.picture(`page-${page.toLowerCase().replace(/\W+/g, "-")}`);
        need(text.length > 40 && !/something went wrong|stopped working/i.test(text), `${page} shows: ${text.slice(0, 200)}`);
      }
      const failures = await w.js(() => window.failures);
      need(failures.length === 0, `script errors: ${failures.join("; ")}`);
    });
    await step("Chat sends the text of a PDF", async () => {
      await w.press("Chat");
      await w.until("the message box", () => !!document.querySelector(".composer textarea"));
      await w.type("[data-testid=attach-input]", join(shop, "docs", "supplier.pdf"));
      await w.until("the PDF's pages", () => document.querySelector(".attachments")?.innerText.includes("2 pages"));
      const sent = await send("How long do refunds take?");
      need(sent.includes("[Page 2]\nRefunds for damaged tea"), `sent: ${sent.slice(0, 300)}`);
    });
    await step("a copied reply keeps its formatting, and is clean in a plain box", async () => {
    // Pasted as a person does, into a box that takes formatting (an email) and one that does not.
    const paste = async (css) => { await w.js((c) => document.querySelector(c).focus(), css); await w.type(css, "\uE009v\uE000"); await sleep(300); };
    // A real click: the clipboard refuses a scripted one.
    await w.js(() => { [...document.querySelectorAll(".msg.assistant .msg-action")].find((b) => b.textContent.trim() === "Copy").id = "copy-reply"; });
    await w.click("#copy-reply");
    await w.until("the word Copied", () => [...document.querySelectorAll(".msg-action")].some((b) => b.textContent.trim() === "Copied"));
    await w.js(() => { const mail = document.createElement("div"); mail.id = "mail"; mail.contentEditable = "true"; mail.style.minHeight = "20px"; document.querySelector(".composer").append(mail); });
    await paste("#mail");
    const mail = await w.js(() => { const m = document.querySelector("#mail"); const h = m.innerHTML; m.remove(); return h; });
    need(/<(strong|b)\b[^>]*>Refunds<\/(strong|b)>/.test(mail) && !mail.includes("**"), `an email gets: ${mail}`);
    await paste(".composer textarea");
    const typed = await w.js(() => document.querySelector(".composer textarea").value);
    need(typed === ANSWER, `a plain box gets: ${typed}`);
    await w.type(".composer textarea", "\uE009a\uE000\uE017");
  });

  await step("another model answers the same message, and both answers stay", async () => {
    await w.press("Ask another model");
    await w.js((name) => [...document.querySelectorAll("[role=menuitem]")].find((b) => b.textContent.includes(name)).click(), SECOND);
    await w.until("the second answer", () => document.querySelector(".msg-answers")?.innerText.includes("Answer 2 of 2"));
    need(requests.filter((r) => r.stream).pop().model === SECOND, "the other model was not asked");
    await w.press("Compare");
    await w.until("both answers", () => document.querySelectorAll(".compare-columns section").length === 2 && document.querySelectorAll(".compare-columns strong").length === 2);
    await w.picture("compare-answers");
    await w.press("Go on with this one");
    await w.until("the first answer", () => document.querySelector(".msg-answers")?.innerText.includes("Answer 1 of 2"));
  });

  await step("Chat sends the pages of a scan as pictures", async () => {
      await w.type("[data-testid=attach-input]", join(work, "scan.pdf"));
      await w.until("the scan's page", () => document.querySelector(".attachments img")?.naturalWidth > 0);
      const dark = await w.js(() => {
        const [img, c] = [document.querySelector(".attachments img"), document.createElement("canvas")];
        [c.width, c.height] = [img.naturalWidth, img.naturalHeight];
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0);
        const at = (x, y) => g.getImageData(c.width * x, c.height * y, 1, 1).data[0];
        return [at(0.4, 0.4), at(0.4, 0.9)];
      });
      need(dark[0] < 40 && dark[1] > 215, `the page is drawn wrong: ${dark}`);
      const parts = await send("What does this say?");
      need(parts[1]?.image_url?.url.startsWith("data:image/jpeg;base64,"), `sent: ${JSON.stringify(parts).slice(0, 200)}`);
    });
    await step("Chat names the scanned pages of a mixed PDF and sends them as pictures", async () => {
      await w.type("[data-testid=attach-input]", join(work, "lease.pdf"));
      await w.until("the line about its pictures", () => document.querySelector(".composer")?.innerText.includes("Pages 2, 4 of lease.pdf are pictures"));
      await w.picture("mixed-pdf");
      await w.press("Attach them as pictures");
      await w.until("both pages", () => /lease\.pdf, page 2[^]*lease\.pdf, page 4/.test(document.querySelector(".attachments")?.innerText ?? ""));
      const sent = await send("Who signed?");
      need(Array.isArray(sent) && sent.filter((p) => p.type === "image_url").length === 2 && sent[0].text.includes("[Page 3]\nAnnex"), `sent: ${JSON.stringify(sent.map?.((p) => p.text ?? p.type) ?? sent).slice(0, 400)}`);
    });
    await step("Chat reads a spreadsheet", async () => {
      await w.type("[data-testid=attach-input]", join(work, "budget.xlsx"));
      await w.until("the attached file", () => document.querySelector(".attachments")?.innerText.includes("budget.xlsx"));
      await w.picture("spreadsheet");
      const sent = JSON.stringify(await send("What does the red lamp cost?"));
      need(sent.includes("[Sheet: Prices]\\nItem\\tBought\\tCost\\nRed lamp\\t2026-12-31\\t19990"), `sent: ${sent.slice(0, 400)}`);
    });
    await step("Chat reads a long document whole, in parts", async () => {
      const before = requests.filter((r) => r.stream).length;
      await w.type("[data-testid=attach-input]", join(work, "handbook.txt"));
      await w.until("the offer to read all of it", () => [...document.querySelectorAll(".composer button")].some((b) => /^Read all of it in \d+ parts$/.test(b.textContent)));
      await w.picture("long-document");
      await w.js(() => [...document.querySelectorAll(".composer button")].find((b) => /^Read all of it/.test(b.textContent)).click());
      await w.until("the notes", () => document.querySelector(".attachments")?.innerText.includes("handbook.txt (notes)"));
      const asked = requests.filter((r) => r.stream).slice(before).map((r) => r.messages.pop().content).join("");
      need(asked.includes("[Page 1]\n") && asked.includes("[Page 60]\n"), "not every page was read");
      const sent = await send("Summarize the handbook");
      need(sent.includes("[Notes on part 1 of") && sent.includes(ANSWER.slice(0, 7)) && !sent.includes("[Page 1]"), `sent: ${sent.slice(0, 400)}`);
    });
    await step("text size and language are changed", async () => {
      await w.press("Settings");
      await w.until("the language choice", () => [...document.querySelectorAll("select")].some((s) => [...s.options].some((o) => o.value === "es")));
      await w.js(() => {
        const s = [...document.querySelectorAll("select")].find((x) => [...x.options].some((o) => o.value === "es"));
        s.value = "es";
        s.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await w.until("Spanish", () => document.documentElement.lang === "es" && document.body.innerText.includes("Ajustes"));
    });
    await w.close();

    // The folder window belongs to the system, so the choice is written where Chat keeps it.
    const saved = readdirSync(join(home, "chats")).find((f) => !f.startsWith("_"));
    const file = join(home, "chats", saved);
    const chat = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...chat, settings: { ...chat.settings, source_folder: shop } }));

    await step("a restart keeps the language and the chat", async () => {
      w = await Window.open();
      await w.until("Spanish", () => document.documentElement.lang === "es");
      need(!(await w.js(() => !!document.querySelector("[role=dialog]"))), "the guide opened again");
      await w.press("Chat");
      await w.until("the chat", (a) => document.querySelector(".chat-thread")?.innerText.includes(a), ANSWER);
      await w.picture("spanish-chat");
    });
    await step("Chat answers about a folder, without its keys", async () => {
      await w.until("the folder", () => /3 archivos/.test(document.querySelector(".source-folder")?.innerText ?? ""));
      const sent = await send("When are refunds for damaged tea paid?");
      need(sent.includes("--- docs/supplier.pdf, page 2 ---"), `sent: ${sent.slice(0, 400)}`);
      need(!JSON.stringify(requests).includes("never-read-this"), "a file with a key was sent");
      await w.picture("spanish-folder");
    });
    await step("Chat can be used with large text in a small window", async () => {
      await w.js(() => localStorage.setItem("anvil.textSize", "175"));
      await w.close();
      w = await Window.open();
      await w.resize(900, 600);
      await w.press("Chat");
      await w.until("the message box", () => !!document.querySelector(".composer textarea"));
      await sleep(500);
      await w.picture("large-text");
      const seen = await w.js(() => { const b = document.querySelector(".composer textarea"); b.scrollIntoView({ block: "nearest" }); const r = b.getBoundingClientRect(); return [r.top >= 0, r.bottom <= innerHeight, r.width > 80, devicePixelRatio, innerWidth, innerHeight]; });
      need(seen.slice(0, 3).every(Boolean), `the message box is out of view (${seen})`);
    });
    if (WIN) {
      await step("the text size survives a restart", async () => {
        const size = await w.js(() => [devicePixelRatio, innerWidth, localStorage.getItem("anvil.textSize")]);
        need(size[2] === "175" && size[1] < 600, `zoom after the restart: ${size}`);
      });
      await step("a second launch brings the window back and ends", async () => {
        w.win32("[void][W.U]::ShowWindow($h, 6)");
        await sleep(1000);
        need(w.win32("[W.U]::IsIconic($h)") === "True", "the window was not minimized");
        const second = w.launch();
        const ended = await Promise.race([new Promise((ok) => second.once("exit", () => ok(true))), sleep(15000)]);
        if (!ended) second.kill();
        need(ended, "the second copy kept running");
        await sleep(1000);
        need(w.win32("[W.U]::IsIconic($h)") === "False", "the first window stayed minimized");
        console.log(`      in front: ${w.win32("[W.U]::GetForegroundWindow() -eq $h")}`);
      });
      await step("a notification shows only in the background, and only when wanted", async () => {
        const tell = () => w.call("POST", "/execute/async", { script: "const done = arguments[0]; window.__TAURI_INTERNALS__.invoke('notify_user', { title: 'Benchmark finished', body: 'App check' }).then(done, (e) => done(String(e)));", args: [] });
        const front = w.win32("[W.U]::GetForegroundWindow() -eq $h") === "True";
        const shown = await tell();
        need(!front || shown === false, `in front it answered ${shown}`);
        w.win32("[void][W.U]::ShowWindow($h, 6)");
        await sleep(1000);
        need((await tell()) === true, "none while minimized");
        const set = (on) => w.call("POST", "/execute/async", { script: "const [on, done] = arguments; const i = window.__TAURI_INTERNALS__.invoke; i('settings_get').then((s) => i('settings_save', { settings: { ...s, notifications: on } })).then(() => done(null), (e) => done(String(e)));", args: [on] });
        need((await set(false)) === null, "the setting was not saved");
        need((await tell()) === false, "one came with the setting off");
        await set(true);
        w.win32("[void][W.U]::ShowWindow($h, 9)");
        console.log(`      checked in front: ${front}`);
      });
      await step("the window keeps its size, place and maximized state", async () => {
        await w.resize(980, 660);
        const before = w.rect();
        await w.close();
        w = await Window.open();
        const after = w.rect();
        need(before.split(",").every((n, i) => Math.abs(n - after.split(",")[i]) <= 2), `was ${before}, came back as ${after}`);
        w.win32("[void][W.U]::ShowWindow($h, 3)");
        await sleep(1000);
        await w.close();
        w = await Window.open();
        need(w.win32("[W.U]::IsZoomed($h)") === "True", "it did not come back maximized");
      });
      await step("closing it while minimized ends the app, and it opens in sight again", async () => {
        w.win32("[void][W.U]::ShowWindow($h, 6)");
        await sleep(1000);
        await w.close();
        w = await Window.open();
        const at = w.rect().split(",").map(Number);
        need(at[0] > -1000 && at[1] > -1000 && at[2] - at[0] >= 600, `it came back at ${at}`);
      });
    }
    await w?.close().catch(() => undefined);
    await step("the log has no errors", async () => {
      const logs = readdirSync(home, { recursive: true }).filter((f) => /\.log$/.test(f)).map((f) => readFileSync(join(home, f), "utf8")).join("\n");
      need(logs.length > 0, "the app wrote no log");
      const errors = logs.split("\n").filter((l) => /\[ERROR\]|panicked/.test(l));
      need(errors.length === 0, errors.slice(0, 5).join("\n"));
    });
  } finally {
    driver.kill();
    server.close();
    server.closeAllConnections();
    if (failed) console.log(`The app's files were kept in ${work}`);
    else rmSync(work, { recursive: true, force: true });
  }
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main().catch((e) => { console.error(e.message); process.exitCode = 1; });
  process.exit(); // Nothing left behind may keep this waiting.
}
