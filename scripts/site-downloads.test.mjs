// Exercise the actual landing pages with local release fixtures. No requests leave jsdom.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";

const read = (file) => readFileSync(new URL("../site/" + file, import.meta.url), "utf8");
const desktop = "Anvil-macos-universal.dmg";
const cli = "anvil-cli-macos-universal.dmg";
const zip = "anvil-cli-macos-universal.zip";
const legacy = "anvil-cli-macos-arm64.zip";

async function downloadPage(page, names, platform, check) {
  const { window } = new JSDOM(read(page), { runScripts: "outside-only", url: "https://example.org/" });
  try {
    Object.defineProperty(window.navigator, "platform", { value: platform });
    window.matchMedia = () => ({ matches: false, addEventListener() {} });
    const assets = names.map((name) => ({ name, size: 1234567, browser_download_url: "https://example.org/" + name }));
    window.fetch = async () => ({ ok: true, json: async () => ({ assets, tag_name: "v0.11.1" }) });
    window.eval(read("script.js"));
    await setImmediate();
    return check(window.document);
  } finally {
    window.close();
  }
}

function macLinks(page, names) {
  return downloadPage(page, names, "MacIntel", (document) => {
    const link = (selector) => document.querySelector(selector).href;
    return [link("#primary-download"), link('[data-asset="mac-dmg"]'), link('[data-asset="mac-cli"]')];
  });
}

for (const page of ["index.html", "es/index.html"]) {
  test(page + " links to verification when Windows signing is pending", async () => {
    await downloadPage(page, ["Anvil-windows-x64-setup.exe"], "Win32", (document) => {
      const button = document.querySelector("#primary-download");
      button.addEventListener("click", (event) => event.preventDefault());
      button.click();
      const warning = document.querySelector("#dl-next");
      assert.equal(warning.hidden, false);
      assert.match(warning.querySelector("a").href, /CODE_SIGNING_POLICY\.md#verify-a-windows-download$/);
      assert.doesNotMatch(warning.textContent, /Run anyway|Ejecutar de todas formas/i);
    });
  });

  test(page + " keeps the desktop DMG separate and prefers the CLI DMG in any order", async () => {
    for (const names of [[legacy, zip, cli, desktop], [desktop, cli, zip, legacy]]) {
      assert.deepEqual(await macLinks(page, names), [desktop, desktop, cli].map((n) => "https://example.org/" + n));
    }
  });
}

test("older releases still offer the universal ZIP and versioned desktop installer", async () => {
  const old = "Anvil_0.11.0_universal.dmg";
  assert.deepEqual(await macLinks("index.html", [legacy, old, zip]), [old, old, zip].map((n) => "https://example.org/" + n));
  assert.equal((await macLinks("index.html", [legacy]))[2], "https://example.org/" + legacy);
});
