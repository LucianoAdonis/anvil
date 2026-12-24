import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// No test reaches the real network. A test that needs an answer mocks `fetch` (vi.spyOn or
// vi.stubGlobal) or the api module; anything unmocked fails loudly with the URL it tried.
function refuse(url: unknown): never {
  throw new Error(`test tried to reach the network (${String(url)}); mock it instead`);
}
globalThis.fetch = ((input: unknown) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as { url?: string })?.url;
  return Promise.reject(new Error(`test tried to reach the network (${url}); mock fetch or the api module instead`));
}) as typeof fetch;
if (typeof XMLHttpRequest !== "undefined") {
  XMLHttpRequest.prototype.open = function (_method: string, url: string | URL) {
    refuse(url);
  } as typeof XMLHttpRequest.prototype.open;
}
if (typeof WebSocket !== "undefined") {
  globalThis.WebSocket = class {
    constructor(url: string | URL) {
      refuse(url);
    }
  } as unknown as typeof WebSocket;
}

// jsdom has no canvas: say so quietly (null, as a browser without the context would) instead of
// printing "not implemented" for every chart.
if (typeof HTMLCanvasElement !== "undefined") {
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;
}

// jsdom answers media queries for a fixed 1024 px screen, where Chat folds its settings away.
// Tests stand for a wide desktop window with default preferences: no query matches unless a test
// mocks it.
if (typeof window !== "undefined") {
  window.matchMedia = (media: string) => Object.assign(new EventTarget(), {
    matches: false, media, onchange: null, addListener: () => {}, removeListener: () => {},
  }) as MediaQueryList;
}

// Each test starts with empty browser storage, so a remembered chat, panel or tip from one test
// cannot change what the next one renders.
afterEach(() => {
  cleanup();
  try { window.localStorage.clear(); window.sessionStorage.clear(); } catch { /* no storage */ }
  // The shared engine state (src/lib/engineStatus.ts) starts empty in every test.
  (globalThis as { __anvilResetEngineStatus?: () => void }).__anvilResetEngineStatus?.();
  (globalThis as { __anvilResetEngineUpdates?: () => void }).__anvilResetEngineUpdates?.();
});
