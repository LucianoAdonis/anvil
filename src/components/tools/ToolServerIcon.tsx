import EngineIcon, { tileRadius } from "../EngineIcon";
import { Icon, type IconName } from "../ui";

// The mark on a Tools catalog card. Three kinds, picked by server id:
// 1. The project's own logo from src/assets/tools/<server id>.svg|png, on the neutral light tile
//    the engine and integration logos use. Provenance and brand terms: docs/TOOL-LOGOS.md.
//    Deleting a file falls back to 2 or 3 with no code change.
// 2. A glyph for servers that are a function rather than a brand (Fetch, Filesystem, Time...).
// 3. A lettered monogram in the brand's colour for products whose brand terms ask for
//    permission before their logo is shown in another app (see the doc for each one).
const files = import.meta.glob("../../assets/tools/*.{svg,png}", { eager: true, query: "?url", import: "default" }) as Record<string, string>;

const LOGOS: Record<string, string> = {};
for (const [path, url] of Object.entries(files)) {
  LOGOS[path.split("/").pop()!.replace(/\.(svg|png)$/, "")] = url;
}

export function toolLogo(id: string): string | null {
  return LOGOS[id] ?? null;
}

const GLYPHS: Record<string, IconName> = {
  fetch: "globe",
  filesystem: "folder",
  memory: "memory",
  "sequential-thinking": "layers",
  time: "clock",
  everything: "wrench",
  markitdown: "file",
  "node-sandbox": "terminal",
  "llm-sandbox": "terminal",
};

const MONOGRAMS: Record<string, { monogram: string; color: string }> = {
  git: { monogram: "Gi", color: "#a44426" },
  github: { monogram: "GH", color: "#334155" },
  searxng: { monogram: "SX", color: "#16647a" },
  context7: { monogram: "C7", color: "#17634e" },
  "brave-search": { monogram: "Br", color: "#e8562a" },
  duckduckgo: { monogram: "DD", color: "#de5833" },
  tavily: { monogram: "Tv", color: "#3a5bd9" },
  playwright: { monogram: "Pw", color: "#2d8a3e" },
  "chrome-devtools": { monogram: "CD", color: "#1a73e8" },
  qdrant: { monogram: "Qd", color: "#dc244c" },
  sqlite: { monogram: "SQ", color: "#0f6a8b" },
  duckdb: { monogram: "Db", color: "#8a7400" },
  postgres: { monogram: "Pg", color: "#336791" },
};

/** Two letters from a name, for servers added later that have no entry above. */
function initials(name: string): string {
  const words = name.replace(/\(.*?\)/g, "").split(/[\s.-]+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).replace(/^./, (c) => c.toUpperCase());
  return (words[0][0] + words[1][0]).toUpperCase();
}

export default function ToolServerIcon({ id, name, size = 34 }: { id: string; name: string; size?: number }) {
  const radius = tileRadius(size);
  const url = toolLogo(id);
  if (url) {
    return (
      <span
        className="engine-icon engine-logo"
        role="img"
        aria-label={`${name} logo`}
        style={{ width: size, height: size, padding: Math.max(3, Math.round(size * 0.14)), borderRadius: radius }}
      >
        <img src={url} alt="" draggable={false} />
      </span>
    );
  }
  const glyph = GLYPHS[id];
  if (glyph) {
    return (
      <span className="engine-icon tool-glyph" role="img" aria-label={`${name} icon`} style={{ width: size, height: size, borderRadius: radius }}>
        <Icon name={glyph} size={Math.round(size * 0.55)} />
      </span>
    );
  }
  const m = MONOGRAMS[id] ?? { monogram: initials(name), color: "#5b6475" };
  return <EngineIcon monogram={m.monogram} color={m.color} size={size} />;
}
