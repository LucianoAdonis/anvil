import { api } from "./api";

// A background Mac relaunch can mount React and check for updates while
// WebKit defers its very first frame. Never take focus back on a later blur.
export function watchFirstFrame() {
  if (!/Mac/.test(navigator.platform) || !document.hidden || document.hasFocus()) return;

  const timer = window.setTimeout(() => {
    stop();
    if (document.hidden && !document.hasFocus()) {
      void api.recoverStartupWindow().catch(() => { /* best effort */ });
    }
  }, 500);
  const frame = requestAnimationFrame(stop);
  document.addEventListener("visibilitychange", stop);
  window.addEventListener("focus", stop);
  function stop() {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    document.removeEventListener("visibilitychange", stop);
    window.removeEventListener("focus", stop);
  }
}
