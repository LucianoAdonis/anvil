import { engineLogo } from "./engineLogos";
import { kindId } from "./engineMeta";

// An engine's mark. With `kind`, the project's own logo (src/assets/engines, see
// docs/ENGINE-LOGOS.md) on a neutral light surface that reads in both themes; otherwise, or
// when there is no logo, Anvil's monogram tile.
export default function EngineIcon({ monogram, color, size = 44, kind, name }: { monogram: string; color: string; size?: number; kind?: string; name?: string }) {
  const logo = kind ? engineLogo(kindId(kind)) : null;
  if (logo) {
    const pad = Math.max(3, Math.round(size * (logo.wide ? 0.08 : 0.14)));
    return (
      <span
        className={`engine-icon engine-logo${logo.wide ? " wide" : ""}`}
        role="img"
        aria-label={`${name ?? monogram} logo`}
        style={{ width: size, height: size, padding: pad, borderRadius: Math.round(size * 0.25) }}
      >
        <img src={logo.url} alt="" draggable={false} />
      </span>
    );
  }
  const gid = `g-${monogram}-${color.replace(/[^a-z0-9]/gi, "")}`;
  return (
    <svg className="engine-icon" width={size} height={size} viewBox="0 0 44 44" role="img" aria-label={`${monogram} icon`}>
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.78" />
          <stop offset="1" stopColor={color} />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="42" height="42" rx="11" fill={`url(#${gid})`} />
      <rect x="1.5" y="1.5" width="41" height="41" rx="10.5" fill="none" stroke="#ffffff" strokeOpacity="0.28" />
      <text x="22" y="27.5" textAnchor="middle" fontFamily="Inter, Segoe UI, sans-serif" fontWeight="700" fontSize="15" letterSpacing="0.3" fill="#ffffff">
        {monogram}
      </text>
    </svg>
  );
}
