// Subscribe to a Tauri event for as long as a component (or a condition) lives. Handles the
// async `listen`: a cleanup that runs before the subscription resolves still unsubscribes, so
// listeners never pile up. The handler is read from a ref, so it sees current state without
// re-subscribing.
import { useEffect, useRef } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";

/** What `subscribe` gets: the current handler, called for every event. */
export type Subscribe<T> = (cb: (e: T) => void) => Promise<UnlistenFn>;

/**
 * `useTauriEvent(api.onJobDone, (e) => ..., [jobId])`. `subscribe` is called again only when
 * `deps` change (pass `enabled: false` in `deps`' place to pause it).
 */
export function useTauriEvent<T>(subscribe: Subscribe<T> | null | undefined, handler: (e: T) => void, deps: unknown[] = []): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!subscribe) return;
    let disposed = false;
    let off: UnlistenFn | undefined;
    Promise.resolve()
      .then(() => subscribe((e) => { if (!disposed) ref.current(e); }))
      .then((fn) => {
        if (disposed) fn();
        else off = fn;
      })
      .catch(() => { /* ignore: no event bridge (browser preview, tests) */ });
    return () => {
      disposed = true;
      off?.();
    };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Subscribe the same way outside React; returns the unsubscribe. */
export function subscribeSafely<T>(subscribe: Subscribe<T>, cb: (e: T) => void): () => void {
  let disposed = false;
  let off: UnlistenFn | undefined;
  Promise.resolve()
    .then(() => subscribe((e) => { if (!disposed) cb(e); }))
    .then((fn) => {
      if (disposed) fn();
      else off = fn;
    })
    .catch(() => { /* ignore: no event bridge */ });
  return () => {
    disposed = true;
    off?.();
  };
}
