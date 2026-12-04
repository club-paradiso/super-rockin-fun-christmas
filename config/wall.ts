/** Media wall behaviour knobs. Change here, not inside components. */
export const WALL_CONFIG = {
  /** Opening hours (set in /admin → 설정) are wall-clock times in this zone. */
  timeZone: "Asia/Seoul",
  /**
   * How often an enrolled venue display asks the hub which photos it may show. Also the upper
   * bound for a hidden or deleted photo to leave the screen (plan target: 5 s). 2 s since
   * 2026-11-28 (a user request: "체감속도 개선"): a just-approved photo is seen sooner.
   */
  pollMs: 2_000,
  /**
   * The public audience (anyone who opened the wall address without enrolling, D86). 2 s since
   * 2026-12-03 (D131, a user request: "업로드 누르고 이상 없다면 그 즉시 바로 게시"): the venue's
   * own LED screen runs as this audience (no wall display had ever sent a heartbeat), so the
   * 5 s pace was the largest wait between approval and the wall. The public feed limit per
   * address is 240 a minute (`lib/wall/audience.ts`): eight viewers at this pace.
   */
  publicPollMs: 2_000,
  /** One feed request gives up after this long (the next poll asks again). */
  pollTimeoutMs: 4_000,
  /** Liveness report so /admin → 키오스크 shows the wall display online/stale/offline. */
  heartbeatMs: 45_000,
  /** Scheduler resolution. At most one photo enters per tick, so entrances are staggered. */
  tickMs: 1_000,
  /** Photos on screen at once (the Figma scene has five; simulations use this too). */
  slots: 5,
  /**
   * Most photos on the wall at once (2026-11-28, a user request: "세로로 길쭉한 템플릿은 맥시멈
   * 8개까지"). Two tall strips share one slot (lib/wall/scheduler.ts `partner`), so a wall of
   * four or five places hangs up to eight of them.
   */
  maxPhotos: 8,
  /**
   * A strip's partner may be one still resting (D126, 2026-11-29, a user request: "기술적으로 가능하게
   * … 가급적이면 많이 보여주는게 좋으니깐"), once it has been off the wall this long, when no rested
   * strip is free. Only for the second strip of a pair: nothing goes up alone before its cooldown.
   */
  partnerRestMs: 20_000,
  enterMs: 1_500,
  visibleMs: 14_000,
  exitMs: 1_500,
  /** A photo that just left waits this long before it can come back. */
  cooldownMs: 60_000,
  /**
   * Debut (a user request, 2026-11-28): a photo taken this recently that the wall has never shown
   * goes up as soon as the wall knows it may (lib/wall/rotation.ts, lib/wall/scheduler.ts), so the
   * guest who said yes sees it while still at the booth. Older never-shown photos (a late staff
   * approval of a backlog) wait for a free slot as before; staff can still use 바로 띄우기.
   */
  debutWindowMs: 30 * 60_000,
  /**
   * 「지금 띄우기」 on the public wall address (D133): how long after staff asked a request still
   * counts there. That audience cannot acknowledge what it showed, so the request ends by time.
   */
  showNowPublicWindowMs: 120_000,
  /**
   * A debut never pushes out a photo that has been fully visible for less than this, so nothing
   * flashes past. 바로 띄우기 (show-now) does not wait for it.
   */
  debutYieldAfterMs: 3_000,
  /**
   * Cloud only (no exposure log, D52): the wall picks for itself among what it is sent (D125,
   * lib/wall/priority.ts), so it is sent today's newest this many photos …
   */
  cloudTodayLimit: 300,
  /** … and a sample of this many from earlier days, weighted by age, the same all day. */
  cloudPastLimit: 150,
  /**
   * After this long without a successful poll the wall drops every cached photo: it can no
   * longer learn that one was hidden or deleted, so it stops showing them.
   */
  offlineGraceMs: 120_000,
  /**
   * The Figma wall ("03 Media Wall" → "최종 · Wall / Composite preview v3"): one 3840 × 1080
   * picture (the window on Jeju at 11 p.m., the line, the wordmark) with five strips clipped to the
   * line. The scene keeps this size and is scaled to fit the screen (docs/DECISIONS.md D65).
   */
  scene: {
    width: 3840,
    height: 1080,
    /** Height of the line at x: y0 − curve · (x − midX)². */
    line: { midX: 1900, y0: 304, curve: 3.03e-5 },
    /** A hung strip: a 1:3 four-cut, its top this far below the line. */
    strip: { width: 185, height: 554, drop: 20 },
    /** Clip positions along the line and each strip's tilt (degrees), left to right. */
    slots: [
      { x: 640, tilt: -1.1 },
      { x: 1150, tilt: 0.6 },
      { x: 1900, tilt: -0.4 },
      { x: 2440, tilt: 1 },
      { x: 3250, tilt: -0.8 },
    ],
  },
  /** Low-spec mode (?lite=1 or WALL_LITE=1): fades only, and these four slots (no middle one). */
  liteSlots: [0, 1, 3, 4],
  /**
   * Long edge of the wall image (px). Above the tallest photo on a 2160-line screen (a strip on a
   * 4K TV is about 1000 px tall), so the screen only shrinks it.
   */
  imageLongEdge: 1800,
  watchdog: {
    /** No animation frame for this long while visible → reload the page. */
    stallMs: 10_000,
    /** Never reload more often than this (a broken page must not reload in a loop). */
    minReloadGapMs: 60_000,
    /** Planned reload once a day, local time (outside opening hours). */
    dailyReloadAt: "05:00",
  },
} as const;

export interface WallTimings {
  enterMs: number;
  visibleMs: number;
  exitMs: number;
  cooldownMs: number;
}
