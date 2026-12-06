// The Anvil glyph: the anvil in the current text colour and the spark in gold, drawn inline so it
// stays crisp at any size and needs no asset import. Shapes match assets/anvil-mark.svg (32 grid);
// change them there first. The app icon (assets/anvil-icon.svg) keeps its own tile.
export function BrandMark({ size = 32 }: { size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M4 10H28V14H24C22 14 20 15 20 17V20H24V24H8V20H12V17.5C12 15.5 10.5 14.4 8.5 13.8C6.4 13.2 4.8 12 4 10Z" />
      <path fill="#ffc75f" d="M25 1.5L26.1 3.9L28.5 5L26.1 6.1L25 8.5L23.9 6.1L21.5 5L23.9 3.9Z" />
    </svg>
  );
}
