import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const fromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/**
 * The /backdrop-lab bundle: standalone like the other lab pages and compiled for Safari 15, so
 * the page opens on the iPad mini 4. It is built only where the lab is on
 * (scripts/backdrop-lab-build.mjs); a production build without BACKDROP_LAB=1 carries none of it.
 */
export default defineConfig({
  root: fromRoot("../"),
  base: "/backdrop-lab-assets/",
  publicDir: false,
  envPrefix: [],
  resolve: { alias: { "@": fromRoot("../") } },
  build: {
    target: ["safari15", "ios15"],
    cssTarget: ["safari15.6", "ios15.6"],
    outDir: fromRoot("../public/backdrop-lab-assets"),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    rolldownOptions: {
      input: fromRoot("./entry.ts"),
      onwarn(warning, handler) {
        if (warning.code !== "MODULE_LEVEL_DIRECTIVE") handler(warning);
      },
      output: {
        entryFileNames: "entry.js",
        chunkFileNames: "[name]-[hash].js",
        assetFileNames: ({ names }) =>
          names.includes("style.css") ? "entry.css" : "[name]-[hash][extname]",
      },
    },
  },
});
