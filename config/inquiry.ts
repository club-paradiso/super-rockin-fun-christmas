/**
 * 문의 채팅 (/help) knobs. Change here, not inside components or routes.
 *
 * The event dates and the staffed hours below are the organiser's own numbers (the brief of
 * 2026-11-29: CHRISTMAS VILLAGE 2026, 2026-11-28 to 2026-12-25 (end moved from 12-21 by the organiser on 2026-11-29), booth and wall 18:00 to 21:00
 * every day but Sunday, Asia/Seoul). Nothing else in this repository states them: the wall's
 * opening hours are a staff setting with no default (lib/wall/hours.ts). They decide two things
 * only: the "답변이 늦을 수 있어요" line outside staffed hours, and when chat records are deleted.
 * What guests are told about hours and dates is FAQ data (config/inquiry-faq.ts, then /admin).
 */
export const INQUIRY_CONFIG = {
  timeZone: "Asia/Seoul",
  event: {
    /** First and last day, as calendar days in `timeZone`. */
    start: "2026-11-28",
    end: "2026-12-25",
  },
  /** When staff are at the booth and answer quickly. Outside it the page says answers are slow. */
  staffed: {
    start: "18:00",
    end: "21:00",
    /** 0 = Sunday. */
    closedWeekdays: [0] as readonly number[],
  },
  /** One visitor message. Longer text is refused, not cut. */
  maxMessageChars: 500,
  /**
   * Visitor messages per conversation (counted in the database, so they hold across serverless
   * instances). The per-address limits are in lib/inquiry/server.ts and are generous on purpose:
   * the venue Wi-Fi puts every phone behind one address.
   */
  limits: {
    perMinute: 6,
    perHour: 40,
    perDay: 120,
    /** Screenshots per conversation. */
    attachments: 3,
  },
  /** Screenshot upload: bytes before re-encoding, and the long edge it is stored at. */
  attachment: { maxBytes: 4 * 1024 * 1024, longEdge: 1600 },
  /** How often the visitor's page asks for new messages. */
  pollMs: { open: 6_000, handoff: 1_500 },
  /** How often the staff console asks. */
  staffPollMs: 3_000,
  /** This many FAQ-outside questions in a row connects a person. */
  missesBeforeHandoff: 2,
  /** No staff answer this long after a handoff: remind staff once, tell the visitor "확인 중". */
  reminderAfterMs: 5 * 60_000,
  /** Chat records (and screenshots) are deleted this many days after the event ends. */
  retentionDaysAfterEvent: 30,
  /** Turns of the conversation the model is shown (visitor and automatic answers only). */
  aiHistoryTurns: 6,
  /** Longest automatic answer shown; a longer one is replaced by the FAQ's own text. */
  aiReplyMaxChars: 600,
  /** Photos offered to staff as candidates for one deletion request. */
  candidateLimit: 60,
} as const;

/** The hour blocks a visitor can pick when asking for a photo to be removed. */
export const DELETION_SLOTS = ["18", "19", "20", "unknown"] as const;
export type DeletionSlot = (typeof DELETION_SLOTS)[number];
