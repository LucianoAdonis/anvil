// Fills the download links from the latest GitHub release and highlights the visitor's platform.
// Without JavaScript, or if GitHub's API is unavailable, every link still points at the releases page.
(function () {
  var REPO = "LucianoAdonis/anvil";

  function detectOS() {
    var p = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || navigator.userAgent;
    p = String(p).toLowerCase();
    if (p.indexOf("win") !== -1) return "windows";
    if (p.indexOf("mac") !== -1) return "macos";
    return "other";
  }

  function size(bytes) {
    return (bytes / 1e6).toFixed(0) + " MB";
  }

  var MATCH = {
    "windows-setup": function (n) { return /_x64-setup\.exe$/i.test(n); },
    "windows-msi": function (n) { return /\.msi$/i.test(n); },
    "windows-cli": function (n) { return /^anvil-cli-windows.*\.exe$/i.test(n); },
    "mac-dmg": function (n) { return /\.dmg$/i.test(n); },
    "mac-cli": function (n) { return /^anvil-cli-macos/i.test(n); },
  };

  var os = detectOS();
  var card = document.querySelector('.dl-card[data-os="' + os + '"]');
  if (card) card.classList.add("current");
  var primary = document.getElementById("primary-download");
  if (os === "windows") primary.textContent = "Download for Windows";
  else if (os === "macos") primary.textContent = "Download for macOS";

  // Newest published release, preview releases included (GitHub's /latest skips those).
  fetch("https://api.github.com/repos/" + REPO + "/releases?per_page=10", { headers: { Accept: "application/vnd.github+json" } })
    .then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); })
    .then(function (list) {
      var rel = (list || []).find(function (x) { return !x.draft; });
      if (!rel) return;
      var assets = rel.assets || [];
      document.querySelectorAll("[data-asset]").forEach(function (a) {
        var found = assets.find(function (x) { return MATCH[a.dataset.asset](x.name); });
        if (found) {
          a.href = found.browser_download_url;
          a.title = found.name + " (" + size(found.size) + ")";
          a.textContent = a.textContent.replace(/\s*\(\d+ MB\)$/, "") + " (" + size(found.size) + ")";
        }
      });
      var key = os === "windows" ? "windows-setup" : os === "macos" ? "mac-dmg" : null;
      var best = key && assets.find(function (x) { return MATCH[key](x.name); });
      if (best) primary.href = best.browser_download_url;
      var date = rel.published_at ? new Date(rel.published_at).toLocaleDateString() : "";
      document.getElementById("release-line").textContent =
        (rel.prerelease ? "Latest preview release: " : "Latest release: ") + rel.tag_name + (date ? ", published " + date : "") + ". Release notes are on GitHub.";
    })
    .catch(function () { /* keep the releases-page links */ });
})();
