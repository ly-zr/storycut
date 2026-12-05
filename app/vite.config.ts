import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Two builds from one codebase:
// - default: the desktop UI for Tauri (dist/), talks to the Python engine;
// - `--mode web`: the web version (dist-web/), a static site with the in-browser TS engine.
// Relative asset paths let the web build be hosted under any sub-path (e.g. GitHub Pages).
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  base: mode === "web" ? "./" : "/",
  clearScreen: false,
  // Tauri expects a fixed dev-server port.
  server: {
    port: mode === "web" ? 1430 : 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
    // The web engine bundles the LLM prompt templates from engine/storycut_engine/prompts.
    fs: { allow: [".."] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: {
    target: "es2022",
    sourcemap: true,
    outDir: mode === "web" ? "dist-web" : "dist",
  },
}));
