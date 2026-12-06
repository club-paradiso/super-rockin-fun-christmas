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
