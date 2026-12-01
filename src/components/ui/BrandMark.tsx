// The Anvil mark on its steel tile, drawn inline so it stays crisp at any size and needs no asset
// import. Shapes match assets/favicon.svg (32 grid); change them there first.
export function BrandMark({ size = 32 }: { size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="anvil-brand-tile" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#5d98c4" />
          <stop offset="1" stopColor="#1f4866" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill="url(#anvil-brand-tile)" />
      <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" fill="none" stroke="#ffffff" strokeOpacity="0.22" />
      <path fill="#f4f8fb" d="M4 10H28V14H24C22 14 20 15 20 17V20H24V24H8V20H12V17.5C12 15.5 10.5 14.4 8.5 13.8C6.4 13.2 4.8 12 4 10Z" />
      <path fill="#ffc75f" d="M25 1.5L26.1 3.9L28.5 5L26.1 6.1L25 8.5L23.9 6.1L21.5 5L23.9 3.9Z" />
    </svg>
  );
}
