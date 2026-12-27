import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { profileSummary, resultSummary } from "./view";

const files = () => api.libraryScan();
const profiles = async () => (await api.profilesList()).map(profileSummary);
const history = async () => (await api.resultsSummaries()).map(resultSummary)
  .sort((a, b) => (Number.isFinite(b.time) ? b.time : 0) - (Number.isFinite(a.time) ? a.time : 0));

interface Reading<T> {
  rows: T[] | null;
  updated: string | null;
  failed: boolean;
  loading: boolean;
}

// These change more slowly than the shared engine poll. Each read can finish, fail
// or be retried independently. A superseded response cannot replace a newer one.
function useReading<T>(read: () => Promise<T[]>, refresh: number) {
  const [reading, setReading] = useState<Reading<T>>({ rows: null, updated: null, failed: false, loading: true });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setReading((v) => ({ ...v, loading: true }));
    void Promise.resolve().then(read).then((rows) => {
      if (current) setReading({ rows, updated: new Date().toLocaleTimeString(), failed: false, loading: false });
    }).catch(() => {
      if (current) setReading((v) => ({ ...v, failed: true, loading: false }));
    });
    return () => { current = false; };
  }, [attempt, read, refresh]);
  return { ...reading, retry: () => setAttempt((n) => n + 1), ready: !reading.failed && !reading.loading };
}

export function useLocalContext() {
  const [refresh, setRefresh] = useState(0);
  return {
    files: useReading(files, refresh),
    profiles: useReading(profiles, refresh),
    history: useReading(history, refresh),
    reload: () => setRefresh((n) => n + 1),
  };
}

export type LocalContext = ReturnType<typeof useLocalContext>;
export type Open = ((page: "benchmarks" | "models" | "profiles" | "discover", intent?: string) => void) | undefined;
