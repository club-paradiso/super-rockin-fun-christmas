import {
  BOOTH_EVENT_TYPES,
  EVENT_SPECS,
  SCHEMA_VERSION,
  cleanMeta,
  isEventType,
  type EventSource,
  type EventType,
} from "./taxonomy";

/**
 * One stored analytics event. Pseudonymous at most: `session` is a one-way hash of the booth
 * session id (the raw id is never stored here), `photoId` is the internal row id (not a token,
 * opens nothing). No IP, no user agent, no name, no free text.
 */
export interface AnalyticsEvent {
  /** Idempotency key: the booth's own uuid, or a deterministic id for server roll-ups. */
  id: string;
  v: number;
  type: EventType;
  source: EventSource;
  /** When it happened, by the observer's clock (corrected on the booth, see `skewMs`). */
  occurredAt: string;
  /** When the server stored it. */
  receivedAt: string;
  /** The booth's own counter since its page loaded (ordering inside one page); null for server. */
  seq: number | null;
  /** sha256 of the booth session id, 32 hex characters; null when the event has none. */
  session: string | null;
  kioskId: string | null;
  photoId: string | null;
  appBuild: string | null;
  meta: Record<string, string | number | boolean>;
  /**
   * Booth events: the booth's clock minus the server's at the beat that carried it (ms), null
   * when not known. Kept so Data Quality can show drift; `occurredAt` is NOT shifted by it.
   */
  skewMs: number | null;
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Events one heartbeat may carry. The booth keeps the rest for the next beat. */
export const MAX_BATCH = 200;
/** A booth event claiming to be older than this is stored but flagged late (Data Quality). */
export const LATE_AFTER_MS = 10 * 60_000;
/** A booth event from further in the future than this is refused (a broken clock). */
export const MAX_FUTURE_MS = 5 * 60_000;
/** …or older than this (a queue kept far too long, or a broken clock). */
export const MAX_AGE_MS = 14 * 24 * 3_600_000;

export type RejectReason =
  "shape" | "type" | "id" | "time" | "future" | "too_old" | "session" | "batch_overflow";

export interface BoothBatchResult {
  events: AnalyticsEvent[];
  /** Ids of everything handled (stored or refused for good): the booth may forget them. */
  handled: string[];
  rejected: Partial<Record<RejectReason, number>>;
}

/**
 * A heartbeat's `analytics` field → events ready to store. Never throws: anything malformed is
 * counted by reason and dropped. `hashSession` is injected (node:crypto on the server).
 */
export function parseBoothBatch(
  raw: unknown,
  ctx: {
    nowMs: number;
    kioskId: string | null;
    appBuild: string | null;
    /** The booth's `Date.now()` when it sent the beat, for the clock-skew estimate. */
    boothNowMs: number | null;
    hashSession: (sessionId: string) => string;
  },
): BoothBatchResult {
  const result: BoothBatchResult = { events: [], handled: [], rejected: {} };
  const reject = (reason: RejectReason, id?: unknown) => {
    result.rejected[reason] = (result.rejected[reason] ?? 0) + 1;
    if (typeof id === "string" && UUID.test(id)) result.handled.push(id);
  };
  if (!Array.isArray(raw)) return result;
  const skewMs =
    ctx.boothNowMs !== null && Number.isFinite(ctx.boothNowMs)
      ? Math.round(ctx.boothNowMs - ctx.nowMs)
      : null;
  const receivedAt = new Date(ctx.nowMs).toISOString();
  raw.forEach((item, index) => {
    if (index >= MAX_BATCH) return reject("batch_overflow");
    if (!item || typeof item !== "object") return reject("shape");
    const e = item as Record<string, unknown>;
    if (typeof e.id !== "string" || !UUID.test(e.id)) return reject("id");
    if (!isEventType(e.type) || !BOOTH_EVENT_TYPES.includes(e.type)) return reject("type", e.id);
    const at = typeof e.at === "number" ? e.at : NaN;
    if (!Number.isFinite(at)) return reject("time", e.id);
    // The booth's timestamps are its own clock; judge them against its clock at sending time.
    const ref = ctx.boothNowMs ?? ctx.nowMs;
    if (at - ref > MAX_FUTURE_MS) return reject("future", e.id);
    if (ref - at > MAX_AGE_MS) return reject("too_old", e.id);
    const spec = EVENT_SPECS[e.type];
    let session: string | null = null;
    if (spec.session) {
      if (typeof e.session !== "string" || !UUID.test(e.session)) return reject("session", e.id);
      session = ctx.hashSession(e.session.toLowerCase());
    }
    const seq =
      typeof e.seq === "number" && Number.isInteger(e.seq) && e.seq >= 0 && e.seq < 1e9
        ? e.seq
        : null;
    result.events.push({
      id: e.id.toLowerCase(),
      v: SCHEMA_VERSION,
      type: e.type,
      source: "booth",
      occurredAt: new Date(at).toISOString(),
      receivedAt,
      seq,
      session,
      kioskId: ctx.kioskId,
      photoId: null,
      appBuild: ctx.appBuild,
      meta: cleanMeta(e.type, e.meta),
      skewMs,
    });
    result.handled.push(e.id);
  });
  return result;
}

/** A server-observed event (the caller has already decided it is one of its own kinds). */
export function serverEvent(input: {
  id: string;
  type: EventType;
  at: Date;
  session?: string | null;
  kioskId?: string | null;
  photoId?: string | null;
  appBuild?: string | null;
  meta?: Record<string, unknown>;
}): AnalyticsEvent {
  const iso = input.at.toISOString();
  return {
    id: input.id,
    v: SCHEMA_VERSION,
    type: input.type,
    source: "server",
    occurredAt: iso,
    receivedAt: iso,
    seq: null,
    session: input.session ?? null,
    kioskId: input.kioskId ?? null,
    photoId: input.photoId ?? null,
    appBuild: input.appBuild ?? null,
    meta: cleanMeta(input.type, input.meta ?? {}),
    skewMs: null,
  };
}

export function isLate(e: AnalyticsEvent): boolean {
  // A later server-side headcount is intentional backfill, not delayed delivery.
  return (
    e.type !== "photo_people_counted" &&
    Date.parse(e.receivedAt) - Date.parse(e.occurredAt) > LATE_AFTER_MS
  );
}
