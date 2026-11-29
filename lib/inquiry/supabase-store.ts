import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { InquiryStore, PurgeResult, ThreadPatch } from "./store";
import type {
  DeletionRequest,
  Faq,
  HandoffReason,
  Incident,
  IncidentKind,
  InquiryLang,
  Message,
  NewMessage,
  SystemCode,
  Thread,
  ThreadStatus,
} from "./types";

/**
 * `fetch` for this store's client. Inside one page render Next.js answers a repeated GET of the
 * same address from the first answer (React's request de-duplication,
 * next/dist/server/lib/dedupe-fetch.js), so "read the FAQ, find it empty, seed it, read it again"
 * got the first, empty answer back: the first visitor of a new deployment saw no FAQ at all
 * (found by the Supabase E2E run of 2026-11-29; the memory store makes no requests and never
 * showed it). A request that carries a signal is never de-duplicated, which is the documented
 * way out, and `no-store` keeps the data cache away as well: this store is read after it is
 * written, within one request, all the time.
 */
export function freshFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return fetch(input, {
    ...init,
    cache: "no-store",
    signal: init?.signal ?? new AbortController().signal,
  });
}

/** The service-role client for 문의 채팅: like the photo backend's, with `freshFetch`. */
export function createInquiryClient(opts: { url: string; serviceRoleKey: string }): SupabaseClient {
  return createClient(opts.url, opts.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: freshFetch, headers: { "x-client-info": "follow-the-lights-server" } },
  });
}

type Row = Record<string, unknown>;

function fail(what: string, error: { message: string }): never {
  throw new Error(`inquiry: ${what}: ${error.message}`);
}

const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

function toFaq(r: Row): Faq {
  return {
    id: String(r.id),
    sort: Number(r.sort),
    hidden: r.hidden === true,
    question: { ko: String(r.question_ko), en: String(r.question_en ?? "") },
    answer: { ko: String(r.answer_ko ?? ""), en: String(r.answer_en ?? "") },
    updatedAt: iso(r.updated_at)!,
    updatedBy: String(r.updated_by),
  };
}

function toThread(r: Row): Thread {
  return {
    id: String(r.id),
    number: Number(r.number),
    tokenHash: String(r.token_hash),
    lang: r.lang as InquiryLang,
    status: r.status as ThreadStatus,
    reason: (r.reason as HandoffReason | null) ?? null,
    misses: Number(r.misses ?? 0),
    deletion: (r.deletion as DeletionRequest | null) ?? null,
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
    lastVisitorAt: iso(r.last_visitor_at),
    handoffAt: iso(r.handoff_at),
    firstStaffAt: iso(r.first_staff_at),
    remindedAt: iso(r.reminded_at),
    closedAt: iso(r.closed_at),
  };
}

function toMessage(r: Row): Message {
  return {
    id: Number(r.id),
    threadId: String(r.thread_id),
    role: r.role as Message["role"],
    kind: r.kind as Message["kind"],
    body: String(r.body ?? ""),
    faqIds: (r.faq_ids as string[] | null) ?? [],
    code: (r.code as SystemCode | null) ?? null,
    attachmentPath: (r.attachment_path as string | null) ?? null,
    source: r.source as Message["source"],
    staffLabel: (r.staff_label as string | null) ?? null,
    externalId: (r.external_id as string | null) ?? null,
    createdAt: iso(r.created_at)!,
  };
}

/**
 * Supabase implementation (cloud). Written against the same contract as MemoryInquiryStore
 * (tests/helpers/inquiry-contract.ts runs both; this one in `npm run test:supabase`).
 */
export class SupabaseInquiryStore implements InquiryStore {
  readonly name = "supabase" as const;
  constructor(private readonly db: SupabaseClient) {}

  async listFaqs(): Promise<Faq[]> {
    const { data, error } = await this.db
      .from("inquiry_faqs")
      .select("*")
      .order("sort", { ascending: true })
      .order("id", { ascending: true });
    if (error) fail("list faqs", error);
    return ((data ?? []) as Row[]).map(toFaq);
  }

  async seedFaqs(faqs: Faq[]): Promise<void> {
    if (faqs.length === 0) return;
    // One request = one INSERT statement = one transaction: all the missing rows or none.
    const { error } = await this.db.from("inquiry_faqs").upsert(
      faqs.map((faq) => ({
        id: faq.id,
        sort: faq.sort,
        hidden: faq.hidden,
        question_ko: faq.question.ko,
        question_en: faq.question.en,
        answer_ko: faq.answer.ko,
        answer_en: faq.answer.en,
        updated_at: faq.updatedAt,
        updated_by: faq.updatedBy,
      })),
      { onConflict: "id", ignoreDuplicates: true },
    );
    if (error) fail("seed faqs", error);
  }

  async saveFaq(faq: Faq): Promise<Faq> {
    const { data, error } = await this.db
      .from("inquiry_faqs")
      .upsert({
        id: faq.id,
        sort: faq.sort,
        hidden: faq.hidden,
        question_ko: faq.question.ko,
        question_en: faq.question.en,
        answer_ko: faq.answer.ko,
        answer_en: faq.answer.en,
        updated_at: faq.updatedAt,
        updated_by: faq.updatedBy,
      })
      .select("*")
      .single();
    if (error) fail("save faq", error);
    return toFaq(data as Row);
  }

  async deleteFaq(id: string): Promise<boolean> {
    const { data, error } = await this.db.from("inquiry_faqs").delete().eq("id", id).select("id");
    if (error) fail("delete faq", error);
    return (data ?? []).length > 0;
  }

  async reorderFaqs(ids: string[], nowIso: string): Promise<void> {
    const all = await this.listFaqs();
    const known = new Set(all.map((f) => f.id));
    const order = [
      ...ids.filter((id) => known.has(id)),
      ...all.map((f) => f.id).filter((id) => !ids.includes(id)),
    ];
    for (const [i, id] of order.entries()) {
      if (all.find((f) => f.id === id)!.sort === i) continue;
      const { error } = await this.db
        .from("inquiry_faqs")
        .update({ sort: i, updated_at: nowIso })
        .eq("id", id);
      if (error) fail("reorder faqs", error);
    }
  }

  async createThread(input: {
    id: string;
    tokenHash: string;
    lang: InquiryLang;
    nowIso: string;
  }): Promise<Thread> {
    const { data, error } = await this.db
      .from("inquiry_threads")
      .insert({
        id: input.id,
        token_hash: input.tokenHash,
        lang: input.lang,
        created_at: input.nowIso,
        updated_at: input.nowIso,
      })
      .select("*")
      .single();
    if (error) fail("create thread", error);
    return toThread(data as Row);
  }

  async threadByToken(tokenHash: string): Promise<Thread | null> {
    const { data, error } = await this.db
      .from("inquiry_threads")
      .select("*")
      .eq("token_hash", tokenHash)
      .maybeSingle();
    if (error) fail("thread by token", error);
    return data ? toThread(data as Row) : null;
  }

  async thread(id: string): Promise<Thread | null> {
    const { data, error } = await this.db
      .from("inquiry_threads")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) fail("thread", error);
    return data ? toThread(data as Row) : null;
  }

  async listThreads(filter: { statuses?: ThreadStatus[]; limit: number }): Promise<Thread[]> {
    let q = this.db.from("inquiry_threads").select("*");
    if (filter.statuses) q = q.in("status", filter.statuses);
    const { data, error } = await q
      .order("updated_at", { ascending: false })
      .order("number", { ascending: false })
      .limit(filter.limit);
    if (error) fail("list threads", error);
    return ((data ?? []) as Row[]).map(toThread);
  }

  async patchThread(
    id: string,
    patch: ThreadPatch,
    nowIso: string,
    onlyFrom?: ThreadStatus[],
  ): Promise<Thread | null> {
    const row: Row = { updated_at: nowIso };
    if (patch.status !== undefined) row.status = patch.status;
    if (patch.reason !== undefined) row.reason = patch.reason;
    if (patch.misses !== undefined) row.misses = patch.misses;
    if (patch.lang !== undefined) row.lang = patch.lang;
    if (patch.deletion !== undefined) row.deletion = patch.deletion;
    if (patch.lastVisitorAt !== undefined) row.last_visitor_at = patch.lastVisitorAt;
    if (patch.handoffAt !== undefined) row.handoff_at = patch.handoffAt;
    if (patch.firstStaffAt !== undefined) row.first_staff_at = patch.firstStaffAt;
    if (patch.closedAt !== undefined) row.closed_at = patch.closedAt;
    let q = this.db.from("inquiry_threads").update(row).eq("id", id);
    if (onlyFrom) q = q.in("status", onlyFrom);
    const { data, error } = await q.select("*");
    if (error) fail("patch thread", error);
    const rows = (data ?? []) as Row[];
    return rows[0] ? toThread(rows[0]) : null;
  }

  async claimReminders(beforeIso: string, nowIso: string): Promise<Thread[]> {
    const { data, error } = await this.db.rpc("ftl_inquiry_claim_reminders", {
      p_before: beforeIso,
      p_now: nowIso,
    });
    if (error) fail("claim reminders", error);
    return ((data ?? []) as Row[]).map(toThread);
  }

  async addMessage(input: NewMessage): Promise<Message | null> {
    const { data, error } = await this.db.rpc("ftl_inquiry_add_message", {
      p_thread_id: input.threadId,
      p_role: input.role,
      p_kind: input.kind ?? "text",
      p_body: input.body ?? "",
      p_faq_ids: input.faqIds ?? [],
      p_code: input.code ?? null,
      p_attachment_path: input.attachmentPath ?? null,
      p_source: input.source,
      p_staff_label: input.staffLabel ?? null,
      p_external_id: input.externalId ?? null,
      p_now: input.nowIso,
    });
    if (error) fail("add message", error);
    const rows = (data ?? []) as Row[];
    return rows[0] ? toMessage(rows[0]) : null;
  }

  async messages(threadId: string, afterId = 0, limit = 500): Promise<Message[]> {
    const { data, error } = await this.db
      .from("inquiry_messages")
      .select("*")
      .eq("thread_id", threadId)
      .gt("id", afterId)
      .order("id", { ascending: true })
      .limit(limit);
    if (error) fail("messages", error);
    return ((data ?? []) as Row[]).map(toMessage);
  }

  async message(threadId: string, id: number): Promise<Message | null> {
    const { data, error } = await this.db
      .from("inquiry_messages")
      .select("*")
      .eq("thread_id", threadId)
      .eq("id", id)
      .maybeSingle();
    if (error) fail("message", error);
    return data ? toMessage(data as Row) : null;
  }

  async recent(threadId: string, limit: number): Promise<Message[]> {
    const { data, error } = await this.db
      .from("inquiry_messages")
      .select("*")
      .eq("thread_id", threadId)
      .order("id", { ascending: false })
      .limit(limit);
    if (error) fail("recent messages", error);
    return ((data ?? []) as Row[]).map(toMessage).reverse();
  }

  async linkAlert(input: {
    chatId: string;
    messageId: number;
    threadId: string;
    nowIso: string;
  }): Promise<void> {
    const { error } = await this.db.from("inquiry_alerts").upsert({
      chat_id: input.chatId,
      message_id: input.messageId,
      thread_id: input.threadId,
      created_at: input.nowIso,
    });
    if (error) fail("link alert", error);
  }

  async threadForAlert(chatId: string, messageId: number): Promise<string | null> {
    const { data, error } = await this.db
      .from("inquiry_alerts")
      .select("thread_id")
      .eq("chat_id", chatId)
      .eq("message_id", messageId)
      .maybeSingle();
    if (error) fail("thread for alert", error);
    return data ? String((data as Row).thread_id) : null;
  }

  async addIncident(input: {
    kind: IncidentKind;
    code: string;
    threadId: string | null;
    nowIso: string;
  }): Promise<void> {
    const { error } = await this.db.from("inquiry_incidents").insert({
      kind: input.kind,
      code: input.code.slice(0, 80),
      thread_id: input.threadId,
      at: input.nowIso,
    });
    if (error) fail("add incident", error);
  }

  async incidents(sinceIso: string, limit: number): Promise<Incident[]> {
    const { data, error } = await this.db
      .from("inquiry_incidents")
      .select("*")
      .gte("at", sinceIso)
      .order("id", { ascending: false })
      .limit(limit);
    if (error) fail("incidents", error);
    return ((data ?? []) as Row[]).map((r) => ({
      id: Number(r.id),
      kind: r.kind as IncidentKind,
      code: String(r.code),
      threadId: (r.thread_id as string | null) ?? null,
      at: iso(r.at)!,
    }));
  }

  async bumpAiUsage(day: string): Promise<number> {
    const { data, error } = await this.db.rpc("ftl_inquiry_bump_usage", { p_day: day });
    if (error) fail("bump usage", error);
    return Number(data);
  }

  async purge(beforeIso: string): Promise<PurgeResult> {
    const { data, error } = await this.db.rpc("ftl_inquiry_purge", { p_before: beforeIso });
    if (error) fail("purge", error);
    const row = ((data ?? []) as Row[])[0];
    return {
      threads: Number(row?.threads ?? 0),
      attachments: ((row?.attachments as string[] | null) ?? []).filter(Boolean),
    };
  }
}
