import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));

// Builds the React SPA into ./dist, which wrangler.jsonc serves via Workers Static Assets.
// For full-stack local development run `npm run dev` (wrangler dev on :8787);
// `npm run dev:client` runs Vite with /api proxied to that Worker.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(root, "client", "src"),
    },
  },
  root: path.resolve(root, "client"),
  build: {
    outDir: path.resolve(root, "dist"),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    proxy: {
      "/api": { target: "http://localhost:8787", changeOrigin: false },
    },
  },
});
