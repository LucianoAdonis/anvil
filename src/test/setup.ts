import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// Each test starts with empty browser storage, so a remembered chat, panel or tip from one test
// cannot change what the next one renders.
afterEach(() => {
  cleanup();
  try { window.localStorage.clear(); window.sessionStorage.clear(); } catch { /* no storage */ }
  // The shared engine state (src/lib/engineStatus.ts) starts empty in every test.
  (globalThis as { __anvilResetEngineStatus?: () => void }).__anvilResetEngineStatus?.();
});
