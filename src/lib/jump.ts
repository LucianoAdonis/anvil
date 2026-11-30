// Jump to a section of another page: the Dashboard says "open Engines at its versions"; the
// Engines page takes the anchor once it has rendered and scrolls to it.
let pending: { page: string; anchor: string } | null = null;

export function setJump(page: string, anchor: string) {
  pending = { page, anchor };
}

/** The anchor waiting for `page`, consumed on read. */
export function takeJump(page: string): string | null {
  if (!pending || pending.page !== page) return null;
  const a = pending.anchor;
  pending = null;
  return a;
}

/** Scroll to an element id once it exists (tries for about two seconds). */
export function scrollToAnchor(id: string) {
  let tries = 0;
  const tick = () => {
    const el = typeof document !== "undefined" ? document.getElementById(id) : null;
    if (el) {
      el.scrollIntoView?.({ behavior: "smooth", block: "start" });
      el.classList.add("jump-target");
      window.setTimeout(() => el.classList.remove("jump-target"), 1600);
    } else if (tries++ < 20) {
      window.setTimeout(tick, 100);
    }
  };
  tick();
}
