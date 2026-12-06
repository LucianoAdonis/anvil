import { engineLogo } from "./engineLogos";
import { kindId } from "./engineMeta";
import { inkOn } from "../lib/ink";

/** Corner radius for a mark tile of `size` px: square-cornered, like the rest of the kit (2 to 4 px). */
export function tileRadius(size: number): number {
  return Math.max(2, Math.min(4, Math.round(size * 0.09)));
}

// An engine's mark. With `kind`, the project's own logo (src/assets/engines, see
// docs/ENGINE-LOGOS.md) on a neutral tile that reads in both themes; otherwise, or when there is
// no logo, Anvil's monogram tile: two letters in the figure face on the engine's colour, in
// white or near-black ink, whichever reads better on that colour.
export default function EngineIcon({ monogram, color, size = 44, kind, name }: { monogram: string; color: string; size?: number; kind?: string; name?: string }) {
  const logo = kind ? engineLogo(kindId(kind)) : null;
  if (logo) {
    const pad = Math.max(3, Math.round(size * (logo.wide ? 0.08 : 0.14)));
    return (
      <span
        className={`engine-icon engine-logo${logo.wide ? " wide" : ""}`}
        role="img"
        aria-label={`${name ?? monogram} logo`}
        style={{ width: size, height: size, padding: pad, borderRadius: tileRadius(size) }}
      >
        <img src={logo.url} alt="" draggable={false} />
      </span>
    );
  }
  const r = (tileRadius(size) * 44) / size;
  return (
    <svg className="engine-icon" width={size} height={size} viewBox="0 0 44 44" role="img" aria-label={`${monogram} icon`}>
      <rect x="0" y="0" width="44" height="44" rx={r} fill={color} />
      <text x="22" y="28" textAnchor="middle" fontWeight="700" fontSize="16" letterSpacing="0.4" fill={inkOn(color)} style={{ fontFamily: "var(--din)" }}>
        {monogram}
      </text>
    </svg>
  );
}
