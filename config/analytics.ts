import { INQUIRY_CONFIG } from "./inquiry";

/**
 * PROJECT INSIGHT knobs (docs/ANALYTICS.md). Change here, not in pages or routes.
 */
export const ANALYTICS_CONFIG = {
  /** Korea has had no daylight saving time since 1988: KST is UTC+9 all year. */
  timeZone: "Asia/Seoul",
  utcOffsetMinutes: 9 * 60,
  /** The organiser's event dates (config/inquiry.ts holds them; one source). */
  event: INQUIRY_CONFIG.event,
  /** Opening hours the organiser gave (18:00–21:00 every day but Sunday). Used for 가동률 only. */
  operating: INQUIRY_CONFIG.staffed,
  /**
   * A booth session with no terminal event and nothing heard for this long is counted as
   * 「이탈(추정)」. Longer than any idle reset (KIOSK_CONFIG.idleResetSeconds) plus a beat.
   */
  abandonAfterMs: 15 * 60_000,
  /** The booth's analytics queue (localStorage): events kept at most. Oldest speed samples go first. */
  boothQueueMax: 600,
  /** Rows one analytics read may load. A larger range says 「일부만 집계」 instead of guessing. */
  maxRows: { photos: 50_000, events: 200_000, audit: 50_000, threads: 1_000 },
  /** Range a staff query may cover. */
  maxRangeDays: 120,
  /** Completed sessions needed before a median cycle time (and the capacity estimate) is shown. */
  minCycleSample: 10,
  /**
   * The 「영역별 상태」 lines on /admin/analytics: where a number turns 주의 or 확인 필요.
   * These are the organiser's working targets, not facts about the booth: change them here and
   * the page, the report and the tests follow. A line with too small a sample says 「판단 보류」.
   */
  health: {
    /** QR reached ÷ sessions that ended (completed, cancelled or left). */
    boothFlow: { good: 0.8, warn: 0.6 },
    /** QR success after the photos were chosen. */
    qrSuccess: { good: 0.97, warn: 0.9 },
    /** Review wait P90 (consent → first decision), minutes. */
    reviewWaitP90Min: { good: 10, warn: 30 },
    /** Worst kiosk's uptime in opening hours. */
    uptime: { good: 0.95, warn: 0.85 },
    /** Booth photos whose booth journey was reported. */
    coverage: { good: 0.9, warn: 0.7 },
  },
  /** Cells with fewer sessions than this are shown as 「<5」 in exports and the explorer. */
  smallCell: 5,
  /**
   * Raw analytics events are deleted this many days after they happened (rolling; the daily
   * retention run). For this event (ends 12-25) the last raw events go in late March. Photo rows,
   * the audit log and their own retention are untouched: this only empties analytics_events.
   */
  rawRetentionDays: 90,
  /**
   * The kill switch: `ANALYTICS=off` stops all collection (the booth stops sending, the server
   * stores nothing). Pages then say so. Read leniently: anything but "off" is on.
   */
  enabled: () => (process.env.ANALYTICS ?? "").trim().toLowerCase() !== "off",
} as const;
