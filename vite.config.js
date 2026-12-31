import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

const host = process.env.TAURI_DEV_HOST;

// `vite --mode web` is the web app a sync server hosts (server/src/web.rs).
// Developing it needs that server too, started with `--web <any built page>`.
const server = process.env.QUICKNOTE_SERVER || "http://127.0.0.1:8787";

// https://vite.dev/config/
export default defineConfig(async ({ mode }) => ({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(process.env.QUICKNOTE_VERSION || pkg.version),
    __WEB_APP__: JSON.stringify(mode === "web"),
  },
  build: mode === "web" ? { outDir: "dist-web" } : {},

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    proxy: mode === "web" ? { "/web": server, "/v1": server, "/mcp": server } : undefined,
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
