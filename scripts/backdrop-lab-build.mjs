#!/usr/bin/env node
// Builds the /backdrop-lab bundle only where the lab is on, and removes a stale one elsewhere.
//
//   node scripts/backdrop-lab-build.mjs          decide from the environment
//   node scripts/backdrop-lab-build.mjs --dev    as `next dev` will see it (the lab is open)
//
// A production build without BACKDROP_LAB=1 must not ship the lab: the route answers 404 there
// (lib/backdrop-lab/gate.ts) and this script makes sure no bundle is left in public/ either.
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = fileURLToPath(new URL("../public/backdrop-lab-assets", import.meta.url));
const dev = process.argv.includes("--dev");
const flag = process.env.BACKDROP_LAB;
// The same rule as backdropLabAccess (tests/unit/backdrop-lab-gate.test.ts holds the two together).
const wanted = flag === "0" ? false : dev ? true : flag === "1";

if (!wanted) {
  rmSync(out, { recursive: true, force: true });
  console.log("[backdrop-lab] off for this build: no bundle (set BACKDROP_LAB=1 to include it)");
  process.exit(0);
}
const result = spawnSync(
  process.execPath,
  [
    fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
    "build",
    "--config",
    "backdrop-lab/vite.config.mts",
  ],
  { cwd: root, stdio: "inherit" },
);
process.exit(result.status ?? 1);
