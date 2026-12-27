import { useEffect, useState } from "react";
import { api, type CommunityResult } from "../../lib/api";
import { errorText } from "../../lib/format";
import type { ReadMode } from "./AccessMode";

interface Request {
  query: string;
  manual: boolean;
}

/** Never send free-form model searches. An explicit fetch replaces older cached rows,
 * so a withdrawn measurement is not retained indefinitely after a refresh. */
export function useCommunityResults(mode: ReadMode, query: Record<string, string>) {
  const [rows, setRows] = useState<CommunityResult[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [lastFetch, setLastFetch] = useState<Date>();
  const [manual, setManual] = useState<Request>();
  const liveQuery = mode === "live" ? JSON.stringify(query) : null;
  const [loadedQuery, setLoadedQuery] = useState<string>();
  const current = JSON.stringify(query);
  // The caller clears any explicit request on a mode change. Late responses are ignored.
  const request = mode === "bundled" ? undefined : manual?.manual && mode === "manual" ? manual.query : liveQuery;
  useEffect(() => {
    if (request == null) {
      setLoading(false);
      setRows(null);
      setError("");
      setLastFetch(undefined);
      setLoadedQuery(undefined);
      return;
    }
    const params = JSON.parse(request) as Record<string, string>;
    let alive = true;
    setLoading(true);
    setError("");
    api
      .communityResults(null, Object.keys(params).length ? params : undefined)
      .then((data) => {
        if (!alive) return;
        setRows((prev) => {
          const byId = new Map((mode === "manual" || manual?.query === request ? [] : (prev ?? [])).map((r) => [r._id, r]));
          for (const r of data) byId.set(r._id, r);
          return [...byId.values()];
        });
        setLastFetch(new Date());
        setLoadedQuery(request);
      })
      .catch((e) => {
        if (alive) setError(errorText(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [mode, request, manual]);
  return {
    shared: mode === "bundled" ? [] : rows,
    error,
    loading,
    lastFetch,
    changed: mode === "manual" && loadedQuery !== undefined && current !== loadedQuery,
    fetchResults: () => setManual({ query: current, manual: mode === "manual" }),
    clearRequest: () => setManual(undefined),
  };
}
