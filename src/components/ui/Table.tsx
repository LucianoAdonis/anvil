import { useLayoutEffect, useRef, type ReactNode } from "react";
import { t } from "../../lib/i18n";

/** Keep wide tables usable with hidden system scrollbars. Only a frame with
 * actual overflow gets a tab stop. Arrow keys retain native scrolling. */
export function TableWrap({ children, maxHeight }: { children: ReactNode; maxHeight?: number }) {
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const table = el.querySelector("table");
    const updateEdges = () => {
      el.classList.toggle("more-left", el.scrollLeft > 1);
      el.classList.toggle("more-right", el.scrollWidth - el.clientWidth - el.scrollLeft > 1);
    };
    const measure = () => {
      const wide = el.scrollWidth > el.clientWidth + 1;
      if (wide || el.scrollHeight > el.clientHeight + 1) {
        el.tabIndex = 0;
        el.setAttribute("role", "group");
        const name = table?.getAttribute("aria-label") || table?.caption?.textContent || "Table";
        el.setAttribute("aria-label", name + (wide ? t(". Scroll horizontally with the left and right arrow keys.") : t(". Scroll with the up and down arrow keys.")));
      } else {
        el.removeAttribute("tabindex");
        el.removeAttribute("role");
        el.removeAttribute("aria-label");
      }
      updateEdges();
    };
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    if (table) observer?.observe(table);
    el.addEventListener("scroll", updateEdges, { passive: true });
    measure();
    return () => {
      observer?.disconnect();
      el.removeEventListener("scroll", updateEdges);
    };
  }, [children, maxHeight]);
  return (
    <div ref={frame} className="table-wrap" style={maxHeight ? { maxHeight } : undefined}>
      {children}
    </div>
  );
}
