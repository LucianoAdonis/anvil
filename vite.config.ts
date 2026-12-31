import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error type error without @types/node package
import process from "node:process";
import { readFileSync } from "node:fs";
const host = process.env.TAURI_DEV_HOST;

/** The picture decoders pdf.js loads by name from `pdfjs/` (src/lib/documents.ts), unchanged. */
function pdfDecoders(): Plugin {
  const files = ["jbig2_nowasm_fallback.js", "openjpeg_nowasm_fallback.js"];
  const read = (name: string) => readFileSync(new URL(`node_modules/pdfjs-dist/wasm/${name}`, import.meta.url));
  return {
    name: "pdf-decoders",
    generateBundle() {
      for (const name of files) this.emitFile({ type: "asset", fileName: `pdfjs/${name}`, source: read(name) });
    },
    configureServer(server) {
      server.middlewares.use("/pdfjs/", (req, res, next) => {
        const name = files.find((f) => req.url?.startsWith(`/${f}`));
        if (!name) return next();
        res.setHeader("content-type", "text/javascript");
        res.end(read(name));
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react(), pdfDecoders()],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
