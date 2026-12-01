// Anvil landing page behaviour. Everything here is an enhancement: without JavaScript the page shows
// every tour panel stacked, the nav links are reachable through the sections, and every download
// link points at the releases page.
(function () {
  var REPO = "LucianoAdonis/anvil";
  var root = document.documentElement;
  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  var darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

  // ---- Theme: system by default, the toggle stores an explicit choice. ----
  function effectiveTheme() {
    return root.dataset.theme || (darkQuery.matches ? "dark" : "light");
  }
  // Screenshots come in light and dark. <picture> handles the system theme without JS; when the
  // visitor overrides it, point both the <source> and the <img> at the chosen variant.
  function syncShots() {
    var t = effectiveTheme();
    document.querySelectorAll("img.shot[data-shot]").forEach(function (img) {
      var file = "screenshots/" + img.dataset.shot + "-" + t + ".png";
      var src = img.parentElement && img.parentElement.querySelector("source");
      if (src) src.srcset = file;
      if (img.getAttribute("src") !== file) img.setAttribute("src", file);
    });
  }
  var toggle = document.getElementById("theme-toggle");
  if (toggle) {
    toggle.addEventListener("click", function () {
      var next = effectiveTheme() === "dark" ? "light" : "dark";
      root.dataset.theme = next;
      try { localStorage.setItem("anvil-theme", next); } catch (e) {}
      syncShots();
    });
  }
  darkQuery.addEventListener && darkQuery.addEventListener("change", function () { if (!root.dataset.theme) syncShots(); });
  if (root.dataset.theme) syncShots();

  // ---- Nav: shadow once scrolled, a menu on narrow screens, the current section highlighted. ----
  var nav = document.getElementById("nav");
  var menuBtn = document.getElementById("menu-btn");
  function onScroll() { nav.classList.toggle("scrolled", window.scrollY > 8); }
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();
  function setMenu(open) {
    nav.classList.toggle("open", open);
    menuBtn.setAttribute("aria-expanded", String(open));
    menuBtn.setAttribute("aria-label", open ? "Close menu" : "Open menu");
  }
  menuBtn.addEventListener("click", function () { setMenu(!nav.classList.contains("open")); });
  document.querySelectorAll(".nav-links a").forEach(function (a) { a.addEventListener("click", function () { setMenu(false); }); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && nav.classList.contains("open")) { setMenu(false); menuBtn.focus(); } });
  document.addEventListener("click", function (e) { if (nav.classList.contains("open") && !nav.contains(e.target)) setMenu(false); });
  window.matchMedia("(min-width: 961px)").addEventListener("change", function (m) { if (m.matches) setMenu(false); });

  if ("IntersectionObserver" in window) {
    var links = {};
    document.querySelectorAll('.nav-links a[href^="#"]').forEach(function (a) { links[a.getAttribute("href").slice(1)] = a; });
    var spy = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        var a = links[en.target.id];
        if (!a) return;
        if (en.isIntersecting) {
          Object.keys(links).forEach(function (k) { links[k].classList.remove("active"); });
          a.classList.add("active");
        }
      });
    }, { rootMargin: "-45% 0px -50% 0px" });
    Object.keys(links).forEach(function (id) { var s = document.getElementById(id); if (s) spy.observe(s); });

    // ---- Scroll reveal ----
    var reveal = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) { en.target.classList.add("in"); reveal.unobserve(en.target); }
      });
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
    document.querySelectorAll(".reveal").forEach(function (el) {
      if (reduceMotion.matches) el.classList.add("in"); else reveal.observe(el);
    });
  } else {
    document.querySelectorAll(".reveal").forEach(function (el) { el.classList.add("in"); });
  }

  // ---- Product tour tabs (WAI-ARIA tabs pattern, arrow keys move between tabs). ----
  var tabs = Array.prototype.slice.call(document.querySelectorAll('.tabs [role="tab"]'));
  function select(tab, focus) {
    tabs.forEach(function (t) {
      var on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      var panel = document.getElementById(t.getAttribute("aria-controls"));
      if (!panel) return;
      if (on) {
        panel.hidden = false;
        panel.classList.remove("enter");
        void panel.offsetWidth; // restart the entrance animation
        panel.classList.add("enter");
      } else {
        panel.hidden = true;
      }
    });
    if (focus) tab.focus();
    tab.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reduceMotion.matches ? "auto" : "smooth" });
  }
  tabs.forEach(function (t, i) {
    t.addEventListener("click", function () { select(t, false); });
    t.addEventListener("keydown", function (e) {
      var j = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : null;
      if (j === null) return;
      e.preventDefault();
      select(tabs[(j + tabs.length) % tabs.length], true);
    });
  });

  // ---- Downloads: fill the links from the latest GitHub release and highlight this platform. ----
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
  var primaryLabel = primary.querySelector("span") || primary;
  if (os === "windows") primaryLabel.textContent = "Download for Windows";
  else if (os === "macos") primaryLabel.textContent = "Download for macOS";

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
