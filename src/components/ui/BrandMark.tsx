/** The same gauge and anvil used on the website and benchmark cards. */
export function BrandMark({ size = 32 }: { size?: number }) {
  return <img className="brand-mark" width={size} height={size} src="/favicon.svg" alt="" />;
}
