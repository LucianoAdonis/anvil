import { useEffect, useRef, useState } from "react";

/**
 * Ids that appeared since `ids` last changed, so a newly measured figure can flash once in place
 * (the `.posted` class). The first non-empty list is the baseline: nothing flashes on load.
 */
export function usePosted(ids: readonly string[]): ReadonlySet<string> {
  const prev = useRef<Set<string> | null>(null);
  const [posted, setPosted] = useState<ReadonlySet<string>>(() => new Set());
  const key = ids.join("\n");
  useEffect(() => {
    const next = new Set(key ? key.split("\n") : []);
    const before = prev.current;
    if (before && before.size > 0) {
      const fresh = [...next].filter((id) => !before.has(id));
      if (fresh.length) setPosted(new Set(fresh));
    }
    if (next.size > 0 || before === null) prev.current = next;
  }, [key]);
  return posted;
}
