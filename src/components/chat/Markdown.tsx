// Replies rendered as Markdown (GitHub flavour: tables, task lists, strikethrough).
// Safe by construction: react-markdown never renders raw HTML (no rehype-raw), rehype-sanitize
// strips anything outside GitHub's allow-list, links open in the system browser, and images
// are never loaded (a remote image would be a request that leaves the PC).
import { memo, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize from "rehype-sanitize";
import rehypeHighlight from "rehype-highlight";
import { chatApi } from "../../lib/api";
import { t, useLang } from "../../lib/i18n";
import { Icon } from "../ui";
import { CopyButton } from "./CopyButton";

interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

function hastText(node: HastNode | undefined): string {
  if (!node) return "";
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(hastText).join("");
}

function codeLanguage(node: HastNode | undefined): string | null {
  const code = node?.children?.find((c) => c.tagName === "code");
  const cls = code?.properties?.className;
  const list = Array.isArray(cls) ? cls.map(String) : [];
  const lang = list.find((c) => c.startsWith("language-"));
  return lang ? lang.slice("language-".length) : null;
}

function CodeBlock({ node, children }: { node?: HastNode; children?: ReactNode }) {
  const lang = codeLanguage(node);
  return (
    <div className="md-code">
      <div className="md-code-head">
        <span className="md-lang">{lang ?? "text"}</span>
        <CopyButton text={hastText(node).replace(/\n$/, "")} label={t("Copy code")} />
      </div>
      <pre>{children}</pre>
    </div>
  );
}

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
}

/** Raw HTML in a reply is shown as the text it is, never dropped: without this `Vec<T>` read
 *  as `Vec` and `<thinking>` notes vanished (react-markdown skips html nodes). */
function remarkHtmlAsText() {
  const walk = (node: MdNode) => {
    if (node.type === "html") node.type = "text";
    node.children?.forEach(walk);
  };
  return (tree: MdNode) => walk(tree);
}

const components: Components = {
  pre: ({ node, children }) => <CodeBlock node={node as HastNode}>{children}</CodeBlock>,
  a: ({ href, children }) => (
    <a
      href={href}
      title={href}
      onClick={(e) => {
        e.preventDefault();
        if (href) void chatApi.openLink(href).catch(() => {});
      }}
    >
      {children}
      <Icon name="external" size={11} className="md-ext" />
    </a>
  ),
  // Never fetch images named in a reply; show what they point at instead.
  img: ({ alt, src }) => (
    <span className="md-img" title={typeof src === "string" ? src : undefined}>
      <Icon name="image" size={13} /> {t("{alt} (not loaded)", { alt: alt || t("image") })}
    </span>
  ),
  table: ({ children }) => (
    <div className="md-table">
      <table>{children}</table>
    </div>
  ),
};

/** A reply as Markdown. Memoized: a finished message does not re-render while another streams. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  useLang();
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkHtmlAsText]} rehypePlugins={[rehypeSanitize, [rehypeHighlight, { detect: false }]]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
});

export default Markdown;
