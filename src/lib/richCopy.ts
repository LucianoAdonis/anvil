// A reply on the clipboard, for where people paste it. Email and documents take the HTML and get
// real headings, lists and tables; plain boxes (a messenger, a search field) take the text, which
// reads well without Markdown marks. Both are made from the reply as it is shown, and only from
// the tags listed here: no classes, colours or buttons of Anvil's go along.

export interface RichCopy { html: string; text: string }

const PLAIN_TAGS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "li", "blockquote", "strong", "em", "del", "code", "pre", "thead", "tbody", "tr", "sup", "sub"]);
const DROP = "button, svg, .md-code-head";
const BLOCKS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "blockquote", "pre", "table", "hr"]);
const LINK = /^(https?|mailto):/i;

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const tagOf = (el: Element) => el.tagName.toLowerCase();
const isElement = (n: Node): n is Element => n.nodeType === 1;
const isBox = (el: Element) => tagOf(el) === "input" && el.getAttribute("type") === "checkbox";
const tick = (el: Element) => ((el as HTMLInputElement).checked ? "☑" : "☐");

function html(node: Node): string {
  if (node.nodeType === 3) return escape(node.nodeValue ?? "");
  if (!isElement(node) || node.matches(DROP)) return "";
  if (isBox(node)) return tick(node);
  const tag = tagOf(node);
  const inner = Array.from(node.childNodes).map(html).join("");
  if (tag === "br" || tag === "hr") return `<${tag}>`;
  if (tag === "a") {
    const href = node.getAttribute("href") ?? "";
    return LINK.test(href) ? `<a href="${escape(href)}">${inner}</a>` : inner;
  }
  if (tag === "ol") {
    const start = Number(node.getAttribute("start"));
    return `<ol${start > 1 ? ` start="${start}"` : ""}>${inner}</ol>`;
  }
  // Without lines of its own a pasted table is a loose grid of words.
  if (tag === "table") return `<table border="1" cellpadding="6" style="border-collapse:collapse">${inner}</table>`;
  if (tag === "td" || tag === "th") {
    const align = /^(left|center|right)$/.exec((node as HTMLElement).style.textAlign || node.getAttribute("align") || "")?.[0];
    return `<${tag}${align ? ` align="${align}"` : ""}>${inner}</${tag}>`;
  }
  return PLAIN_TAGS.has(tag) ? `<${tag}>${inner}</${tag}>` : inner;
}

const indent = (s: string, first: string, rest: string) => s.split("\n").map((l, i) => (i === 0 ? first : l && rest) + l).join("\n");

/** Words in a line: line breaks in the source are spaces, as on screen. */
function inline(node: Node): string {
  if (node.nodeType === 3) return (node.nodeValue ?? "").replace(/\s+/g, " ");
  if (!isElement(node) || node.matches(DROP)) return "";
  if (isBox(node)) return tick(node);
  const tag = tagOf(node);
  if (tag === "br") return "\n";
  const inner = Array.from(node.childNodes).map(inline).join("");
  const href = tag === "a" ? node.getAttribute("href") ?? "" : "";
  // The address too, unless it is what the link says.
  return LINK.test(href) && !href.includes(inner.trim().replace(/\/$/, "")) ? `${inner} (${href})` : inner;
}

/** The blocks inside an element, as text; loose words between them are a block of their own. */
function blocks(el: Element): { text: string; list: boolean }[] {
  const out: { text: string; list: boolean }[] = [];
  let line = "";
  const flush = () => { if (line.trim()) out.push({ text: line.trim().replace(/ *\n */g, "\n"), list: false }); line = ""; };
  for (const n of Array.from(el.childNodes)) {
    const wraps = isElement(n) && tagOf(n) === "div" && !n.matches(DROP);
    if (wraps) { flush(); out.push(...blocks(n)); continue; }
    if (!isElement(n) || !BLOCKS.has(tagOf(n))) { line += inline(n); continue; }
    flush();
    const tag = tagOf(n);
    if (tag === "pre") out.push({ text: (n.textContent ?? "").replace(/\n+$/, ""), list: false });
    else if (tag === "hr") out.push({ text: "---", list: false });
    else if (tag === "blockquote") out.push({ text: indent(join(blocks(n)), "> ", "> "), list: false });
    else if (tag === "table") {
      const rows = Array.from(n.querySelectorAll("tr")).map((r) => Array.from(r.children).map((c) => inline(c).trim().replace(/\n/g, " ")).join("\t"));
      out.push({ text: rows.join("\n"), list: false });
    } else if (tag === "ul" || tag === "ol") {
      let count = Number(n.getAttribute("start")) || 1;
      const items = Array.from(n.children).filter((c) => tagOf(c) === "li").map((li) => {
        const mark = tag === "ol" ? `${count++}. ` : "- ";
        return indent(join(blocks(li), true), mark, " ".repeat(mark.length));
      });
      out.push({ text: items.join("\n"), list: true });
    } else out.push(...blocks(n));
  }
  flush();
  return out;
}

/** Blocks have an empty line between them, but a list inside an item stays right under it. */
function join(parts: { text: string; list: boolean }[], item = false): string {
  return parts.map((p, i) => (i === 0 ? "" : item && p.list ? "\n" : "\n\n") + p.text).join("");
}

/** The rendered Markdown inside `root` (every bubble of a reply), or null when there is none. */
export function richCopy(root: Element | null): RichCopy | null {
  const parts = Array.from(root?.querySelectorAll(".md") ?? []);
  if (parts.length === 0) return null;
  const inner = (el: Element) => Array.from(el.childNodes).map(html).join("");
  return { html: parts.map(inner).join("\n").trim(), text: join(parts.flatMap(blocks)) };
}

/** Puts both on the clipboard, or the text alone where a window cannot write HTML. */
export async function writeRich({ html, text }: RichCopy): Promise<void> {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([text], { type: "text/plain" }),
      })]);
      return;
    } catch { /* The text alone, below. */ }
  }
  await navigator.clipboard.writeText(text);
}
