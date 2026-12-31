// Builds the speed simulator's estimator for the landing page: src/lib/simulator.ts (with
// src/lib/macGpu.ts and data/simulator.json inlined) as one plain ES module, site/simulator/sim.js.
// The site never carries its own copy of the estimate: pages.yml runs `pnpm site:sim` before every
// deploy, and src/lib/simulator.site.test.ts builds the bundle and checks it against the app.
// The output is generated, so site/simulator/sim.js is git-ignored. docs/SIMULATOR.md.
import { defineConfig } from "vite";

export const SITE_SIM_BANNER =
  "// Generated from src/lib/simulator.ts and data/simulator.json by `pnpm site:sim` (vite.site.config.ts). Do not edit.";

export default defineConfig({
  publicDir: false,
  // This library is served directly to browsers. Resolve the React dependency
  // from the app's shared translation helpers here, before the module loads.
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "warn",
  build: {
    lib: {
      entry: "src/lib/simulator.ts",
      formats: ["es"],
      fileName: () => "sim.js",
    },
    outDir: "site/simulator",
    // site/simulator holds the hand-written page too: only sim.js is replaced.
    emptyOutDir: false,
    copyPublicDir: false,
    target: "es2020",
    minify: false,
    sourcemap: false,
    rollupOptions: {
      output: { banner: SITE_SIM_BANNER },
    },
  },
});
