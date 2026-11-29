/**
 * The staff setting 「검수 재알림 대기 시간」 (settings.reviewAlertMinutes): minutes before a photo
 * still waiting for a person is announced again.
 */
export const REVIEW_ALERT_MINUTES = { min: 1, max: 120, default: 5 } as const;

/** A stored value read leniently: anything that is not a whole number in range is the default. */
export function readReviewAlertMinutes(raw: unknown): number {
  const n = typeof raw === "string" ? Number(raw) : raw;
  return typeof n === "number" &&
    Number.isInteger(n) &&
    n >= REVIEW_ALERT_MINUTES.min &&
    n <= REVIEW_ALERT_MINUTES.max
    ? n
    : REVIEW_ALERT_MINUTES.default;
}

/** Review alerts (lib/notify). Change here, not inside the code. Staff set the reminder pace. */
export const NOTIFY_CONFIG = {
  /** One Telegram request may take this long. */
  timeoutMs: 8_000,
  /** A failed send is tried again after this long (the next sweep that comes after it). */
  retryAfterMs: 60_000,
  /** At most one sweep per server instance this often (it rides on other requests). */
  sweepEveryMs: 20_000,
  /** At most this many messages per sweep (Telegram allows about 20 a minute to a group). */
  perSweep: 5,
  /**
   * A photo is announced again at most this many times. With the default 5 minutes: an hour of
   * reminders, then it waits quietly in /admin → 검수 (still first in the queue).
   */
  maxReminders: 12,
  /**
   * Photos waiting longer than this when alerts first see them (a backlog from before alerts were
   * switched on) are not announced one by one; /admin still lists them.
   */
  maxAgeMs: 24 * 3_600_000,
  /** Photos read per sweep. */
  scanLimit: 100,
} as const;
