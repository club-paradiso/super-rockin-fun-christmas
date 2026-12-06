import "server-only";
import { ANALYTICS_CONFIG } from "@/config/analytics";
import { cardOfFrame } from "@/config/frames/v2";
import { isMobilePhoto } from "@/config/mobile";
import { getInquiry } from "@/lib/inquiry/server";
import { getBackend } from "@/lib/storage/server";
import type { AuditEvent, KioskRow, PhotoRow, StorageBackend } from "@/lib/storage/types";
import type { AnalyticsEvent } from "./events";
import { analyticsEnabled, getAnalyticsStore, hashSession } from "./server";
import type { Range } from "./time";
import type { PhotoFact, ModerationFact, ThreadFact, Facts } from "./model";

/**
 * Loads what one analytics read needs, from the data the system ALREADY keeps (photo rows, the
 * audit log, 문의 conversations, kiosk rows) plus the PROJECT INSIGHT events. Read-only. Every
 * source is paged and capped (config/analytics.ts `maxRows`); a source that hit its cap is
 * marked `truncated` and the pages say 「일부만 집계」 rather than show a smaller number as whole.
 * A source that fails is marked `failed`: its figures are shown as unavailable, never as 0.
 */

const PAGE = 1000;

/** Photo rows created in [from, to), oldest first, paged on created_at (Supabase caps a page). */
async function photosIn(backend: StorageBackend, range: Range, cap: number) {
  const out: PhotoRow[] = [];
  const seen = new Set<string>();
  let since = range.from.toISOString();
  for (;;) {
    const page = await backend.photos.list({
      since,
      before: range.to.toISOString(),
      oldestFirst: true,
      limit: PAGE,
    });
    let added = 0;
    for (const p of page) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      out.push(p);
      added++;
    }
    if (out.length >= cap) return { rows: out.slice(0, cap), truncated: true };
    if (page.length < PAGE || added === 0) return { rows: out, truncated: false };
    since = page[page.length - 1]!.createdAt;
  }
}

export function toPhotoFact(p: PhotoRow): PhotoFact {
  return {
    id: p.id,
    session: hashSession(p.sessionId),
    kioskId: p.kioskId,
    frameId: p.frameId,
    card: isMobilePhoto(p) ? null : (cardOfFrame(p.frameId)?.id ?? null),
    source: isMobilePhoto(p) ? "mobile" : "booth",
    createdAt: p.createdAt,
    wallConsent: p.wallConsent,
    wallPublic: p.wallPublic,
    status: p.moderationStatus,
    ai: p.ai
      ? {
          status: p.ai.status,
          latencyMs: p.ai.latencyMs,
          queuedAt: p.ai.queuedAt,
          reviewedAt: p.ai.reviewedAt,
        }
      : null,
    hasVideo: p.videoMime !== null,
    hashed: p.contentSha256 !== null,
  };
}

const MODERATION_ACTIONS = new Set([
  "approve",
  "reject",
  "hide",
  "unhide",
  "reopen",
  "delete",
  "ai_approve",
  "guest_consent_yes",
  "guest_consent_no",
  "guest_consent_direct",
  "mobile_upload_consent",
  "wall_show_now",
  "rotate_token",
]);

function toModerationFact(a: AuditEvent): ModerationFact | null {
  if (a.subjectType !== "photo" || !MODERATION_ACTIONS.has(a.action)) return null;
  return {
    photoId: a.subjectId,
    at: a.occurredAt,
    action: a.action,
    toState: a.toState,
    actorType: a.actorType,
  };
}

/**
 * Photo audit rows from `sinceIso` on. The memory/local audit log is read whole (it is in
 * memory already); Supabase is read straight from `audit_events`, paged, by the analytics store.
 */
async function auditSince(backend: StorageBackend, sinceIso: string, cap: number) {
  const store = getAnalyticsStore();
  if (store.name === "supabase" && "photoAuditSince" in store) {
    return (
      store as unknown as {
        photoAuditSince(s: string, c: number): Promise<{ rows: AuditEvent[]; truncated: boolean }>;
      }
    ).photoAuditSince(sinceIso, cap);
  }
  const rows = await backend.audit.list({ subjectType: "photo", limit: cap });
  return { rows: rows.filter((a) => a.occurredAt >= sinceIso), truncated: rows.length >= cap };
}

function toThreadFact(t: {
  id: string;
  status: string;
  reason: string | null;
  createdAt: string;
  handoffAt: string | null;
  firstStaffAt: string | null;
  closedAt: string | null;
  deletion: unknown;
}): ThreadFact {
  return {
    id: t.id,
    status: t.status,
    reason: t.reason,
    createdAt: t.createdAt,
    handoffAt: t.handoffAt,
    firstStaffAt: t.firstStaffAt,
    closedAt: t.closedAt,
    deletionRequested: t.deletion !== null,
  };
}

async function settle<T>(work: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  try {
    return { ok: true, value: await work() };
  } catch {
    return { ok: false };
  }
}

export async function loadFacts(range: Range, now = new Date()): Promise<Facts> {
  const backend = getBackend();
  const caps = ANALYTICS_CONFIG.maxRows;
  const store = getAnalyticsStore();
  const [photos, events, threads, kiosks, exposures, summary] = await Promise.all([
    settle(() => photosIn(backend, range, caps.photos)),
    settle(() => store.list(range.from.toISOString(), range.to.toISOString(), caps.events + 1)),
    settle(() => getInquiry().threadsForAnalytics(caps.threads)),
    settle(() => backend.kiosks.list()),
    settle(() => backend.wall.exposures()),
    settle(() => store.summary()),
  ]);
  const photoRows = photos.ok ? photos.value.rows : [];
  // The audit rows that can belong to these photos: from the range's start to now (a photo
  // taken on the last day may be approved after the range ends).
  const audit = await settle(() => auditSince(backend, range.from.toISOString(), caps.audit));
  const ids = new Set(photoRows.map((p) => p.id));
  const eventRows: AnalyticsEvent[] = events.ok ? events.value.slice(0, caps.events) : [];
  return {
    range: { from: range.from.toISOString(), to: range.to.toISOString() },
    generatedAt: now.toISOString(),
    analyticsEnabled: analyticsEnabled(),
    storeName: store.name,
    photos: photoRows.map(toPhotoFact),
    moderation: audit.ok
      ? audit.value.rows
          .map(toModerationFact)
          .filter((m): m is ModerationFact => !!m && ids.has(m.photoId))
      : [],
    events: eventRows,
    threads: threads.ok
      ? threads.value
          .slice(0, caps.threads)
          .map(toThreadFact)
          .filter(
            (t) => t.createdAt >= range.from.toISOString() && t.createdAt < range.to.toISOString(),
          )
      : [],
    kiosks: kiosks.ok
      ? kiosks.value.map((k: KioskRow) => ({
          id: k.id,
          label: k.label,
          revoked: k.revokedAt !== null,
          heartbeatAt: k.heartbeatAt,
          queueDepth: k.queueDepth,
          cameraState: k.cameraState,
        }))
      : [],
    exposures: exposures.ok ? exposures.value : null,
    store: summary.ok ? summary.value : null,
    sources: {
      photos: photos.ok ? (photos.value.truncated ? "truncated" : "ok") : "failed",
      audit: audit.ok ? (audit.value.truncated ? "truncated" : "ok") : "failed",
      events: !analyticsEnabled()
        ? "disabled"
        : events.ok
          ? events.value.length > caps.events
            ? "truncated"
            : "ok"
          : "failed",
      threads: threads.ok ? (threads.value.length >= caps.threads ? "truncated" : "ok") : "failed",
      kiosks: kiosks.ok ? "ok" : "failed",
    },
  };
}
