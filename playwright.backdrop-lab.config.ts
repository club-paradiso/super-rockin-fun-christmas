import { defineConfig, devices } from "@playwright/test";

/**
 * The /backdrop-lab checks: `npm run test:backdrop-lab`. Separate from the booth's E2E run,
 * because they need what the repository does not carry: the unpacked input package
 * (LAB_INPUT_DIR: backdrops, and under lab-inputs/ the pinned weights and public test photos).
 * Without it the specs that need the real models or the backdrops are skipped and say so.
 *
 * The page runs under `next dev` (where the lab is open); the lab host is started beside it.
 */
const APP_PORT = Number(process.env.BACKDROP_LAB_E2E_PORT ?? 3311);
const HOST_PORT = Number(process.env.BACKDROP_LAB_PORT ?? 8787);
const chromiumPath = process.env.E2E_CHROMIUM_PATH;
const inputDir = process.env.LAB_INPUT_DIR;

export default defineConfig({
  testDir: "./e2e-backdrop-lab",
  timeout: 180_000,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${APP_PORT}`,
    trace: "off",
    ...(chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {}),
  },
  projects: [
    {
      name: "desktop-chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1600, height: 1000 } },
    },
  ],
  webServer: [
    ...(inputDir
      ? [
          {
            command: `node scripts/backdrop-lab-host.mjs --port ${HOST_PORT} --origin http://127.0.0.1:${APP_PORT}`,
            url: `http://127.0.0.1:${HOST_PORT}/health`,
            reuseExistingServer: true,
            timeout: 30_000,
            env: { LAB_INPUT_DIR: inputDir },
          },
        ]
      : []),
    {
      command: `node scripts/backdrop-lab-build.mjs --dev && npx next dev -p ${APP_PORT} -H 127.0.0.1`,
      url: `http://127.0.0.1:${APP_PORT}/backdrop-lab`,
      reuseExistingServer: true,
      timeout: 120_000,
      env: { BACKDROP_LAB_HOST: `http://127.0.0.1:${HOST_PORT}` },
    },
  ],
});
