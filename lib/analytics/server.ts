import "server-only";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { ANALYTICS_CONFIG } from "@/config/analytics";
import { getServerConfig } from "@/lib/server/env";
import { logEvent } from "@/lib/server/log";
import {
  parseBoothBatch,
  serverEvent,
  type AnalyticsEvent,
  type BoothBatchResult,
  type RejectReason,
} from "./events";
import { FileAnalyticsStore, MemoryAnalyticsStore, type AnalyticsStore } from "./store";
import { SupabaseAnalyticsStore } from "./supabase-store";
import type { EventType } from "./taxonomy";

/**
 * PROJECT INSIGHT wiring. The one rule here: NOTHING in this file may fail, delay or change a
 * guest's flow. Server events are fire-and-forget (never awaited by a route), booth batches
 * ride on the heartbeat that is sent anyway, and every error becomes a log line and a counter.
 */

interface Health {
  /** Since this process started. */
  startedAt: string;
  accepted: number;
  duplicates: number;
  rejected: Partial<Record<RejectReason, number>>;
  writeFailures: number;
  lastWriteFailureAt: string | null;
  lastWriteError: string | null;
  lastIngestAt: string | null;
}

type Globals = typeof globalThis & {
  __ftlAnalytics?: { store: AnalyticsStore; health: Health };
};

function build(): NonNullable<Globals["__ftlAnalytics"]> {
  const config = getServerConfig();
  const store: AnalyticsStore =
    config.store === "supabase" && config.supabase
      ? new SupabaseAnalyticsStore(config.supabase)
      : new FileAnalyticsStore(
          path.resolve(
            /* turbopackIgnore: true */ process.cwd(),
            config.localDataDir,
            "analytics.json",
          ),
        );
  return { store, health: freshHealth() };
}

function freshHealth(): Health {
  return {
    startedAt: new Date().toISOString(),
    accepted: 0,
    duplicates: 0,
    rejected: {},
    writeFailures: 0,
    lastWriteFailureAt: null,
    lastWriteError: null,
    lastIngestAt: null,
  };
}

function wiring() {
  const g = globalThis as Globals;
  g.__ftlAnalytics ??= build();
  return g.__ftlAnalytics;
}

export const analyticsEnabled = () => ANALYTICS_CONFIG.enabled();
export const getAnalyticsStore = (): AnalyticsStore => wiring().store;
export const analyticsHealth = (): Health => wiring().health;

/**
 * One-way: the booth session id → the key analytics keeps. Unsalted on purpose: the server can
 * hash a photo row's own session id to join a funnel to the stored photo, and session ids are
 * random uuids (122 bits), so the hash reveals nothing by guessing.
 */
export function hashSession(sessionId: string): string {
  return createHash("sha256")
    .update(`ftl-analytics-v1:${sessionId.toLowerCase()}`)
    .digest("hex")
    .slice(0, 32);
}

async function write(events: AnalyticsEvent[]) {
  const health = wiring().health;
  try {
    const r = await wiring().store.insert(events);
    health.accepted += r.inserted;
    health.duplicates += r.duplicates;
    health.lastIngestAt = new Date().toISOString();
    return r;
  } catch (err) {
    health.writeFailures++;
    health.lastWriteFailureAt = new Date().toISOString();
    health.lastWriteError = (err as Error).message.slice(0, 160);
    logEvent("analytics_write_failed", { message: health.lastWriteError }, "warn");
    return null;
  }
}

/**
 * A server-observed event. Returns at once; the write happens in the background and can only
 * ever produce a log line. Callers pass ids and codes, never a token or a link.
 */
export function recordServerEvent(input: {
  type: EventType;
  id?: string;
  sessionId?: string | null;
  kioskId?: string | null;
  photoId?: string | null;
  meta?: Record<string, unknown>;
  at?: Date;
}): void {
  if (!analyticsEnabled()) return;
  try {
    const event = serverEvent({
      id: input.id ?? randomUUID(),
      type: input.type,
      at: input.at ?? new Date(),
      session: input.sessionId ? hashSession(input.sessionId) : null,
      kioskId: input.kioskId ?? null,
      photoId: input.photoId ?? null,
      appBuild: getServerConfig().appBuild,
      meta: input.meta,
    });
    void write([event]);
  } catch (err) {
    logEvent("analytics_event_failed", { message: (err as Error).message }, "warn");
  }
}

/** Minute roll-up of a kiosk's heartbeat: the same minute twice is one row (deterministic id). */
export function recordHeartbeat(kioskId: string, at: Date, queueDepth: number, camera: string) {
  const minute = Math.floor(at.getTime() / 60_000);
  recordServerEvent({
    type: "kiosk_heartbeat",
    id: `hb:${kioskId.toLowerCase()}:${minute}`,
    kioskId,
    at: new Date(minute * 60_000),
    meta: { queueDepth, camera },
  });
}

/**
 * The booth's queued events, carried by a heartbeat. Awaited by the heartbeat route (the booth
 * forgets only what the server acknowledged), but bounded: a store that does not answer within
 * `timeoutMs` acknowledges nothing and the booth keeps its queue for the next beat.
 */
export async function ingestBoothBatch(
  raw: unknown,
  ctx: { kioskId: string | null; boothNowMs: number | null },
  timeoutMs = 2_500,
): Promise<{ handled: string[]; result: BoothBatchResult } | null> {
  if (!analyticsEnabled() || raw === undefined) return null;
  const health = wiring().health;
  const result = parseBoothBatch(raw, {
    nowMs: Date.now(),
    kioskId: ctx.kioskId,
    appBuild: getServerConfig().appBuild,
    boothNowMs: ctx.boothNowMs,
    hashSession,
  });
  for (const [reason, n] of Object.entries(result.rejected))
    health.rejected[reason as RejectReason] = (health.rejected[reason as RejectReason] ?? 0) + n!;
  if (Object.keys(result.rejected).length)
    logEvent("analytics_rejected", { kioskId: ctx.kioskId ?? "dev", ...result.rejected }, "warn");
  if (!result.events.length) return { handled: result.handled, result };
  const written = await Promise.race([
    write(result.events),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs).unref?.()),
  ]);
  // Not written (or not in time): acknowledge only what was refused for good, keep the rest.
  if (!written) {
    const kept = new Set(result.events.map((e) => e.id));
    return { handled: result.handled.filter((id) => !kept.has(id)), result };
  }
  return { handled: result.handled, result };
}

/**
 * Raw-event retention (config `rawRetentionDays`), on the daily retention run (cloud cron, hub
 * timer). Runs even with ANALYTICS=off, so switching collection off never keeps old rows longer.
 * Never throws; a failure is a log line and the next run tries again.
 */
export async function purgeAnalyticsEvents(now = new Date()): Promise<number | null> {
  const cutoff = new Date(now.getTime() - ANALYTICS_CONFIG.rawRetentionDays * 86_400_000);
  try {
    const n = await getAnalyticsStore().purgeBefore(cutoff.toISOString());
    if (n) logEvent("analytics_retention", { deleted: n, before: cutoff.toISOString() });
    return n;
  } catch (err) {
    logEvent("analytics_retention_failed", { message: (err as Error).message }, "warn");
    return null;
  }
}

/** For tests only. */
export function resetAnalyticsForTests(store?: AnalyticsStore) {
  const g = globalThis as Globals;
  g.__ftlAnalytics = {
    store: store ?? new MemoryAnalyticsStore(),
    health: freshHealth(),
  };
}
