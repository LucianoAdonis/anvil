// Blog page behaviour: the same theme toggle and narrow-screen menu as the simulator page.
// Imported relative to this file, so it works from /blog/, /blog/<post>/ and /es/blog/<post>/.
import { initChrome } from "../simulator/chrome.js";

initChrome();

// The EN/ES switch remembers the choice, so the landing page doesn't send a Spanish browser back.
document.querySelectorAll("a.lang[hreflang]").forEach((a) => {
  a.addEventListener("click", () => {
    try { localStorage.setItem("anvil-lang", a.getAttribute("hreflang")); } catch { /* private window */ }
  });
});
