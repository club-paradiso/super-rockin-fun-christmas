/**
 * Server environment for the E2E run: a production build with kiosk auth ON, using test-only
 * secrets. By default it runs as the on-site hub (FTL_ROLE=hub, local files, PIN staff login).
 * Set E2E_STORE=supabase (plus SUPABASE_TEST_URL / SUPABASE_TEST_SERVICE_ROLE_KEY, e.g. from
 * `npx supabase status`) to run the same suite as the cloud against a real Supabase stack.
 */
export const PORT = Number(process.env.E2E_PORT ?? 3100);
export const ENROLL_SECRET = "e2e-enroll-secret-not-for-production";
export const USE_SUPABASE = process.env.E2E_STORE === "supabase";
/** First-staff setup code for the hub run (normally printed in the hub console). */
export const HUB_SETUP_CODE = "E2E2-HUB3";
export const MAILPIT_URL = process.env.SUPABASE_TEST_MAILPIT_URL ?? "http://127.0.0.1:54324";

/**
 * The stand-in Telegram (e2e/fake-telegram.mjs, started by the Playwright config for the whole
 * run). None of these is a real credential.
 */
export const TELEGRAM_FAKE = {
  port: PORT + 4,
  token: "100200300:e2e-fake-bot-token-not-a-real-one-0000",
  chatId: "-100424242",
  webhookSecret: "e2e-webhook-secret-0123456789-abcdef",
};

export const E2E_ENV: Record<string, string> = {
  NEXT_TELEMETRY_DISABLED: "1",
  // Test only (inlined at build): the booth counts 10 s per shot; the suite would take minutes.
  NEXT_PUBLIC_KIOSK_COUNTDOWN_SECONDS: "3",
  // Test only, like the countdown: the breather between two shots lasts 1 s, not 2.
  NEXT_PUBLIC_KIOSK_REST_SECONDS: "1",
  // Allows the 127.0.0.1 origin in a production build. Ignored on Vercel.
  FTL_ALLOW_LOCAL_ORIGIN: "1",
  PUBLIC_BASE_URL: `http://127.0.0.1:${PORT}`,
  KIOSK_SESSION_SECRET: "e2e-session-secret-0123456789-abcdefghijklmnop",
  KIOSK_ENROLL_SECRET: ENROLL_SECRET,
  CRON_SECRET: "e2e-cron-secret-0123456789-abcdefghijklmnopqrstuv",
  // Automatic check (D95): the built-in mock provider (it calls nobody and answers "safe"). The
  // event stays in manual mode unless a spec switches it, so every other spec is unaffected.
  AI_MODERATION_PROVIDER: "mock",
  // 문의 채팅 (e2e/help.spec.ts): the built-in mock model (it calls nobody) with a short timeout.
  // Telegram is the stand-in on TELEGRAM_FAKE.port: the bot and the chat are shared with the
  // photo-review alerts (D127), which are therefore on for the main server too and send there.
  // The token has a real token's shape and is not one. TELEGRAM_API_ROOT is read only off a real
  // deployment; without the stand-in running a send fails and is recorded, as with Telegram down.
  HELP_AI_PROVIDER: "mock",
  HELP_AI_TIMEOUT_MS: "1500",
  TELEGRAM_BOT_TOKEN: TELEGRAM_FAKE.token,
  TELEGRAM_CHAT_ID: TELEGRAM_FAKE.chatId,
  TELEGRAM_WEBHOOK_SECRET: TELEGRAM_FAKE.webhookSecret,
  TELEGRAM_API_ROOT: `http://127.0.0.1:${TELEGRAM_FAKE.port}`,
  // The skin-retouch lab page (e2e/retouch.spec.ts). Skin retouch itself stays off: the specs
  // that want it ask for it on the booth URL (?retouch=).
  RETOUCH_LAB: "1",
  // Test only: the hub's 12:00 · 22:00 people-count timer stays off, so a run that crosses a slot
  // (CI at 12:02 KST, 2026-12-21) cannot count photos under e2e/people-count.spec.ts.
  PEOPLE_COUNT_TIMER: "off",
  // The camera engine check page (e2e/camera-engine.spec.ts). The engine itself stays off: the
  // specs that want it ask for it on the booth URL (?engine=) or through the staff setting.
  CAMERA_LAB: "1",
  ...(USE_SUPABASE
    ? {
        PHOTO_STORE: "supabase",
        SUPABASE_URL: process.env.SUPABASE_TEST_URL ?? "",
        SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_TEST_SERVICE_ROLE_KEY ?? "",
        // Server-only: used by the Next.js server for staff login (Supabase Auth).
        SUPABASE_ANON_KEY: process.env.SUPABASE_TEST_ANON_KEY ?? "",
      }
    : {
        FTL_ROLE: "hub",
        PHOTO_STORE: "local",
        FTL_DATA_DIR: ".data-e2e",
        FTL_HUB_SETUP_CODE: HUB_SETUP_CODE,
      }),
};

/**
 * Hub + cloud pair for e2e/cloud.spec.ts (hub runs only): a second hub with CLOUD_BASE_URL, and a
 * cloud-role server with its own store. The hub reaches the cloud through a proxy the spec starts
 * and stops, so "the internet goes down" is a real refused connection.
 */
export const CLOUD_PORT = PORT + 1;
export const HUB_CLOUD_PORT = PORT + 2;
export const CLOUD_PROXY_PORT = PORT + 3;
const HUB_SYNC_SECRET = "e2e-hub-sync-secret-0123456789-abcdefghijklmnop";

export const CLOUD_ENV: Record<string, string> = {
  ...E2E_ENV,
  FTL_ROLE: "cloud",
  PHOTO_STORE: "local",
  FTL_DATA_DIR: ".data-e2e-cloud",
  PUBLIC_BASE_URL: `http://127.0.0.1:${CLOUD_PORT}`,
  HUB_SYNC_SECRET,
};
delete CLOUD_ENV.FTL_HUB_SETUP_CODE;
// Telegram belongs to the main server only: the pair of e2e/cloud.spec.ts runs without it.
const TELEGRAM_KEYS = [
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
  "TELEGRAM_WEBHOOK_SECRET",
  "TELEGRAM_API_ROOT",
];
for (const key of TELEGRAM_KEYS) delete CLOUD_ENV[key];

export const HUB_CLOUD_ENV: Record<string, string> = {
  ...E2E_ENV,
  FTL_DATA_DIR: ".data-e2e-hub-cloud",
  PUBLIC_BASE_URL: `http://127.0.0.1:${HUB_CLOUD_PORT}`,
  CLOUD_BASE_URL: `http://127.0.0.1:${CLOUD_PROXY_PORT}`,
  HUB_SYNC_SECRET,
  CLOUD_SYNC_TIMEOUT_MS: "3000",
  // The event ended an hour ago: "행사 종료 처리" is allowed. Wall photos would only go by
  // themselves 24 h after this, so nothing else in the run is affected.
  EVENT_END_AT: new Date(Date.now() - 3_600_000).toISOString(),
};
for (const key of TELEGRAM_KEYS) delete HUB_CLOUD_ENV[key];
