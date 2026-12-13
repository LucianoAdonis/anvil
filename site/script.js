// Anvil landing page behaviour. Everything here is an enhancement: without JavaScript the page shows
// every tour panel stacked, the nav links are reachable through the sections, and every download
// link is a direct file link (releases/latest/download/<fixed name>, see site/download/go.js).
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

  }

  // ---- Product tour: a carousel. Tabs are its pagination (WAI-ARIA tabs, arrow keys move between
  // them); it advances on its own every few seconds while it is on screen, and pauses on hover, on
  // keyboard focus, when the tab is hidden, or for good with the pause button. Swipe on touch. ----
  var tour = document.getElementById("tour-carousel");
  var tabs = Array.prototype.slice.call(document.querySelectorAll('.tabs [role="tab"]'));
  var tablist = tour && tour.querySelector('[role="tablist"]');
  var stage = document.getElementById("tour-stage");
  var playBtn = document.getElementById("tour-play");
  var current = 0;
  var SLIDE_MS = 7000;
  var userPaused = reduceMotion.matches; // no autoplay for people who asked for less motion
  var hover = false, focusIn = false, onScreen = false;

  function panelOf(i) { return document.getElementById(tabs[i].getAttribute("aria-controls")); }
  function finishAll() { tabs.forEach(function (t, i) { var p = panelOf(i); if (p.getAnimations) p.getAnimations({ subtree: true }).forEach(function (a) { a.finish(); }); }); }

  function syncPlay() {
    if (!tour) return;
    tour.classList.toggle("playing", !userPaused);
    tour.classList.toggle("paused", userPaused || hover || focusIn || !onScreen || document.hidden);
    playBtn.setAttribute("aria-pressed", String(userPaused));
    playBtn.setAttribute("aria-label", userPaused ? "Play the tour" : "Pause the tour");
  }

  function keepTabVisible(tab) {
    var left = tab.offsetLeft - (tablist.clientWidth - tab.offsetWidth) / 2;
    tablist.scrollTo({ left: Math.max(0, left), behavior: reduceMotion.matches ? "auto" : "smooth" });
  }

  function go(next, focus) {
    if (!tabs.length) return;
    next = (next + tabs.length) % tabs.length;
    if (next === current) { if (focus) tabs[next].focus(); return; }
    finishAll();
    var dir = next > current ? 1 : -1;
    if (Math.abs(next - current) === tabs.length - 1) dir = -dir; // wrapping round feels like moving on
    var out = panelOf(current), inn = panelOf(next);
    tabs.forEach(function (t, i) { var on = i === next; t.setAttribute("aria-selected", String(on)); t.tabIndex = on ? 0 : -1; });
    current = next;
    inn.hidden = false;
    if (focus) tabs[next].focus();
    keepTabVisible(tabs[next]);
    if (reduceMotion.matches || !inn.animate) { out.hidden = true; return; }

    var ease = "cubic-bezier(0.16, 1, 0.3, 1)";
    out.style.zIndex = "0"; inn.style.zIndex = "1";
    out.animate([{ opacity: 1, transform: "none", filter: "blur(0)" }, { opacity: 0, transform: "translateX(" + (-dir * 32) + "px)", filter: "blur(6px)" }],
      { duration: 320, easing: "ease-in", fill: "forwards" }).onfinish = function () {
        out.hidden = true; out.style.zIndex = ""; out.getAnimations().forEach(function (a) { a.cancel(); });
      };
    var copy = inn.querySelector(".panel-copy"), shot = inn.querySelector(".window");
    var from = dir > 0 ? "inset(0 0 0 100% round 16px)" : "inset(0 100% 0 0 round 16px)";
    shot.animate([{ clipPath: from, transform: "scale(1.03)", filter: "brightness(1.25)" }, { clipPath: "inset(0 0 0 0 round 16px)", transform: "none", filter: "brightness(1)" }],
      { duration: 760, delay: 120, easing: ease, fill: "backwards" });
    copy.animate([{ opacity: 0, transform: "translateX(" + (dir * 28) + "px)" }, { opacity: 1, transform: "none" }],
      { duration: 620, delay: 180, easing: ease, fill: "backwards" });
  }

  if (tour && tabs.length) {
    tour.style.setProperty("--slide-ms", SLIDE_MS + "ms");
    tabs.forEach(function (t, i) {
      t.addEventListener("click", function () { go(i, false); });
      t.addEventListener("keydown", function (e) {
        var j = e.key === "ArrowRight" ? current + 1 : e.key === "ArrowLeft" ? current - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : null;
        if (j === null) return;
        e.preventDefault();
        go(j, true);
      });
    });
    tour.querySelectorAll("[data-step]").forEach(function (b) {
      b.addEventListener("click", function () { go(current + Number(b.dataset.step), false); });
    });
    playBtn.addEventListener("click", function () { userPaused = !userPaused; syncPlay(); });
    // The active tab's bar fills over SLIDE_MS; when it is full, move on.
    tablist.addEventListener("animationend", function (e) { if (e.animationName === "fill" && !userPaused) go(current + 1, false); });
    stage.addEventListener("pointerenter", function (e) { if (e.pointerType === "mouse") { hover = true; syncPlay(); } });
    stage.addEventListener("pointerleave", function (e) { if (e.pointerType === "mouse") { hover = false; syncPlay(); } });
    tour.addEventListener("focusin", function (e) { if (e.target.matches(":focus-visible")) { focusIn = true; syncPlay(); } });
    tour.addEventListener("focusout", function (e) { if (!tour.contains(e.relatedTarget)) { focusIn = false; syncPlay(); } });
    document.addEventListener("visibilitychange", syncPlay);
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(function (en) { onScreen = en[0].isIntersecting; syncPlay(); }, { threshold: 0.4 }).observe(stage);
    } else { onScreen = true; }
    // Swipe: a mostly horizontal touch drag of 48px or more changes the slide.
    var sx = null, sy = 0;
    stage.addEventListener("pointerdown", function (e) { if (e.pointerType !== "mouse") { sx = e.clientX; sy = e.clientY; } });
    stage.addEventListener("pointerup", function (e) {
      if (sx === null) return;
      var dx = e.clientX - sx, dy = e.clientY - sy; sx = null;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) go(current + (dx < 0 ? 1 : -1), false);
    });
    stage.addEventListener("pointercancel", function () { sx = null; });
    syncPlay();
  }

  // ---- Documentation popup: a native <dialog>. Without JavaScript the links go to the docs folder. ----
  var docs = document.getElementById("docs");
  var reviewed = document.getElementById("docs-reviewed");
  if (reviewed) {
    var rd = new Date(reviewed.getAttribute("datetime") + "T12:00:00");
    if (!isNaN(rd)) reviewed.textContent = rd.toLocaleDateString("en-GB", { year: "numeric", month: "long", day: "numeric" });
  }
  function openDocs() {
    if (!docs || typeof docs.showModal !== "function") return false;
    if (!docs.open) { docs.classList.remove("closing"); docs.showModal(); root.classList.add("docs-open"); }
    return true;
  }
  function closeDocs() {
    if (!docs.open || docs.classList.contains("closing")) return;
    if (reduceMotion.matches) { docs.close(); return; }
    docs.classList.add("closing");
    setTimeout(function () { docs.classList.remove("closing"); docs.close(); }, 180);
  }
  if (docs) {
    document.querySelectorAll("[data-open-docs]").forEach(function (a) {
      a.addEventListener("click", function (e) { if (openDocs()) { e.preventDefault(); setMenu(false); } });
    });
    docs.querySelectorAll("[data-close-docs]").forEach(function (b) { b.addEventListener("click", closeDocs); });
    docs.addEventListener("cancel", function (e) { e.preventDefault(); closeDocs(); });
    docs.addEventListener("click", function (e) { if (e.target === docs) closeDocs(); });
    docs.addEventListener("close", function () {
      root.classList.remove("docs-open");
      if (location.hash === "#docs") history.replaceState(null, "", location.pathname + location.search);
    });
    // Old links to the docs section (#docs) open the popup.
    if (location.hash === "#docs") openDocs();
    window.addEventListener("hashchange", function () { if (location.hash === "#docs") openDocs(); });
  }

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
    "windows-setup": function (n) { return /[_-]x64-setup\.exe$/i.test(n); },
    "windows-msi": function (n) { return /\.msi$/i.test(n); },
    "windows-cli": function (n) { return /^anvil-cli-windows.*\.exe$/i.test(n); },
    "mac-dmg": function (n) { return /\.dmg$/i.test(n); },
    "mac-cli": function (n) { return /^anvil-cli-macos/i.test(n); },
  };

  var os = detectOS();
  // Phones and tablets (iPadOS reports a Mac, but has touch): Anvil is a desktop app, so the hero
  // offers to send the link to a computer instead of handing over an installer the phone can't run.
  var ua = navigator.userAgent || "";
  var handheld = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (os === "macos" && navigator.maxTouchPoints > 1);
  if (handheld) os = "other";
  var winFile = "Anvil-windows-x64-setup.exe";
  var signed = root.getAttribute("data-windows-signing") === "signpath";
  var nextBox = document.getElementById("dl-next");
  var note = document.getElementById("primary-note");
  function say(html) { if (!nextBox) return; nextBox.innerHTML = html; nextBox.hidden = false; }
  // What happens after the click: the download has started, and what the first launch will ask.
  function afterDownload(kind) {
    if (kind === "windows") {
      say("<strong>Your download has started.</strong> Run <code>" + winFile + "</code> when it finishes." +
        (signed ? "" : " The installer isn't code-signed yet, so Windows may say it protected your PC: choose <strong>More info</strong>, then <strong>Run anyway</strong>."));
    } else if (kind === "macos") {
      say("<strong>Your download has started.</strong> Open the disk image and drag Anvil into Applications. It is signed and notarized by Apple, so it opens like any other app.");
    }
  }
  var card = document.querySelector('.dl-card[data-os="' + os + '"]');
  if (card) card.classList.add("current");
  var primary = document.getElementById("primary-download");
  var primaryLabel = primary.querySelector("span") || primary;
  // The hero button downloads this system's installer straight away (no stop at /download/):
  // the plain-name file of the latest release, replaced below by the exact file when the API
  // answers.
  var STABLE = "https://github.com/" + REPO + "/releases/latest/download/";
  var SHORT = "https://anvil.neorgon.com/download/";
  if (os === "windows") {
    primaryLabel.textContent = "Download for Windows";
    primary.href = STABLE + "Anvil-windows-x64-setup.exe";
  } else if (os === "macos") {
    primaryLabel.textContent = "Download for macOS";
    primary.href = STABLE + "Anvil-macos-universal.dmg";
  } else if (handheld) {
    primaryLabel.textContent = "Send the link to your computer";
    var icon = primary.querySelector("svg path");
    if (icon) icon.setAttribute("d", "M12 15V4M8 8l4-4 4 4M5 13v7h14v-7");
    if (note) note.textContent = "Anvil is a desktop app for Windows 10 and 11 and macOS 11 or later. Free and open source (MIT).";
    primary.addEventListener("click", function (e) {
      e.preventDefault();
      var shared = navigator.share
        ? navigator.share({ title: "Anvil", text: "Anvil, a free desktop app for running local AI models", url: SHORT })
        : Promise.reject();
      shared.catch(function (err) {
        if (err && err.name === "AbortError") return; // they closed the share sheet
        var copied = navigator.clipboard ? navigator.clipboard.writeText(SHORT) : Promise.reject();
        copied.then(function () {
          say("<strong>Link copied.</strong> Open <code>anvil.neorgon.com/download</code> on your Windows PC or Mac and the right installer starts.");
        }, function () {
          say("Open <code>anvil.neorgon.com/download</code> on your Windows PC or Mac and the right installer starts.");
        });
      });
    });
  }
  if (os === "windows" || os === "macos") {
    primary.addEventListener("click", function () { afterDownload(os); });
  }

  // The latest stable release, the same one releases/latest/download/ serves. Release
  // candidates and betas (tags with a hyphen, published as prereleases) are never offered here.
  fetch("https://api.github.com/repos/" + REPO + "/releases/latest", { headers: { Accept: "application/vnd.github+json" } })
    .then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); })
    .then(function (rel) {
      if (!rel || rel.draft || rel.prerelease) return;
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
      if (best) {
        primary.href = best.browser_download_url;
        if (os === "windows") winFile = best.name;
        if (note) note.textContent = rel.tag_name + ", " + size(best.size) + ". Free and open source (MIT). Windows 10 and 11, and macOS 11 or later.";
      }
      var date = rel.published_at ? new Date(rel.published_at).toLocaleDateString() : "";
      document.getElementById("release-line").textContent =
        "Latest release: " + rel.tag_name + (date ? ", published " + date : "") + ". Release notes are on GitHub.";
    })
    .catch(function () { /* keep the fixed-name direct links from the HTML */ });
})();
