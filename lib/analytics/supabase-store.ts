import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createInquiryClient } from "@/lib/inquiry/supabase-store";
import type { AuditEvent } from "@/lib/storage/types";
import type { AnalyticsEvent } from "./events";
import type { AnalyticsStore } from "./store";
import { isEventType, type EventType } from "./taxonomy";

type Row = Record<string, unknown>;
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
const PAGE = 1000;

function toEvent(r: Row): AnalyticsEvent | null {
  if (!isEventType(r.type)) return null; // a type this build no longer knows: skipped, counted by DQ
  return {
    id: String(r.id),
    v: Number(r.schema_version),
    type: r.type,
    source: r.source === "server" ? "server" : "booth",
    occurredAt: iso(r.occurred_at)!,
    receivedAt: iso(r.received_at)!,
    seq: r.seq == null ? null : Number(r.seq),
    session: (r.session_hash as string | null) ?? null,
    kioskId: (r.kiosk_id as string | null) ?? null,
    photoId: (r.photo_id as string | null) ?? null,
    appBuild: (r.app_build as string | null) ?? null,
    meta: (r.meta as AnalyticsEvent["meta"]) ?? {},
    skewMs: r.skew_ms == null ? null : Number(r.skew_ms),
  };
}

/** `analytics_events` (migration 20261206120000). Service role only; RLS denies everyone else. */
export class SupabaseAnalyticsStore implements AnalyticsStore {
  readonly name = "supabase" as const;
  private readonly db: SupabaseClient;

  constructor(opts: { url: string; serviceRoleKey: string }) {
    this.db = createInquiryClient(opts);
  }

  async insert(events: AnalyticsEvent[]) {
    if (!events.length) return { inserted: 0, duplicates: 0 };
    const rows = events.map((e) => ({
      id: e.id,
      schema_version: e.v,
      type: e.type,
      source: e.source,
      occurred_at: e.occurredAt,
      received_at: e.receivedAt,
      seq: e.seq,
      session_hash: e.session,
      kiosk_id: e.kioskId,
      photo_id: e.photoId,
      app_build: e.appBuild,
      meta: e.meta,
      skew_ms: e.skewMs,
    }));
    // ON CONFLICT (id) DO NOTHING: a resent batch is a no-op. `select` returns only new rows.
    const { data, error } = await this.db
      .from("analytics_events")
      .upsert(rows, { onConflict: "id", ignoreDuplicates: true })
      .select("id");
    if (error) throw new Error(`analytics: insert: ${error.message}`);
    const inserted = data?.length ?? 0;
    return { inserted, duplicates: events.length - inserted };
  }

  async list(fromIso: string, toIso: string, limit: number) {
    const out: AnalyticsEvent[] = [];
    for (let offset = 0; offset < limit; offset += PAGE) {
      const { data, error } = await this.db
        .from("analytics_events")
        .select("*")
        .gte("occurred_at", fromIso)
        .lt("occurred_at", toIso)
        .order("occurred_at", { ascending: true })
        .order("id", { ascending: true })
        .range(offset, Math.min(offset + PAGE, limit) - 1);
      if (error) throw new Error(`analytics: list: ${error.message}`);
      for (const r of data ?? []) {
        const e = toEvent(r as Row);
        if (e) out.push(e);
      }
      if (!data || data.length < PAGE) break;
    }
    return out;
  }

  async purgeBefore(beforeIso: string) {
    const { data, error } = await this.db
      .from("analytics_events")
      .delete()
      .lt("occurred_at", beforeIso)
      .select("id");
    if (error) throw new Error(`analytics: purge: ${error.message}`);
    return data?.length ?? 0;
  }

  async photoIdsOfType(type: EventType, sinceIso: string) {
    const out = new Set<string>();
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await this.db
        .from("analytics_events")
        .select("id, photo_id")
        .eq("type", type)
        .gte("occurred_at", sinceIso)
        .order("id", { ascending: true })
        .range(offset, offset + PAGE - 1);
      if (error) throw new Error(`analytics: photo ids: ${error.message}`);
      for (const r of (data ?? []) as Row[]) if (r.photo_id) out.add(String(r.photo_id));
      if (!data || data.length < PAGE) return out;
    }
  }

  async summary() {
    const [count, last, first] = await Promise.all([
      this.db.from("analytics_events").select("id", { count: "exact", head: true }),
      this.db
        .from("analytics_events")
        .select("received_at")
        .order("received_at", { ascending: false })
        .limit(1),
      this.db
        .from("analytics_events")
        .select("occurred_at")
        .order("occurred_at", { ascending: true })
        .limit(1),
    ]);
    for (const r of [count, last, first])
      if (r.error) throw new Error(`analytics: summary: ${r.error.message}`);
    return {
      rows: count.count ?? 0,
      lastReceivedAt: iso((last.data?.[0] as Row | undefined)?.received_at),
      firstOccurredAt: iso((first.data?.[0] as Row | undefined)?.occurred_at),
    };
  }

  /** Photo audit rows from `sinceIso` on, oldest first, paged (read-only; for lib/analytics/facts.ts). */
  async photoAuditSince(sinceIso: string, cap: number) {
    const rows: AuditEvent[] = [];
    for (let offset = 0; offset < cap; offset += PAGE) {
      const { data, error } = await this.db
        .from("audit_events")
        .select(
          "id, occurred_at, actor_type, action, subject_type, subject_id, from_state, to_state",
        )
        .eq("subject_type", "photo")
        .gte("occurred_at", sinceIso)
        .order("id", { ascending: true })
        .range(offset, Math.min(offset + PAGE, cap) - 1);
      if (error) throw new Error(`analytics: audit: ${error.message}`);
      for (const r of (data ?? []) as Row[])
        rows.push({
          id: Number(r.id),
          occurredAt: iso(r.occurred_at)!,
          actorType: r.actor_type as AuditEvent["actorType"],
          actorId: null,
          action: String(r.action),
          subjectType: "photo",
          subjectId: String(r.subject_id),
          fromState: (r.from_state as string | null) ?? null,
          toState: (r.to_state as string | null) ?? null,
          note: null,
          details: {},
        });
      if (!data || data.length < PAGE) return { rows, truncated: false };
    }
    return { rows, truncated: true };
  }
}
