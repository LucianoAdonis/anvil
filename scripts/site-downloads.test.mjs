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

const source = "https://github.com/LucianoAdonis/anvil/blob/main/";
for (const file of ["download/index.html", "download/macos/index.html", "download/windows/index.html", "licenses/windows/index.html"]) {
  test(file + " discloses signing and privacy before running any scripts", () => {
    const { window } = new JSDOM(read(file));
    try {
      const { document } = window;
      const text = document.querySelector("main").textContent;
      assert.match(text, /Windows installers are unsigned/);
      assert.equal(document.querySelector(`a[href="${source}CODE_SIGNING_POLICY.md"]`).textContent, "Code signing policy");
      assert.ok(document.querySelector(`a[href="${source}docs/PRIVACY-AND-SAFETY.md"]`));
    } finally {
      window.close();
    }
  });
}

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
  test(page + " links to the version DOI, citation metadata, ORCID and the comparison protocol", async () => {
    await downloadPage(page, [], "MacIntel", (document) => {
      const links = [...document.querySelectorAll("#cite a")].map((link) => new URL(link.href));
      assert.ok(links.some((url) => url.href === source + "CITATION.cff"));
      assert.ok(links.some((url) => url.href === "https://orcid.org/0009-0008-8239-8011"));
      assert.ok(links.some((url) => url.href === "https://doi.org/10.5281/zenodo.25901989"));
      assert.ok(links.some((link) => link.origin + link.pathname === source + "docs/REPEAT-FIELD-GUIDE.md"));
      assert.match(document.querySelector("#sign-note").textContent, /Code signing policy/);
    });
  });

  test(page + " links to verification for unsigned Windows downloads", async () => {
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

for (const page of ["index.html", "es/index.html"]) {
  test(page + " offers the Quick protocol and public pilot without requiring a download", () => {
    const { window } = new JSDOM(read(page));
    try {
      const { document } = window;
      assert.equal(document.getElementById("primary-download").getAttribute("href"), "#download");
      assert.ok(document.querySelector('.mast a[href="#how"]'));
      const guide = document.querySelector("#how");
      assert.match(guide.textContent, /Quick/);
      assert.match(guide.textContent, /4[.,]646/);
      assert.match(guide.textContent, /Repeat this test|Repetir esta prueba/);
      assert.match(guide.textContent, /parallel slots|cupos en paralelo/);
      assert.match(guide.textContent, /thinking|razonamiento/);
      const pilot = document.getElementById("pilot");
      assert.ok(pilot.querySelector('a[href="blog/llama-cpp-update/"]'));
      assert.ok(pilot.querySelector('a[download][href="blog/anvil-0-15-0/comparison.md"]'));
      assert.ok(pilot.querySelector('[data-pilot-until] a[href="https://github.com/LucianoAdonis/anvil/issues/new?template=benchmark-pilot.yml"]'));
    } finally {
      window.close();
    }
  });

  test(page + " closes enrollment at UTC expiry but leaves private instructions available", () => {
    for (const [date, closed] of [["2027-01-28T23:59:59Z", false], ["2027-01-29T00:00:00Z", true]]) {
      const { window } = new JSDOM(read(page), { runScripts: "outside-only" });
      try {
        window.Date = class extends Date {
          constructor(...args) { super(...(args.length ? args : [date])); }
        };
        window.matchMedia = () => ({ matches: true });
        window.fetch = async () => ({ ok: false, status: 503 });
        window.eval(read("script.js"));
        const pilot = window.document.getElementById("pilot");
        assert.equal(pilot.querySelector("[data-pilot-until]").hidden, closed);
        assert.equal(pilot.querySelector("#pilot-closed").hidden, !closed);
        assert.equal(pilot.querySelector("[download]").closest("[hidden]"), null);
      } finally {
        window.close();
      }
    }
  });
}

test("the shared download page never sends a desktop installer to iPadOS", () => {
  const { window } = new JSDOM(read("download/index.html"), { runScripts: "outside-only" });
  try {
    Object.defineProperties(window.navigator, { platform: { value: "MacIntel" }, maxTouchPoints: { value: 5 } });
    window.fetch = () => assert.fail("a tablet should not start a download");
    window.eval(read("download/go.js"));
    assert.match(window.document.getElementById("status").textContent, /Pick one below/);
  } finally {
    window.close();
  }
});

// Use the reports exported by Anvil as the source of truth for both translations.
for (const lang of ["en", "es"]) {
  test(lang + " shows both guided sequences on the same scale and keeps their verdicts separate", () => {
    const prefix = lang === "es" ? "es/" : "";
    const post = new JSDOM(read(prefix + "blog/anvil-0-15-0/index.html"));
    const home = new JSDOM(read(prefix + "index.html"));
    try {
      const article = post.window.document;
      const landing = home.window.document.querySelector(".readout");
      assert.ok(landing.querySelector('a[href="blog/anvil-0-15-0/"]'));
      for (const name of ["first", "repeat"]) {
        const path = "docs/releases/0.15.0/" + name + ".md";
        const report = readFileSync(new URL("../" + path, import.meta.url), "utf8");
        const rows = report.split("\n").filter((line) => /^\| [AB][12] \| b/.test(line));
        assert.equal(rows.length, 4);
        assert.ok(article.querySelector(`a[href="${source + path}"]`));
        const chart = article.querySelector("." + name + "-series");
        const bars = chart.querySelectorAll(".bars li");
        assert.equal(bars.length, rows.length);
        assert.match(chart.querySelector("figcaption").textContent, name === "first" ? /Inconclusive|Inconcluso/ : /Within noise|Dentro del ruido/);
        rows.forEach((row, i) => {
          const [, step, build, , , , n, median, , validity] = row.split("|").map((s) => s.trim());
          const label = bars[i].querySelector(".bar-label").textContent;
          assert.equal(n, "5");
          assert.ok(label.startsWith(step + " · " + build.split("-")[0]));
          assert.equal(/noisy|con ruido/.test(label), validity === "Noisy");
          const shown = bars[i].querySelector(".bar-value").textContent.replace(/\D/g, "");
          assert.equal(Number(shown), Math.round(Number(median)));
          const width = parseFloat(bars[i].querySelector(".bar-fill").style.width);
          assert.ok(Math.abs(width - Number(median) / 100) <= 0.051);
          if (name === "repeat") {
            assert.equal((landing.querySelectorAll("meter")[i].value * 1000).toFixed(1), median);
            assert.equal(landing.querySelectorAll(".timings b")[i].textContent.replace(",", "."), (Number(median) / 1000).toFixed(2) + " s");
          }
        });
      }
    } finally {
      post.window.close();
      home.window.close();
    }
  });
}

test("v0.15.1 shows the same 18 labeled offline symbols in both languages", () => {
  const base = "blog/anvil-0-15-1/";
  const sprite = new JSDOM(read(base + "families.svg"), { contentType: "image/svg+xml" });
  try {
    const svg = sprite.window.document;
    const families = [...svg.querySelectorAll("symbol")].map((symbol) => symbol.id);
    assert.equal(families.length, 18);
    assert.equal(new Set(families).size, 18);
    assert.equal(svg.querySelector("script, image, use, foreignObject, [href]"), null);
    for (const prefix of ["", "es/"]) {
      const page = new JSDOM(read(prefix + base + "index.html"));
      try {
        const document = page.window.document;
        const rows = [...document.querySelectorAll(".family-key li")];
        assert.deepEqual(rows.map((li) => li.textContent.trim().toLowerCase()), families);
        rows.forEach((li, i) => assert.equal(li.querySelector("use").getAttribute("href"),
          "/" + base + "families.svg#" + families[i]));
        const icons = [...document.querySelectorAll(".windows-icons img")];
        assert.deepEqual(icons.map((img) => img.getAttribute("src")),
          ["0.15.0", "0.15.1"].map((v) => "/" + base + "windows-" + v + ".png"));
        for (const img of icons) {
          assert.ok(img.alt);
          assert.ok(readFileSync(new URL("../site" + img.getAttribute("src"), import.meta.url)).length);
        }
      } finally {
        page.window.close();
      }
    }
  } finally {
    sprite.window.close();
  }
});
