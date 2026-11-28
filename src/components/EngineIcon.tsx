// Anvil draws its own engine icons (a monogram tile) instead of shipping other projects' logos.
export default function EngineIcon({ monogram, color, size = 44 }: { monogram: string; color: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 44 44" role="img" aria-label={`${monogram} icon`}>
      <defs>
        <linearGradient id={`g-${monogram}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.92" />
          <stop offset="1" stopColor={color} />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="42" height="42" rx="10" fill={`url(#g-${monogram})`} />
      <rect x="1.5" y="1.5" width="41" height="41" rx="9.5" fill="none" stroke="#ffffff" strokeOpacity="0.25" />
      <text x="22" y="28" textAnchor="middle" fontFamily="Inter, Segoe UI, sans-serif" fontWeight="700" fontSize="16" fill="#ffffff">
        {monogram}
      </text>
    </svg>
  );
}
