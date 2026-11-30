// Anvil draws its own engine icons (a monogram tile) instead of shipping other projects' logos.
export default function EngineIcon({ monogram, color, size = 44 }: { monogram: string; color: string; size?: number }) {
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
