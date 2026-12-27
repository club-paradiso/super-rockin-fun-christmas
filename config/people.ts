/**
 * 「촬영 인원」 (D150, 2026-12-20, a user decision: "얼굴 인원 인식 금지 규칙 폐지" and "서버에서
 * 저장된 사진 분석"). The server counts the faces in each stored photo, shot by shot, and keeps
 * one number per photo for /admin/analytics. Every number of the feature is here; nothing in
 * lib/people carries a tuning value. docs/ANALYTICS.md 「촬영 인원」 says what the count is and is not.
 */
export const PEOPLE_CONFIG = {
  /**
   * The face detector: YuNet (OpenCV Zoo, 2023-03, MIT licence), 227 KB, run on this server
   * with onnxruntime-web (WebAssembly, no native binary). The file is checked by SHA-256 before
   * it is loaded (`tests/unit/people-model.test.ts` holds the same hash).
   */
  model: {
    id: "yunet-2023mar",
    path: "models/people/face_detection_yunet_2023mar.onnx",
    sha256: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
    /** The model's fixed input (square). A shot is letterboxed into it, never stretched. */
    inputSize: 640,
    /** Strides of the three output heads, in input pixels. */
    strides: [8, 16, 32] as const,
  },
  /** Euclidean limits for the temporary browser-side descriptor clusters. */
  matching: {
    // Require the same evidence for the closest match in every cut and photo.
    primaryDistance: 0.42,
    // Only for a second choice when another face needs the first group.
    fallbackDistance: 0.49,
    anchorDistance: 0.55,
    // Keep an ambiguous cross-photo observation apart from both candidates.
    separationRatio: 0.9,
    // Secondary estimate only. Exact membership determines the primary count.
    // Link groups whose intersection / union exceeds this threshold.
    sameGroupShare: 0.5,
  },
  // Sensitivity checks for cross-photo comparisons only. Not confidence limits.
  review: {
    strictDistance: 0.38,
    looseDistance: 0.46,
    // Keep one nearby rejected alternative for sampling, not for automatic matching.
    sampleDistance: 0.65,
    maxPairs: 60,
    minPerClassPerSplit: 5,
    idleMs: 120_000,
    previewEdge: 640,
  },
  detection: {
    /** sqrt(class × objectness). Below this a box is not a face. Measured on the lab samples. */
    minScore: 0.8,
    /** Two boxes overlapping more than this (intersection over union) are one face. */
    nmsIou: 0.3,
    /**
     * A face narrower than this share of the shot's shorter side is not counted: someone far
     * behind the booth, a face on a poster. Booth faces are 10 % and more of the shot; the seven
     * small faces of the lab's group photo are 5 %.
     */
    minFaceShare: 0.035,
    /**
     * YuNet finds faces of about 10 to 300 px. A face that fills a single-photo frame is larger,
     * so each shot is also looked at once more at this scale (inside the same 640 input) and the
     * two answers are merged.
     */
    extraScales: [0.5] as const,
    /** More than this in one shot is not a booth photo any more; the count stops here. */
    maxPerShot: 30,
  },
  /**
   * When the count runs (2026-12-21, a user decision: "분석은 매일 12시랑 22시에. 그리고 내가 버튼
   * 누르면 분석 가능하게"): at these hours, Korean time, and whenever staff press 「지금 분석」 on
   * /admin/analytics. Nothing else starts it (no booth heartbeat, no page view). Cloud: two
   * daily Vercel crons in `vercel.json` (03:00 and 13:00 UTC; Hobby starts each one somewhere in
   * that hour). Hub: its own timer, from the clock. Korea has no daylight saving: +9 h always.
   */
  schedule: {
    hours: [12, 22],
    utcOffsetHours: 9,
  },
  /**
   * One call of the cron or the button: batches of `batch` while a photo's whole time limit
   * (`sweep.photoTimeoutMs`) still fits in `budgetMs`, so the request ends well inside 60 s.
   */
  run: {
    budgetMs: 35_000,
    batch: 4,
    /** The cron calls itself again while photos are left, at most this many times a slot. */
    maxHops: 150,
  },
  /**
   * The work itself, a few photos at a time. Each photo is counted once: the result is a
   * deterministic analytics event (`people:<photo id>`).
   */
  sweep: {
    /** Photos per batch when no number is given. */
    batch: 4,
    /** Photos per tick of the hub's own timer. */
    hubBatch: 8,
    hubIntervalMs: 15_000,
    /** How far back a sweep looks for photos not counted yet (backfill of the whole event). */
    lookbackDays: 60,
    /** A photo that could not be counted (no image, unknown frame) is tried again after this. */
    retryAfterMs: 60 * 60_000,
    /** The counted-photo list is read again from the analytics store after this. */
    refreshCountedMs: 10 * 60_000,
    /** One photo's whole count may take this long; longer is a failure, tried again later. */
    photoTimeoutMs: 20_000,
  },
  /**
   * `PEOPLE_COUNT=off` stops the counting (nothing is read, nothing is stored). Read leniently:
   * anything but "off" is on. `ANALYTICS=off` stops it too.
   */
  enabled: () => (process.env.PEOPLE_COUNT ?? "").trim().toLowerCase() !== "off",
  /**
   * Test only (e2e/env.ts): `PEOPLE_COUNT_TIMER=off` keeps the hub's 12:00 · 22:00 timer from
   * starting, so a run of the suite that crosses a slot cannot count photos under a spec.
   * 「지금 분석」 and the cron route still work.
   */
  timerEnabled: () => (process.env.PEOPLE_COUNT_TIMER ?? "").trim().toLowerCase() !== "off",
} as const;
