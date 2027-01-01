// Short download links: anvil.neorgon.org/download/ (picks Windows or macOS from the browser),
// /download/windows/ and /download/macos/. GitHub Pages cannot send server redirects, so each page
// sends the browser straight to the installer file.
//
// From v0.5.0 the release workflow renames the installers to fixed names (the "Plain download
// names" step in .github/workflows/release.yml), so
// github.com/<repo>/releases/latest/download/<fixed name> is always the newest installer and needs
// no API call. The GitHub API is asked first only so older releases with versioned names still
// work; when it is slow, rate-limited or blocked, the fixed-name link is used.
(function () {
  if (window.anvilMoving) return;
  var REPO = "LucianoAdonis/anvil";
  var STABLE = "https://github.com/" + REPO + "/releases/latest/download/";
  var TARGETS = {
    windows: { file: "Anvil-windows-x64-setup.exe", match: /_x64-setup\.exe$/i, label: "Windows installer" },
    macos: { file: "Anvil-macos-universal.dmg", match: /_universal\.dmg$/i, label: "macOS disk image" },
  };

  function detectOS() {
    var p = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || navigator.userAgent;
    p = String(p).toLowerCase();
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
        (p.includes("mac") && navigator.maxTouchPoints > 1)) return null;
    if (p.indexOf("win") !== -1) return "windows";
    if (p.indexOf("mac") !== -1) return "macos";
    return null;
  }

  var want = document.documentElement.getAttribute("data-target");
  if (want === "auto") want = detectOS();
  var target = TARGETS[want];
  var status = document.getElementById("status");
  var manual = document.getElementById("manual");
  if (!target) {
    // Linux, phones and anything else: no installer yet, so show the choices.
    status.textContent = "Anvil has installers for Windows and macOS. Pick one below.";
    return;
  }
  status.textContent = "Your " + target.label + " download is starting.";

  var done = false;
  function go(url) {
    if (done) return;
    done = true;
    if (manual) manual.href = url;
    location.replace(url);
  }
  var fallback = setTimeout(function () { go(STABLE + target.file); }, 2500);
  fetch("https://api.github.com/repos/" + REPO + "/releases/latest", { headers: { Accept: "application/vnd.github+json" } })
    .then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); })
    .then(function (rel) {
      // Same choice as the home page and releases/latest/download/: the latest stable release,
      // never a release candidate or beta.
      var asset = rel && !rel.draft && !rel.prerelease && (rel.assets || []).find(function (x) { return x.name === target.file || target.match.test(x.name); });
      clearTimeout(fallback);
      go(asset ? asset.browser_download_url : STABLE + target.file);
    })
    .catch(function () { clearTimeout(fallback); go(STABLE + target.file); });
})();
