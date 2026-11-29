import { FAQ_ID } from "./types";
import type {
  DeletionRequest,
  Faq,
  HandoffReason,
  Incident,
  IncidentKind,
  InquiryLang,
  Message,
  NewMessage,
  Thread,
  ThreadStatus,
} from "./types";

/**
 * Server-side state of 문의 채팅: FAQ entries, conversations, their messages, which Telegram
 * message belongs to which conversation, and a short list of failures staff must see.
 * One implementation per deployment kind, like Remote Camera:
 *  - MemoryInquiryStore: development, tests and the hub (one long-running Node process).
 *  - SupabaseInquiryStore: Vercel, where instances share nothing but the database.
 * The rules are in lib/inquiry/service.ts; a store only keeps rows and does the few things that
 * must be atomic (numbering, dedupe, claiming a reminder).
 */
export interface ThreadPatch {
  status?: ThreadStatus;
  reason?: HandoffReason | null;
  misses?: number;
  lang?: InquiryLang;
  deletion?: DeletionRequest | null;
  lastVisitorAt?: string;
  handoffAt?: string;
  firstStaffAt?: string;
  closedAt?: string;
}

export interface PurgeResult {
  threads: number;
  /** Object paths of the screenshots that belonged to the deleted conversations. */
  attachments: string[];
}

export interface InquiryStore {
  readonly name: "memory" | "supabase";

  listFaqs(): Promise<Faq[]>;
  /**
   * Add the entries whose id is not stored yet, ALL IN ONE STEP: either every missing entry is
   * there afterwards or (on an error) none of them is, and no reader ever sees half of them.
   * Entries already stored are left exactly as they are. This is how the first FAQ gets in: it
   * must not be a loop of single saves, which a cut-off request leaves half done for good.
   */
  seedFaqs(faqs: Faq[]): Promise<void>;
  /** Insert or replace by id. */
  saveFaq(faq: Faq): Promise<Faq>;
  deleteFaq(id: string): Promise<boolean>;
  /** `ids` in their new order; entries not named keep their place after them. */
  reorderFaqs(ids: string[], nowIso: string): Promise<void>;

  /** Assigns the next 상담 번호. */
  createThread(input: {
    id: string;
    tokenHash: string;
    lang: InquiryLang;
    nowIso: string;
  }): Promise<Thread>;
  threadByToken(tokenHash: string): Promise<Thread | null>;
  thread(id: string): Promise<Thread | null>;
  /** Newest activity first. */
  listThreads(filter: { statuses?: ThreadStatus[]; limit: number }): Promise<Thread[]>;
  /**
   * Change a conversation. With `onlyFrom` the change happens only while the status is one of
   * those (atomic), and null comes back when it is not: two staff closing at once close once.
   */
  patchThread(
    id: string,
    patch: ThreadPatch,
    nowIso: string,
    onlyFrom?: ThreadStatus[],
  ): Promise<Thread | null>;
  /**
   * Atomic: every conversation still `waiting` whose handoff is older than `beforeIso` and that
   * was never reminded gets `remindedAt = nowIso` and is returned, once, to one caller.
   */
  claimReminders(beforeIso: string, nowIso: string): Promise<Thread[]>;

  /** Null when `externalId` was already stored (a repeated delivery). */
  addMessage(input: NewMessage): Promise<Message | null>;
  /** Oldest first, ids above `afterId`. */
  messages(threadId: string, afterId?: number, limit?: number): Promise<Message[]>;
  message(threadId: string, id: number): Promise<Message | null>;
  /** The newest `limit` messages, oldest first. */
  recent(threadId: string, limit: number): Promise<Message[]>;

  /** A message our bot sent about a conversation: a reply to it is a reply to the visitor. */
  linkAlert(input: {
    chatId: string;
    messageId: number;
    threadId: string;
    nowIso: string;
  }): Promise<void>;
  threadForAlert(chatId: string, messageId: number): Promise<string | null>;

  addIncident(input: {
    kind: IncidentKind;
    code: string;
    threadId: string | null;
    nowIso: string;
  }): Promise<void>;
  incidents(sinceIso: string, limit: number): Promise<Incident[]>;

  /** Model calls made on `day` (YYYY-MM-DD) after counting this one. */
  bumpAiUsage(day: string): Promise<number>;

  /** Delete every conversation last touched before `beforeIso`, with everything that hangs on it. */
  purge(beforeIso: string): Promise<PurgeResult>;
}

/** In-memory implementation. Also the reference the Supabase one is held to. */
export class MemoryInquiryStore implements InquiryStore {
  readonly name = "memory" as const;
  private faqs = new Map<string, Faq>();
  private threads = new Map<string, Thread>();
  private byToken = new Map<string, string>();
  private msgs: Message[] = [];
  private external = new Set<string>();
  private alerts = new Map<string, string>();
  private incidentRows: Incident[] = [];
  private usage = new Map<string, number>();
  private threadSeq = 0;
  private msgSeq = 0;
  private incidentSeq = 0;

  async listFaqs(): Promise<Faq[]> {
    return [...this.faqs.values()]
      .sort((a, b) => a.sort - b.sort || a.id.localeCompare(b.id))
      .map((f) => structuredClone(f));
  }

  async seedFaqs(faqs: Faq[]): Promise<void> {
    // Checked first, stored after, with nothing awaited in between: all or nothing.
    for (const f of faqs) if (!FAQ_ID.test(f.id)) throw new Error(`inquiry: seed faqs: bad id`);
    for (const f of faqs) if (!this.faqs.has(f.id)) this.faqs.set(f.id, structuredClone(f));
  }

  async saveFaq(faq: Faq): Promise<Faq> {
    this.faqs.set(faq.id, structuredClone(faq));
    return structuredClone(faq);
  }

  async deleteFaq(id: string): Promise<boolean> {
    return this.faqs.delete(id);
  }

  async reorderFaqs(ids: string[], nowIso: string): Promise<void> {
    const rest = (await this.listFaqs()).map((f) => f.id).filter((id) => !ids.includes(id));
    [...ids.filter((id) => this.faqs.has(id)), ...rest].forEach((id, i) => {
      const f = this.faqs.get(id)!;
      if (f.sort !== i) this.faqs.set(id, { ...f, sort: i, updatedAt: nowIso });
    });
  }

  async createThread(input: {
    id: string;
    tokenHash: string;
    lang: InquiryLang;
    nowIso: string;
  }): Promise<Thread> {
    const thread: Thread = {
      id: input.id,
      number: ++this.threadSeq,
      tokenHash: input.tokenHash,
      lang: input.lang,
      status: "open",
      reason: null,
      misses: 0,
      deletion: null,
      createdAt: input.nowIso,
      updatedAt: input.nowIso,
      lastVisitorAt: null,
      handoffAt: null,
      firstStaffAt: null,
      remindedAt: null,
      closedAt: null,
    };
    this.threads.set(thread.id, thread);
    this.byToken.set(thread.tokenHash, thread.id);
    return structuredClone(thread);
  }

  async threadByToken(tokenHash: string): Promise<Thread | null> {
    const id = this.byToken.get(tokenHash);
    return id ? this.thread(id) : null;
  }

  async thread(id: string): Promise<Thread | null> {
    const t = this.threads.get(id);
    return t ? structuredClone(t) : null;
  }

  async listThreads(filter: { statuses?: ThreadStatus[]; limit: number }): Promise<Thread[]> {
    return [...this.threads.values()]
      .filter((t) => !filter.statuses || filter.statuses.includes(t.status))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.number - a.number)
      .slice(0, filter.limit)
      .map((t) => structuredClone(t));
  }

  async patchThread(
    id: string,
    patch: ThreadPatch,
    nowIso: string,
    onlyFrom?: ThreadStatus[],
  ): Promise<Thread | null> {
    const t = this.threads.get(id);
    if (!t || (onlyFrom && !onlyFrom.includes(t.status))) return null;
    const next: Thread = { ...t, ...structuredClone(patch), updatedAt: nowIso };
    this.threads.set(id, next);
    return structuredClone(next);
  }

  async claimReminders(beforeIso: string, nowIso: string): Promise<Thread[]> {
    const out: Thread[] = [];
    for (const t of this.threads.values()) {
      if (t.status !== "waiting" || t.remindedAt || !t.handoffAt || t.handoffAt >= beforeIso)
        continue;
      t.remindedAt = nowIso;
      out.push(structuredClone(t));
    }
    return out;
  }

  async addMessage(input: NewMessage): Promise<Message | null> {
    if (input.externalId) {
      if (this.external.has(input.externalId)) return null;
      this.external.add(input.externalId);
    }
    const m: Message = {
      id: ++this.msgSeq,
      threadId: input.threadId,
      role: input.role,
      kind: input.kind ?? "text",
      body: input.body ?? "",
      faqIds: [...(input.faqIds ?? [])],
      code: input.code ?? null,
      attachmentPath: input.attachmentPath ?? null,
      source: input.source,
      staffLabel: input.staffLabel ?? null,
      externalId: input.externalId ?? null,
      createdAt: input.nowIso,
    };
    this.msgs.push(m);
    const t = this.threads.get(m.threadId);
    if (t) t.updatedAt = input.nowIso;
    return structuredClone(m);
  }

  async messages(threadId: string, afterId = 0, limit = 500): Promise<Message[]> {
    return this.msgs
      .filter((m) => m.threadId === threadId && m.id > afterId)
      .slice(0, limit)
      .map((m) => structuredClone(m));
  }

  async message(threadId: string, id: number): Promise<Message | null> {
    const m = this.msgs.find((x) => x.id === id && x.threadId === threadId);
    return m ? structuredClone(m) : null;
  }

  async recent(threadId: string, limit: number): Promise<Message[]> {
    return this.msgs
      .filter((m) => m.threadId === threadId)
      .slice(-limit)
      .map((m) => structuredClone(m));
  }

  async linkAlert(input: {
    chatId: string;
    messageId: number;
    threadId: string;
    nowIso: string;
  }): Promise<void> {
    this.alerts.set(`${input.chatId}:${input.messageId}`, input.threadId);
  }

  async threadForAlert(chatId: string, messageId: number): Promise<string | null> {
    return this.alerts.get(`${chatId}:${messageId}`) ?? null;
  }

  async addIncident(input: {
    kind: IncidentKind;
    code: string;
    threadId: string | null;
    nowIso: string;
  }): Promise<void> {
    this.incidentRows.push({
      id: ++this.incidentSeq,
      kind: input.kind,
      code: input.code.slice(0, 80),
      threadId: input.threadId,
      at: input.nowIso,
    });
    if (this.incidentRows.length > 500) this.incidentRows.splice(0, 100);
  }

  async incidents(sinceIso: string, limit: number): Promise<Incident[]> {
    return this.incidentRows
      .filter((i) => i.at >= sinceIso)
      .sort((a, b) => b.id - a.id)
      .slice(0, limit)
      .map((i) => ({ ...i }));
  }

  async bumpAiUsage(day: string): Promise<number> {
    const n = (this.usage.get(day) ?? 0) + 1;
    this.usage.set(day, n);
    return n;
  }

  async purge(beforeIso: string): Promise<PurgeResult> {
    const gone = [...this.threads.values()].filter((t) => t.updatedAt < beforeIso);
    const ids = new Set(gone.map((t) => t.id));
    const attachments = this.msgs
      .filter((m) => ids.has(m.threadId) && m.attachmentPath)
      .map((m) => m.attachmentPath!);
    this.msgs = this.msgs.filter((m) => !ids.has(m.threadId));
    for (const t of gone) {
      this.threads.delete(t.id);
      this.byToken.delete(t.tokenHash);
    }
    for (const [k, v] of this.alerts) if (ids.has(v)) this.alerts.delete(k);
    this.incidentRows = this.incidentRows.filter((i) => i.at >= beforeIso);
    return { threads: gone.length, attachments };
  }
}
