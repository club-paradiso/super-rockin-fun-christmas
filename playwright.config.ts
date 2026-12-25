import { defineConfig, devices } from "@playwright/test";
import {
  CLOUD_ENV,
  CLOUD_PORT,
  E2E_ENV,
  HUB_CLOUD_ENV,
  HUB_CLOUD_PORT,
  PORT,
  TELEGRAM_FAKE,
  USE_SUPABASE,
} from "./e2e/env";

/**
 * Optional: a Chromium binary to use instead of the build this Playwright version pins (for
 * machines that ship their own browser, e.g. `E2E_CHROMIUM_PATH=/opt/pw-browsers/chromium`).
 */
const chromiumPath = process.env.E2E_CHROMIUM_PATH;

export default defineConfig({
  testDir: "./e2e",
  // CI runs these two in a job of their own (ci.yml, local-booth-e2e); everywhere else they are in.
  ...(process.env.E2E_OWN_JOBS === "1"
    ? { testIgnore: /(?:local-booth|event-closed)\.spec\.ts/ }
    : {}),
  // Checks that a fresh event starts in AI review, then sets manual for the specs (see the file).
  globalSetup: "./e2e/global-setup.ts",
  timeout: 60_000,
  retries: 0,
  // One server-side store shared by all specs; keep row-count assertions deterministic.
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
    ...(chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {}),
  },
  projects: [
    {
      name: "kiosk-landscape",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
    },
  ],
  // Started one after another: the first builds, the others reuse the build with their own env.
  webServer: [
    // The stand-in Telegram (review alerts and 문의 채팅 send to it; see the file).
    {
      command: `node e2e/fake-telegram.mjs ${TELEGRAM_FAKE.port}`,
      url: `http://127.0.0.1:${TELEGRAM_FAKE.port}/__fake/sent`,
      reuseExistingServer: false,
      timeout: 20_000,
    },
    {
      command: `rm -rf .data-e2e && npm run build && npx next start -p ${PORT} -H 127.0.0.1`,
      url: `http://127.0.0.1:${PORT}/kiosk/enroll`,
      reuseExistingServer: false,
      timeout: 240_000,
      env: E2E_ENV,
    },
    // Hub + cloud pair for e2e/cloud.spec.ts (QR copy, cloud outage). Hub runs only.
    ...(USE_SUPABASE
      ? []
      : [
          {
            command: `rm -rf .data-e2e-cloud && npx next start -p ${CLOUD_PORT} -H 127.0.0.1`,
            url: `http://127.0.0.1:${CLOUD_PORT}/kiosk/enroll`,
            reuseExistingServer: false,
            timeout: 60_000,
            env: CLOUD_ENV,
          },
          {
            command: `rm -rf .data-e2e-hub-cloud && npx next start -p ${HUB_CLOUD_PORT} -H 127.0.0.1`,
            url: `http://127.0.0.1:${HUB_CLOUD_PORT}/kiosk/enroll`,
            reuseExistingServer: false,
            timeout: 60_000,
            env: HUB_CLOUD_ENV,
          },
        ]),
  ],
});
