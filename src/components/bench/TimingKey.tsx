/**
 * The key to the timing triad (purple fastest like for like, green an engine's best, yellow slower
 * than its best). Set once per screen, beside the first table or chart that carries a mark.
 */
export function TimingKey() {
  return (
    <>
      <span className="t-key t-best">Fastest like for like</span>
      <span className="t-key t-pb">Engine's best</span>
      <span className="t-key t-slow">Slower than its best</span>
    </>
  );
}
