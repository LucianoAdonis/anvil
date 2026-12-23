// Builds the flip card for the website: src/lib/cardPage.ts as one plain ES module,
// site/card/card.js, so a shared card is drawn by the app's own code. pages.yml runs
// `pnpm site:card` before every deploy; the output is generated and git-ignored.
import { defineConfig } from "vite";

export default defineConfig({
  publicDir: false,
  logLevel: "warn",
  build: {
    lib: { entry: "src/lib/cardPage.ts", formats: ["es"], fileName: () => "card.js" },
    outDir: "site/card",
    // site/card holds the hand-written page too: only card.js is replaced.
    emptyOutDir: false,
    copyPublicDir: false,
    target: "es2020",
    sourcemap: false,
    rollupOptions: {
      output: { banner: "// Generated from src/lib/cardPage.ts by `pnpm site:card` (vite.card.config.ts). Do not edit." },
    },
  },
});
