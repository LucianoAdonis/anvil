import EngineIcon, { tileRadius } from "./EngineIcon";
import { t } from "../lib/i18n";

// Logos for the tools on the Integrations page (src/assets/integrations/<tool id>.svg|png, the
// ids `claude-code`, `opencode`, `continue`, `aider`, `cline`, `roo-code`, `zed`, `open-webui`,
// `curl`, `python`, `typescript`). Provenance and licences: docs/INTEGRATION-LOGOS.md. A tool
// without a file keeps its lettered tile, drawn like the engine monograms.
const files = import.meta.glob("../assets/integrations/*.{svg,png}", { eager: true, query: "?url", import: "default" }) as Record<string, string>;

const LOGOS: Record<string, string> = {};
for (const [path, url] of Object.entries(files)) {
  LOGOS[path.split("/").pop()!.replace(/\.(svg|png)$/, "")] = url;
}

export function integrationLogo(id: string): string | null {
  return LOGOS[id] ?? null;
}

/** A tool's mark: its own logo on the neutral tile engines use, or its monogram tile. */
export default function IntegrationIcon({ id, name, monogram, color, size = 34 }: { id: string; name: string; monogram: string; color: string; size?: number }) {
  const url = integrationLogo(id);
  if (url) {
    return (
      <span
        className="engine-icon engine-logo"
        role="img"
        aria-label={t("{name} logo", { name })}
        style={{ width: size, height: size, padding: Math.max(3, Math.round(size * 0.14)), borderRadius: tileRadius(size) }}
      >
        <img src={url} alt="" draggable={false} />
      </span>
    );
  }
  return <EngineIcon monogram={monogram} color={color} size={size} />;
}
