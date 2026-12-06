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

  // The screenshot falls onto the anvil (styles.css); when it lands it gives a little and throws sparks.
  function strike(el) {
    if (reduceMotion.matches) return;
    var done = false;
    el.addEventListener("transitionend", function onEnd(e) {
      if (e.propertyName !== "transform" || done) return;
      done = true; el.removeEventListener("transitionend", onEnd);
      el.classList.add("struck");
      forge.burst(el);
    });
  }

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

  // ---- The forge: embers drift up through the hero, and a shower of sparks flies off when the
  // screenshot lands. Canvas only; skipped entirely for reduced motion, paused while off screen. ----
  var forge = (function () {
    var canvas = document.getElementById("forge");
    var hero = document.querySelector(".hero");
    if (!canvas || !hero || !canvas.getContext || reduceMotion.matches) return { burst: function () {} };
    var ctx = canvas.getContext("2d");
    var w = 0, h = 0, dpr = 1, embers = [], sparks = [], raf = 0, visible = true, last = 0;
    var rgb = "255, 170, 70", dark = true;

    function readColors() {
      var cs = getComputedStyle(root);
      rgb = (cs.getPropertyValue("--spark") || rgb).trim();
      dark = effectiveTheme() === "dark";
    }
    function ember(fresh) {
      return {
        x: Math.random() * w,
        y: fresh ? h + Math.random() * 40 : Math.random() * h,
        r: 0.9 + Math.random() * 2.1,
        vy: 22 + Math.random() * 48,          // px per second, upward
        sway: 6 + Math.random() * 18, phase: Math.random() * 6.28, freq: 0.4 + Math.random() * 0.8,
        flicker: Math.random() * 6.28,
      };
    }
    function resize() {
      var r = hero.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = r.width; h = r.height;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var n = Math.min(72, Math.round(w / 20));
      while (embers.length < n) embers.push(ember(false));
      embers.length = n;
    }
    function frame(t) {
      raf = 0;
      if (!visible) return;
      var dt = Math.min(0.05, last ? (t - last) / 1000 : 0.016); last = t;
      ctx.clearRect(0, 0, w, h);
      ctx.globalCompositeOperation = dark ? "lighter" : "source-over";
      var k = dark ? 1 : 0.7;
      for (var i = 0; i < embers.length; i++) {
        var e = embers[i];
        e.y -= e.vy * dt; e.phase += e.freq * dt; e.flicker += dt * 9;
        if (e.y < -10) { embers[i] = ember(true); continue; }
        var x = e.x + Math.sin(e.phase) * e.sway;
        // Embers are brightest low down, near the heat, and fade out before they reach the headline.
        var life = Math.max(0, Math.min(1, (e.y / h - 0.04) / 0.3));
        var a = life * (0.7 + 0.3 * Math.sin(e.flicker)) * k;
        if (a <= 0.01) continue;
        ctx.beginPath();
        ctx.fillStyle = "rgba(" + rgb + "," + (a * 0.22).toFixed(3) + ")";
        ctx.arc(x, e.y, e.r * 3.6, 0, 6.283); ctx.fill();
        ctx.beginPath();
        ctx.fillStyle = "rgba(" + rgb + "," + a.toFixed(3) + ")";
        ctx.arc(x, e.y, e.r, 0, 6.283); ctx.fill();
      }
      // Sparks: short bright streaks with gravity and drag.
      ctx.lineCap = "round";
      for (var j = sparks.length - 1; j >= 0; j--) {
        var s = sparks[j];
        s.age += dt;
        if (s.age > s.life) { sparks.splice(j, 1); continue; }
        var px = s.x, py = s.y;
        s.vx *= 1 - 1.6 * dt; s.vy = s.vy * (1 - 1.6 * dt) + 900 * dt;
        s.x += s.vx * dt; s.y += s.vy * dt;
        var f = 1 - s.age / s.life;
        ctx.strokeStyle = "rgba(" + (f > 0.6 ? "255, 236, 180" : rgb) + "," + (f * k).toFixed(3) + ")";
        ctx.lineWidth = s.wd * (0.4 + f);
        ctx.beginPath(); ctx.moveTo(px - s.vx * 0.018, py - s.vy * 0.018); ctx.lineTo(s.x, s.y); ctx.stroke();
      }
      ctx.globalCompositeOperation = "source-over";
      schedule();
    }
    function schedule() { if (!raf && visible) raf = requestAnimationFrame(frame); }

    readColors(); resize();
    if (window.ResizeObserver) new ResizeObserver(resize).observe(hero); else window.addEventListener("resize", resize);
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(function (en) { visible = en[0].isIntersecting && !document.hidden; last = 0; schedule(); }).observe(hero);
    }
    document.addEventListener("visibilitychange", function () { visible = !document.hidden; last = 0; schedule(); });
    if (darkQuery.addEventListener) darkQuery.addEventListener("change", readColors);
    if (toggle) toggle.addEventListener("click", function () { setTimeout(readColors, 0); });
    schedule();

    return {
      // A strike along the top edge of el: sparks fan out sideways and up, then fall.
      burst: function (el) {
        var hr = hero.getBoundingClientRect(), r = el.getBoundingClientRect();
        var y = r.top - hr.top + 2, cx = r.left - hr.left + r.width / 2;
        var n = Math.min(90, Math.round(r.width / 11));
        for (var i = 0; i < n; i++) {
          var side = Math.random() < 0.5 ? -1 : 1;
          var x = cx + side * (r.width / 2) * Math.pow(Math.random(), 1.4) * 0.96;
          var ang = -Math.PI / 2 + side * (0.25 + Math.random() * 1.05);
          var sp = 260 + Math.random() * 520;
          sparks.push({ x: x, y: y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, age: 0, life: 0.5 + Math.random() * 0.7, wd: 0.8 + Math.random() * 1.3 });
        }
        schedule();
      },
    };
  })();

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
        if (en.isIntersecting && en.target.classList.contains("hero-shot")) strike(en.target);
      });
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
    document.querySelectorAll(".reveal").forEach(function (el) {
      if (reduceMotion.matches) el.classList.add("in"); else reveal.observe(el);
    });
  } else {
    document.querySelectorAll(".reveal").forEach(function (el) { el.classList.add("in"); });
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
  var card = document.querySelector('.dl-card[data-os="' + os + '"]');
  if (card) card.classList.add("current");
  var primary = document.getElementById("primary-download");
  var primaryLabel = primary.querySelector("span") || primary;
  // The hero button downloads this system's installer straight away (no stop at /download/):
  // the plain-name file of the latest release, replaced below by the exact file when the API
  // answers.
  var STABLE = "https://github.com/" + REPO + "/releases/latest/download/";
  if (os === "windows") {
    primaryLabel.textContent = "Download for Windows";
    primary.href = STABLE + "Anvil-windows-x64-setup.exe";
  } else if (os === "macos") {
    primaryLabel.textContent = "Download for macOS";
    primary.href = STABLE + "Anvil-macos-universal.dmg";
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
      if (best) primary.href = best.browser_download_url;
      var date = rel.published_at ? new Date(rel.published_at).toLocaleDateString() : "";
      document.getElementById("release-line").textContent =
        "Latest release: " + rel.tag_name + (date ? ", published " + date : "") + ". Release notes are on GitHub.";
    })
    .catch(function () { /* keep the fixed-name direct links from the HTML */ });
})();
