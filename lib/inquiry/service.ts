import { randomUUID } from "node:crypto";
import { DELETION_SLOTS, INQUIRY_CONFIG, type DeletionSlot } from "@/config/inquiry";
import { SEED_FAQS } from "@/config/inquiry-faq";
import { ProviderError } from "@/lib/moderation/types";
import { hashToken, isWellFormedToken, newToken } from "@/lib/storage/token";
import type { TelegramClient } from "@/lib/telegram/client";
import { parseCommand, type ParsedUpdate } from "@/lib/telegram/updates";
import { readAnswer } from "./ai/answer";
import type { AiFailure, AiOutcome, AiProvider, AiQuestion } from "./ai/types";
import { REASON_KO, SLOT_KO } from "./copy";
import { checkMessage, handoffReason, redactLinks, type BlockReason } from "./filter";
import { DAY_RE, purgeBefore, staffedNow, zonedParts } from "./hours";
import type { InquiryStore } from "./store";
import {
  FAQ_ID,
  INQUIRY_LANGS,
  type Faq,
  type HandoffReason,
  type Incident,
  type InquiryLang,
  type Message,
  type SystemCode,
  type Thread,
  type VisitorFaq,
  type VisitorMessage,
  type VisitorThread,
} from "./types";

/**
 * Every rule of 문의 채팅 lives here; routes only check who is asking and call in.
 *
 *  - FAQ buttons never reach this file: the page shows a stored answer itself. No model call.
 *  - A typed question goes: refuse abuse/spam → rate limit → store → words that always call a
 *    person (filter.ts) → the model, whose answer is checked against the FAQ (ai/answer.ts).
 *  - The model can answer from the FAQ, say "I cannot", or ask for a person. It cannot delete,
 *    hide, promise or decide anything, and no path here lets it.
 *  - Anything that goes wrong with the model is said out loud to the visitor ("지금은 자동 답변이
 *    어려워요") and recorded for staff. It never fails silently and never blocks the handoff.
 *  - Staff answer from Telegram (a reply to our alert) or from /admin; both write the same
 *    conversation. Visitors see "STUDIO SHALOM 스태프", never a person's name.
 *  - Telegram failing never stops a conversation: the handoff is stored, the console shows it.
 */

type Log = (
  event: string,
  fields?: Record<string, string | number | boolean | null>,
  level?: "info" | "warn" | "error",
) => void;

export interface InquiryDeps {
  store: InquiryStore;
  ai: { provider: AiProvider; timeoutMs: number; dailyLimit: number } | null;
  /** Asked only when the primary could not answer (limit, outage, timeout). */
  aiFallback: { provider: AiProvider; timeoutMs: number } | null;
  telegram: { client: TelegramClient; chatId: string } | null;
  /** Private object storage for screenshots (the photo bucket). Null = no attachments. */
  objects: {
    put(path: string, data: Uint8Array, mime: "image/jpeg"): Promise<void>;
    get(path: string): Promise<Uint8Array | null>;
    remove(path: string): Promise<void>;
  } | null;
  /** Re-encode an upload into our own JPEG (no metadata). Throws when it is not a picture. */
  encodeImage: (data: Uint8Array) => Promise<Uint8Array>;
  /** Link to the staff console for one conversation (login required), or null when unknown. */
  adminUrl: (threadId: string) => string | null;
  /** Hostnames a visitor may paste a link to (this site). */
  ownHosts: string[];
  now?: () => Date;
  log?: Log;
}

export interface VisitorState {
  staffed: boolean;
  /** Whether typed questions get an automatic answer at all. */
  auto: boolean;
  /** Null on a poll for new messages only: the page keeps the list it has. */
  faqs: VisitorFaq[] | null;
  thread: VisitorThread | null;
  messages: VisitorMessage[];
}

export type PostError =
  | { error: "blocked"; reason: BlockReason }
  | { error: "rate" }
  | { error: "closed" }
  | { error: "unknown_thread" }
  /** 상담사 연결 before any question: the chatbot goes first (D129). */
  | { error: "ask_first" }
  | { error: "invalid" }
  | { error: "too_many" }
  | { error: "image" }
  | { error: "unavailable" };

export type PostResult = PostError | { token: string | null; state: VisitorState };

export type StaffResult = { ok: true } | { ok: false; error: "not_found" | "closed" | "invalid" };

const RECENT = 300;
const isoMinus = (now: Date, ms: number) => new Date(now.getTime() - ms).toISOString();

function toVisitorMessage(m: Message): VisitorMessage | null {
  if (m.role === "note") return null;
  return {
    id: m.id,
    role: m.role,
    kind: m.kind,
    // The picture itself is not sent back; the page says "캡처 사진을 보냈어요".
    body: m.kind === "image" ? "" : m.body,
    faqIds: m.faqIds,
    code: m.code,
    at: m.createdAt,
  };
}

function toVisitorThread(t: Thread): VisitorThread {
  return {
    number: t.number,
    status: t.status,
    reason: t.reason,
    deletionSent: !!t.deletion,
    // A conversation exists only once a question was sent, so the chatbot has had its turn.
    canCallStaff: t.status === "open",
  };
}

const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = [...flat];
  return chars.length <= max ? flat : `${chars.slice(0, max - 1).join("")}…`;
};

export class InquiryService {
  private readonly store: InquiryStore;
  private readonly now: () => Date;
  private readonly log: Log;
  private seeding: Promise<void> | null = null;

  constructor(private readonly deps: InquiryDeps) {
    this.store = deps.store;
    this.now = deps.now ?? (() => new Date());
    this.log = deps.log ?? (() => undefined);
  }

  // ── FAQ ────────────────────────────────────────────────────────────────────────────────

  /** All entries, hidden ones too. An empty store is filled from the seed file first. */
  async faqs(): Promise<Faq[]> {
    let list = await this.store.listFaqs();
    if (list.length === 0) {
      this.seeding ??= this.seed().finally(() => (this.seeding = null));
      await this.seeding;
      list = await this.store.listFaqs();
    }
    return list;
  }

  /**
   * The first FAQ, in one atomic step (`seedFaqs`). Never a loop of single saves: over a network
   * a request cut off half way would leave half an FAQ, and a store that is not empty is never
   * seeded again.
   */
  private async seed() {
    const nowIso = this.now().toISOString();
    await this.store.seedFaqs(
      SEED_FAQS.map((f, i) => ({
        id: f.id,
        sort: i,
        hidden: false,
        question: { ...f.question },
        answer: { ...f.answer },
        updatedAt: nowIso,
        updatedBy: "seed",
      })),
    );
  }

  /** What visitors (and the model) get: visible entries only. */
  async visibleFaqs(): Promise<VisitorFaq[]> {
    return (await this.faqs())
      .filter((f) => !f.hidden)
      .map((f) => ({ id: f.id, question: f.question, answer: f.answer }));
  }

  /** Staff: add or change one entry. Returns a problem code instead of storing anything odd. */
  async saveFaq(input: unknown, staffId: string): Promise<{ faq: Faq } | { error: string }> {
    const o = (input ?? {}) as Record<string, unknown>;
    const text = (v: unknown, max: number) =>
      typeof v === "string" && [...v.trim()].length <= max ? v.trim() : null;
    const q = (o.question ?? {}) as Record<string, unknown>;
    const a = (o.answer ?? {}) as Record<string, unknown>;
    const question = { ko: text(q.ko, 120), en: text(q.en, 160) };
    const answer = { ko: text(a.ko, 1200), en: text(a.en, 1600) };
    if (question.ko === null || question.en === null) return { error: "question_too_long" };
    if (answer.ko === null || answer.en === null) return { error: "answer_too_long" };
    if (!question.ko) return { error: "question_required" };
    const all = await this.faqs();
    let id = typeof o.id === "string" ? o.id.trim().toLowerCase() : "";
    const existing = all.find((f) => f.id === id);
    if (!existing) {
      if (!id) id = `q-${randomUUID().slice(0, 8)}`;
      if (!FAQ_ID.test(id)) return { error: "bad_id" };
      if (all.length >= 60) return { error: "too_many" };
    }
    const faq: Faq = {
      id,
      sort: existing?.sort ?? (all.length ? Math.max(...all.map((f) => f.sort)) + 1 : 0),
      hidden: typeof o.hidden === "boolean" ? o.hidden : (existing?.hidden ?? false),
      question: { ko: question.ko, en: question.en || "" },
      answer: { ko: answer.ko, en: answer.en },
      updatedAt: this.now().toISOString(),
      updatedBy: staffId,
    };
    await this.store.saveFaq(faq);
    this.log("inquiry_faq_saved", { faqId: id, staffId, created: !existing });
    return { faq };
  }

  async deleteFaq(id: string, staffId: string): Promise<boolean> {
    const done = await this.store.deleteFaq(id);
    if (done) this.log("inquiry_faq_deleted", { faqId: id, staffId });
    return done;
  }

  async reorderFaqs(ids: unknown, staffId: string): Promise<boolean> {
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string") || ids.length > 100)
      return false;
    await this.faqs();
    await this.store.reorderFaqs(ids as string[], this.now().toISOString());
    this.log("inquiry_faq_reordered", { staffId });
    return true;
  }

  // ── Visitor ────────────────────────────────────────────────────────────────────────────

  private async threadFor(token: string | null): Promise<Thread | null> {
    if (!token || !isWellFormedToken(token)) return null;
    return this.store.threadByToken(hashToken(token));
  }

  private async state(thread: Thread | null, afterId = 0, withFaqs = true): Promise<VisitorState> {
    const [faqs, messages] = await Promise.all([
      withFaqs ? this.visibleFaqs() : Promise.resolve(null),
      thread ? this.store.messages(thread.id, afterId) : Promise.resolve([]),
    ]);
    return {
      staffed: staffedNow(this.now()),
      auto: !!this.deps.ai,
      faqs,
      thread: thread ? toVisitorThread(thread) : null,
      messages: messages.map(toVisitorMessage).filter((m): m is VisitorMessage => m !== null),
    };
  }

  /** The page asking where things stand. An unknown or malformed token is simply "no chat yet". */
  async poll(token: string | null, afterId = 0): Promise<VisitorState> {
    // A page that already has messages asks every second or two: it is not sent the FAQ again.
    return this.state(await this.threadFor(token), afterId, afterId === 0);
  }

  private async startThread(lang: InquiryLang): Promise<{ token: string; thread: Thread }> {
    const token = newToken();
    const thread = await this.store.createThread({
      id: randomUUID(),
      tokenHash: hashToken(token),
      lang,
      nowIso: this.now().toISOString(),
    });
    this.log("inquiry_started", { thread: thread.number, lang });
    return { token, thread };
  }

  private async say(thread: Thread, code: SystemCode, role: "system" | "bot" = "system") {
    await this.store.addMessage({
      threadId: thread.id,
      role,
      code,
      source: "system",
      nowIso: this.now().toISOString(),
    });
  }

  /**
   * A typed question. `token` null starts a conversation; the new token is in the result and is
   * the visitor's only key to it.
   */
  async post(input: {
    token: string | null;
    lang: InquiryLang;
    text: unknown;
    afterId?: number;
  }): Promise<PostResult> {
    if (typeof input.text !== "string" || !INQUIRY_LANGS.includes(input.lang))
      return { error: "invalid" };
    let thread = await this.threadFor(input.token);
    if (input.token && !thread) return { error: "unknown_thread" };
    if (thread?.status === "closed") return { error: "closed" };

    const history = thread ? await this.store.recent(thread.id, RECENT) : [];
    const mine = history.filter((m) => m.role === "visitor" && m.kind === "text");
    const checked = checkMessage(input.text, {
      ownHosts: this.deps.ownHosts,
      previous: mine.map((m) => m.body),
    });
    if (!checked.ok) return { error: "blocked", reason: checked.reason };

    const now = this.now();
    const sent = history.filter((m) => m.role === "visitor").map((m) => m.createdAt);
    const within = (ms: number) => sent.filter((at) => at >= isoMinus(now, ms)).length;
    const { perMinute, perHour, perDay } = INQUIRY_CONFIG.limits;
    if (within(60_000) >= perMinute || within(3_600_000) >= perHour || within(86_400_000) >= perDay)
      return { error: "rate" };

    let token: string | null = null;
    if (!thread) ({ token, thread } = await this.startThread(input.lang));
    const text = redactLinks(checked.text);
    await this.store.addMessage({
      threadId: thread.id,
      role: "visitor",
      body: text,
      source: "web",
      nowIso: now.toISOString(),
    });
    const patched = await this.store.patchThread(
      thread.id,
      { lastVisitorAt: now.toISOString(), lang: input.lang },
      now.toISOString(),
    );
    thread = patched ?? thread;

    if (thread.status === "waiting" || thread.status === "active") {
      // A person is on it: the message goes to them, and the model stays out of it.
      await this.notify(thread, `💬 #${thread.number} 방문자: ${text}`);
    } else {
      const reason = handoffReason(text);
      if (reason) thread = await this.handoffThread(thread, reason);
      else thread = await this.autoAnswer(thread, text, history);
    }
    return { token, state: await this.state(thread, input.afterId ?? 0) };
  }

  /**
   * The 상담사 연결 button. The chatbot goes first (D129, a user decision, 2026-11-29: "문의하기는
   * 기본이 챗봇. 그래도 해결되지 않았을 때 상담사 연결"): the button only works inside a
   * conversation, and a conversation only begins with a question (`post`), which the chatbot (or
   * the words that always call a person) has then answered. With no conversation there is nothing
   * to hand over, and no way to call staff without having asked: `ask_first`.
   */
  async requestStaff(input: {
    token: string | null;
    lang: InquiryLang;
    afterId?: number;
  }): Promise<PostResult> {
    if (!INQUIRY_LANGS.includes(input.lang)) return { error: "invalid" };
    let thread = await this.threadFor(input.token);
    if (input.token && !thread) return { error: "unknown_thread" };
    if (!thread) return { error: "ask_first" };
    if (thread.status === "closed") return { error: "closed" };
    if (thread.status === "open") thread = await this.handoffThread(thread, "button");
    return { token: null, state: await this.state(thread, input.afterId ?? 0) };
  }

  /** The day, hour and a note about the photo a visitor wants removed. Staff do the removing. */
  async submitDeletion(input: {
    token: string | null;
    date: unknown;
    slot: unknown;
    note: unknown;
    afterId?: number;
  }): Promise<PostResult> {
    let thread = await this.threadFor(input.token);
    if (!thread) return { error: "unknown_thread" };
    if (thread.status === "closed") return { error: "closed" };
    const date = input.date === null || input.date === "" ? null : input.date;
    if (date !== null && (typeof date !== "string" || !DAY_RE.test(date)))
      return { error: "invalid" };
    if (!DELETION_SLOTS.includes(input.slot as DeletionSlot)) return { error: "invalid" };
    let note = "";
    if (typeof input.note === "string" && input.note.trim()) {
      const checked = checkMessage(input.note, { ownHosts: this.deps.ownHosts });
      if (!checked.ok) return { error: "blocked", reason: checked.reason };
      note = redactLinks(checked.text).slice(0, 300);
    }
    const now = this.now().toISOString();
    if (thread.status === "open") thread = await this.handoffThread(thread, "photo_delete");
    const deletion = { date, slot: input.slot as DeletionSlot, note, at: now };
    thread = (await this.store.patchThread(thread.id, { deletion }, now)) ?? thread;
    await this.say(thread, "deletion_received");
    const shots = (await this.store.recent(thread.id, RECENT)).filter((m) => m.kind === "image");
    await this.notify(
      thread,
      [
        `🗑 #${thread.number} 사진 삭제 요청 · 사진 정보`,
        `날짜: ${date ?? "모름"} · 시간: ${SLOT_KO[deletion.slot]}`,
        note ? `설명: ${note}` : null,
        shots.length ? `캡처 ${shots.length}장: 관리자 화면에서 확인` : null,
        "삭제는 관리자 화면에서 사진을 확인한 뒤 직접 해 주세요.",
        this.deps.adminUrl(thread.id),
      ]
        .filter(Boolean)
        .join("\n"),
    );
    return { token: null, state: await this.state(thread, input.afterId ?? 0) };
  }

  /** A screenshot of the photo in question. Re-encoded, private, staff-only. */
  async attach(input: {
    token: string | null;
    data: Uint8Array;
    afterId?: number;
  }): Promise<PostResult> {
    const thread = await this.threadFor(input.token);
    if (!thread) return { error: "unknown_thread" };
    if (thread.status === "closed") return { error: "closed" };
    // Only once a person is involved: the model has no use for a picture, and nobody else looks.
    if (thread.status === "open" || !this.deps.objects) return { error: "unavailable" };
    const history = await this.store.recent(thread.id, RECENT);
    if (history.filter((m) => m.kind === "image").length >= INQUIRY_CONFIG.limits.attachments)
      return { error: "too_many" };
    let jpeg: Uint8Array;
    try {
      jpeg = await this.deps.encodeImage(input.data);
    } catch {
      return { error: "image" };
    }
    const path = `inquiry/${thread.id}/${randomUUID()}.jpg`;
    await this.deps.objects.put(path, jpeg, "image/jpeg");
    const now = this.now().toISOString();
    await this.store.addMessage({
      threadId: thread.id,
      role: "visitor",
      kind: "image",
      attachmentPath: path,
      source: "web",
      nowIso: now,
    });
    await this.notify(
      thread,
      `🖼 #${thread.number} 방문자가 캡처 사진을 보냈어요. 관리자 화면에서 확인해 주세요.\n${this.deps.adminUrl(thread.id) ?? ""}`.trim(),
    );
    return { token: null, state: await this.state(thread, input.afterId ?? 0) };
  }

  // ── Automatic answers ──────────────────────────────────────────────────────────────────

  private async ask(question: AiQuestion): Promise<AiOutcome | AiFailure> {
    const { ai, aiFallback } = this.deps;
    if (!ai) return "not_configured";
    const run = async (provider: AiProvider, timeoutMs: number): Promise<AiOutcome | AiFailure> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const raw = await provider.complete(question, controller.signal);
        return readAnswer(raw, question) ?? "bad_response";
      } catch (err) {
        if (err instanceof ProviderError) return err.kind;
        return controller.signal.aborted ? "timeout" : "network";
      } finally {
        clearTimeout(timer);
      }
    };
    const day = zonedParts(this.now()).day;
    let first: AiOutcome | AiFailure;
    if ((await this.store.bumpAiUsage(day)) > ai.dailyLimit) first = "daily_limit";
    else first = await run(ai.provider, ai.timeoutMs);
    if (typeof first !== "string" || !aiFallback) return first;
    this.log("inquiry_ai_fallback", { code: first }, "warn");
    const second = await run(aiFallback.provider, aiFallback.timeoutMs);
    // The primary's failure is the one staff need to hear about.
    return typeof second === "string" ? first : second;
  }

  private async autoAnswer(thread: Thread, text: string, history: Message[]): Promise<Thread> {
    const faqs = (await this.visibleFaqs()).filter((f) => f.answer[thread.lang].trim());
    const turns = history
      .filter((m) => (m.role === "visitor" || m.role === "bot") && m.kind === "text" && m.body)
      .slice(-INQUIRY_CONFIG.aiHistoryTurns)
      .map((m) => ({ role: m.role as "visitor" | "bot", text: m.body }));
    const outcome = await this.ask({ lang: thread.lang, faqs, history: turns, text });
    const now = this.now().toISOString();

    if (typeof outcome === "string") {
      if (outcome !== "not_configured") {
        await this.store.addIncident({
          kind: "ai_error",
          code: outcome,
          threadId: thread.id,
          nowIso: now,
        });
        this.log("inquiry_ai_failed", { code: outcome, thread: thread.number }, "warn");
      }
      await this.say(thread, "ai_down", "bot");
      return thread;
    }
    if (outcome.type === "handoff") return this.handoffThread(thread, outcome.reason);
    if (outcome.type === "greeting") {
      await this.say(thread, "greeting", "bot");
      return thread;
    }
    if (outcome.type === "answer") {
      await this.store.addMessage({
        threadId: thread.id,
        role: "bot",
        body: outcome.text,
        faqIds: outcome.faqIds,
        source: "ai",
        nowIso: now,
      });
      return (await this.store.patchThread(thread.id, { misses: 0 }, now)) ?? thread;
    }
    const misses = thread.misses + 1;
    if (misses >= INQUIRY_CONFIG.missesBeforeHandoff)
      return this.handoffThread({ ...thread, misses }, "out_of_scope");
    await this.say(thread, "out_of_scope", "bot");
    return (await this.store.patchThread(thread.id, { misses }, now)) ?? thread;
  }

  // ── Handoff ────────────────────────────────────────────────────────────────────────────

  private async handoffThread(thread: Thread, reason: HandoffReason): Promise<Thread> {
    const now = this.now().toISOString();
    const next = await this.store.patchThread(
      thread.id,
      { status: "waiting", reason, handoffAt: now, misses: 0 },
      now,
      ["open"],
    );
    // Someone else (a second tap, a second tab) got there first: nothing more to do.
    if (!next) return (await this.store.thread(thread.id)) ?? thread;
    await this.say(next, reason === "photo_delete" ? "handoff_delete" : "handoff");
    this.log("inquiry_handoff", { thread: next.number, reason });
    await this.notify(next, await this.alertText(next));
    return next;
  }

  private async alertText(thread: Thread): Promise<string> {
    const history = await this.store.recent(thread.id, RECENT);
    const asked = history.filter((m) => m.role === "visitor" && m.kind === "text");
    const answered = history.filter((m) => m.role === "bot" && m.body);
    const who = (m: Message) =>
      m.role === "visitor" ? "방문자" : m.role === "bot" ? "자동 안내" : "스태프";
    const recent = history
      .filter((m) => m.body && m.role !== "note" && m.role !== "system")
      .slice(-5)
      .map((m) => `· ${who(m)}: ${oneLine(m.body, 200)}`);
    return [
      `🔔 상담 #${thread.number} · 상담사 연결 요청`,
      `사유: ${thread.reason ? REASON_KO[thread.reason] : "-"}`,
      `언어: ${thread.lang === "ko" ? "한국어" : "English"}${staffedNow(this.now()) ? "" : " · 운영 시간 외"}`,
      `요약: 방문자 질문 ${asked.length}개, 자동 답변 ${answered.length}개` +
        (asked[0] ? ` · 첫 질문 “${oneLine(asked[0].body, 80)}”` : " · 질문 없이 버튼으로 연결"),
      recent.length ? `최근 메시지:\n${recent.join("\n")}` : null,
      this.deps.adminUrl(thread.id)
        ? `관리자 화면(로그인 필요): ${this.deps.adminUrl(thread.id)}`
        : null,
      "↩ 이 메시지에 ‘답장’으로 쓰면 방문자에게 보여요. /note 메모 · /close 종료",
    ]
      .filter(Boolean)
      .join("\n");
  }

  /** Send to the staff chat and remember which conversation that message is about. */
  private async notify(thread: Thread, text: string, replyTo?: number): Promise<boolean> {
    const tg = this.deps.telegram;
    const now = this.now().toISOString();
    if (!tg) return false;
    try {
      const messageId = await tg.client.sendMessage(text, { replyTo });
      await this.store.linkAlert({
        chatId: tg.chatId,
        messageId,
        threadId: thread.id,
        nowIso: now,
      });
      return true;
    } catch (err) {
      const code = err instanceof Error && "code" in err ? String(err.code) : "unknown";
      await this.store
        .addIncident({ kind: "telegram_error", code, threadId: thread.id, nowIso: now })
        .catch(() => undefined);
      this.log("inquiry_telegram_failed", { code, thread: thread.number }, "error");
      return false;
    }
  }

  // ── Staff ──────────────────────────────────────────────────────────────────────────────

  private staffText(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const text = raw.replace(/\r\n?/g, "\n").trim();
    return text && [...text].length <= 1500 ? text : null;
  }

  async staffReply(
    threadId: string,
    raw: unknown,
    by: { source: "telegram" | "admin"; label: string; externalId?: string },
  ): Promise<StaffResult> {
    const text = this.staffText(raw);
    if (!text) return { ok: false, error: "invalid" };
    const thread = await this.store.thread(threadId);
    if (!thread) return { ok: false, error: "not_found" };
    if (thread.status === "closed") return { ok: false, error: "closed" };
    const now = this.now().toISOString();
    const stored = await this.store.addMessage({
      threadId,
      role: "staff",
      body: text,
      source: by.source,
      staffLabel: by.label,
      externalId: by.externalId ?? null,
      nowIso: now,
    });
    // A repeated delivery of the same Telegram update: already shown, already acknowledged.
    if (!stored) return { ok: true };
    // Answering is taking the conversation, whether or not the visitor had asked for a person.
    await this.store.patchThread(
      threadId,
      {
        status: "active",
        ...(thread.firstStaffAt ? {} : { firstStaffAt: now }),
        ...(thread.handoffAt ? {} : { handoffAt: now, reason: thread.reason ?? "button" }),
      },
      now,
      ["open", "waiting", "active"],
    );
    this.log("inquiry_staff_reply", { thread: thread.number, source: by.source });
    return { ok: true };
  }

  async staffNote(
    threadId: string,
    raw: unknown,
    by: { source: "telegram" | "admin"; label: string; externalId?: string },
  ): Promise<StaffResult> {
    const text = this.staffText(raw);
    if (!text) return { ok: false, error: "invalid" };
    const thread = await this.store.thread(threadId);
    if (!thread) return { ok: false, error: "not_found" };
    await this.store.addMessage({
      threadId,
      role: "note",
      body: text,
      source: by.source,
      staffLabel: by.label,
      externalId: by.externalId ?? null,
      nowIso: this.now().toISOString(),
    });
    return { ok: true };
  }

  async staffClose(
    threadId: string,
    by: { source: "telegram" | "admin"; label: string },
  ): Promise<StaffResult> {
    const now = this.now().toISOString();
    const closed = await this.store.patchThread(
      threadId,
      { status: "closed", closedAt: now },
      now,
      ["open", "waiting", "active"],
    );
    if (!closed) {
      const thread = await this.store.thread(threadId);
      return { ok: false, error: thread ? "closed" : "not_found" };
    }
    await this.say(closed, "closed");
    await this.store.addMessage({
      threadId,
      role: "note",
      body: "상담 종료",
      source: by.source,
      staffLabel: by.label,
      nowIso: now,
    });
    this.log("inquiry_closed", { thread: closed.number, source: by.source });
    return { ok: true };
  }

  /**
   * One Telegram update, already authenticated by the route (secret header). Only the configured
   * staff chat is listened to: a message from anywhere else is dropped without an answer, so the
   * bot cannot be used by a stranger who found its name.
   */
  async handleTelegram(update: ParsedUpdate): Promise<"handled" | "ignored"> {
    const tg = this.deps.telegram;
    if (!tg || update.kind === "ignore") return "ignored";
    const chatId = update.kind === "message" ? update.message.chatId : update.chatId;
    if (chatId !== tg.chatId) return "ignored";
    const answer = (text: string, replyTo: number) =>
      tg.client.sendMessage(text, { replyTo }).catch((err: unknown) => {
        this.log(
          "inquiry_telegram_failed",
          { code: err instanceof Error ? err.message : "unknown" },
          "error",
        );
        return null;
      });
    const HOW = "알림에 ‘답장’으로 보내 주세요. 그냥 보낸 메시지는 방문자에게 전달되지 않아요.";

    // The chat is the review alerts' chat too (D127), and staff talk in it. A reply to a
    // colleague's message is theirs: nothing is delivered and the bot stays out of it.
    if (update.kind === "message" ? update.message.replyToPerson : update.replyToPerson)
      return "ignored";
    if (update.kind === "not_text") {
      await answer(
        update.isReply ? "✗ 전달 실패: 글자만 보낼 수 있어요. 사진·스티커는 전달되지 않아요." : HOW,
        update.messageId,
      );
      return "handled";
    }
    const m = update.message;
    if (m.replyToMessageId === null) {
      await answer(HOW, m.messageId);
      return "handled";
    }
    const threadId = await this.store.threadForAlert(m.chatId, m.replyToMessageId);
    const thread = threadId ? await this.store.thread(threadId) : null;
    if (!thread) {
      // A reply to something of the bot's that is not a 문의 alert: a photo-review alert, an old
      // "✗". Say so plainly, so nobody thinks a visitor got it.
      await answer(
        "✗ 전달 실패: 문의 알림이 아닌 메시지예요. 방문자에게 답하려면 🔔 문의 알림에 답장해 주세요.",
        m.messageId,
      );
      return "handled";
    }
    const by = {
      source: "telegram" as const,
      label: m.fromName ? `텔레그램 · ${m.fromName}` : "텔레그램",
      externalId: `tg:${m.updateId}`,
    };
    const command = parseCommand(m.text);
    let result: StaffResult;
    let done: string;
    if (command?.command === "close") {
      result = await this.staffClose(thread.id, by);
      done = `✓ #${thread.number} 상담을 종료했어요. 방문자 화면에 종료 안내가 보여요.`;
    } else if (command?.command === "note") {
      result = await this.staffNote(thread.id, command.rest, by);
      done = `✓ #${thread.number} 메모를 저장했어요. 방문자에게는 보이지 않아요.`;
    } else {
      result = await this.staffReply(thread.id, m.text, by);
      done = `✓ #${thread.number} 방문자에게 전달했어요.`;
    }
    const WHY = {
      closed: "이미 끝난 상담이에요.",
      not_found: "상담을 찾을 수 없어요.",
      invalid: "내용이 비었거나 너무 길어요(1500자까지).",
    } as const;
    const ackId = await answer(
      result.ok ? done : `✗ #${thread.number} 전달 실패: ${WHY[result.error]}`,
      m.messageId,
    );
    // Replying to our "✓" works too: staff keep answering in the same little thread.
    if (ackId && result.ok && command?.command !== "close")
      await this.store.linkAlert({
        chatId: m.chatId,
        messageId: ackId,
        threadId: thread.id,
        nowIso: this.now().toISOString(),
      });
    return "handled";
  }

  // ── Timed work ─────────────────────────────────────────────────────────────────────────

  /** Conversations nobody has answered for `reminderAfterMs`: one more alert, and "확인 중" for the visitor. */
  async runReminders(): Promise<number> {
    const now = this.now();
    const due = await this.store.claimReminders(
      isoMinus(now, INQUIRY_CONFIG.reminderAfterMs),
      now.toISOString(),
    );
    for (const thread of due) {
      await this.say(thread, "checking");
      const minutes = Math.round(INQUIRY_CONFIG.reminderAfterMs / 60_000);
      await this.notify(
        thread,
        [
          `⏰ 상담 #${thread.number} · ${minutes}분째 답이 없어요`,
          `사유: ${thread.reason ? REASON_KO[thread.reason] : "-"}`,
          this.deps.adminUrl(thread.id),
          "↩ 이 메시지에 ‘답장’으로 쓰면 방문자에게 보여요.",
        ]
          .filter(Boolean)
          .join("\n"),
      );
      this.log("inquiry_reminder", { thread: thread.number });
    }
    return due.length;
  }

  /** Delete what the page promised to delete: conversations, messages and screenshots. */
  async purge(): Promise<{ threads: number; attachments: number; failed: number }> {
    const before = purgeBefore(this.now());
    if (!before) return { threads: 0, attachments: 0, failed: 0 };
    const result = await this.store.purge(before.toISOString());
    let failed = 0;
    for (const path of result.attachments)
      await this.deps.objects?.remove(path).catch(() => {
        failed++;
      });
    const total = { threads: result.threads, attachments: result.attachments.length, failed };
    if (total.threads || total.failed) this.log("inquiry_purged", total, failed ? "warn" : "info");
    return total;
  }

  /**
   * PROJECT INSIGHT (lib/analytics/facts.ts): conversations for the support figures. Times,
   * status and the handoff reason are read from them; never a message.
   */
  async threadsForAnalytics(limit: number): Promise<Thread[]> {
    return this.store.listThreads({ limit });
  }

  // ── Staff console ──────────────────────────────────────────────────────────────────────

  async console(): Promise<{ threads: Thread[]; incidents: Incident[] }> {
    const [threads, incidents] = await Promise.all([
      this.store.listThreads({ limit: 100 }),
      this.store.incidents(isoMinus(this.now(), 24 * 3_600_000), 20),
    ]);
    const rank = { waiting: 0, active: 1, open: 2, closed: 3 } as const;
    threads.sort(
      (a, b) => rank[a.status] - rank[b.status] || b.updatedAt.localeCompare(a.updatedAt),
    );
    return { threads, incidents };
  }

  async consoleThread(
    id: string,
    afterId = 0,
  ): Promise<{ thread: Thread; messages: Message[] } | null> {
    const thread = await this.store.thread(id);
    if (!thread) return null;
    return { thread, messages: await this.store.messages(id, afterId) };
  }

  async attachment(threadId: string, messageId: number): Promise<Uint8Array | null> {
    const m = await this.store.message(threadId, messageId);
    if (!m?.attachmentPath || !this.deps.objects) return null;
    return this.deps.objects.get(m.attachmentPath);
  }
}
