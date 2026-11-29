// @vitest-environment node
import { describe, expect, it } from "vitest";
import { INQUIRY_CONFIG } from "@/config/inquiry";
import { SEED_FAQS } from "@/config/inquiry-faq";
import { createMockProvider } from "@/lib/inquiry/ai/providers";
import type { AiProvider } from "@/lib/inquiry/ai/types";
import {
  InquiryService,
  type InquiryDeps,
  type PostResult,
  type VisitorState,
} from "@/lib/inquiry/service";
import { MemoryInquiryStore } from "@/lib/inquiry/store";
import { hashToken } from "@/lib/storage/token";
import { TelegramError, type TelegramClient } from "@/lib/telegram/client";
import { parseUpdate } from "@/lib/telegram/updates";

/**
 * The rules of 문의 채팅 end to end, on the memory store with a clock the test moves, a model the
 * test scripts and a Telegram that only records. Nothing here calls out.
 */
const CHAT = "-100200300";

function setup(
  opts: Partial<InquiryDeps> & { provider?: AiProvider | null; telegramFails?: boolean } = {},
) {
  // Tuesday 2026-12-01 19:00 KST: an event evening, staffed.
  let now = new Date("2026-12-01T19:00:00+09:00");
  const store = new MemoryInquiryStore();
  const sent: { id: number; text: string; replyTo?: number }[] = [];
  const objects = new Map<string, Uint8Array>();
  let nextId = 1000;
  const client: TelegramClient = {
    async sendMessage(text, o) {
      if (opts.telegramFails) throw new TelegramError("sendMessage", "HTTP 403");
      const id = nextId++;
      sent.push({ id, text, replyTo: o?.replyTo });
      return id;
    },
    async setWebhook() {},
    async getWebhookInfo() {
      return { url: "", pendingUpdateCount: 0, lastErrorDate: null, lastErrorMessage: null };
    },
  };
  const provider = opts.provider === undefined ? createMockProvider("faq") : opts.provider;
  const service = new InquiryService({
    store,
    ai: provider ? { provider, timeoutMs: 200, dailyLimit: 50 } : null,
    aiFallback: null,
    telegram: { client, chatId: CHAT },
    objects: {
      put: async (path, data) => void objects.set(path, data),
      get: async (path) => objects.get(path) ?? null,
      remove: async (path) => void objects.delete(path),
    },
    encodeImage: async (data) => {
      if (data[0] !== 0xff) throw new Error("not an image");
      return new Uint8Array([0xff, 0xd8, 1, 2, 0xff, 0xd9]);
    },
    adminUrl: (id) => `https://shalom.example/admin/inquiries?t=${id}`,
    ownHosts: ["shalom.example"],
    now: () => now,
    ...opts,
  });
  const state = (r: PostResult): VisitorState => {
    if ("error" in r) throw new Error(`unexpected error: ${JSON.stringify(r)}`);
    return r.state;
  };
  let updateId = 1;
  /** `repliedTo`: who wrote the message being answered, as Telegram reports it. */
  const tg = (
    text: string | null,
    replyTo: number | null,
    chat = CHAT,
    repliedTo: "bot" | "person" = "bot",
  ) =>
    service.handleTelegram(
      parseUpdate({
        update_id: updateId++,
        message: {
          message_id: 5000 + updateId,
          chat: { id: Number(chat) },
          from: { is_bot: false, first_name: "선재" },
          ...(text === null ? { sticker: {} } : { text }),
          ...(replyTo
            ? {
                reply_to_message: {
                  message_id: replyTo,
                  from: { is_bot: repliedTo === "bot" },
                },
              }
            : {}),
        },
      }),
    );
  return {
    service,
    store,
    sent,
    objects,
    state,
    tg,
    advance: (ms: number) => (now = new Date(now.getTime() + ms)),
    setNow: (iso: string) => (now = new Date(iso)),
    /** Start a conversation with one typed question. */
    async ask(text: string, token: string | null = null, lang: "ko" | "en" = "ko") {
      const r = await service.post({ token, lang, text });
      if ("error" in r) throw new Error(`unexpected error: ${JSON.stringify(r)}`);
      return { token: r.token ?? token!, state: r.state };
    },
    /**
     * The way a visitor reaches 「상담사 연결」 (D129): one question, the chatbot's answer, then
     * the button. Answers with the conversation's key and the state after the button.
     */
    async callStaff(lang: "ko" | "en" = "ko") {
      const asked = await service.post({ token: null, lang, text: "운영 시간이 언제예요?" });
      if ("error" in asked) throw new Error(`unexpected error: ${JSON.stringify(asked)}`);
      const r = await service.requestStaff({ token: asked.token, lang });
      if ("error" in r) throw new Error(`unexpected error: ${JSON.stringify(r)}`);
      return { token: asked.token!, state: r.state };
    },
  };
}

const codes = (s: VisitorState) => s.messages.map((m) => m.code ?? `${m.role}:${m.body}`);
const alertOf = (sent: { id: number; text: string }[], n = 0) =>
  sent.filter((m) => m.text.startsWith("🔔"))[n]!;

describe("FAQ: data, seeded once, edited by staff, live at once", () => {
  it("an empty store is filled from the seed, with what the organiser said and no more", async () => {
    const { service } = setup();
    const faqs = await service.faqs();
    expect(faqs.map((f) => f.id)).toEqual(SEED_FAQS.map((f) => f.id));
    // 2026-11-29, the organiser: no cost; the booth is on B1 of 제주성안교회, beside the dining hall.
    expect(faqs.find((f) => f.id === "cost")!.answer.ko).toBe("비용은 없어요. 무료예요.");
    expect(faqs.find((f) => f.id === "location")!.answer.ko).toBe(
      "제주성안교회 지하 1층, 식당 옆에 있어요.",
    );
    // 「내 사진으로 참여하기」 was abolished the same day: no entry, and no answer names it.
    expect(faqs.some((f) => f.id === "phone-photo")).toBe(false);
    expect(JSON.stringify(faqs)).not.toMatch(/내 사진으로 참여|from your phone/);
    expect(faqs.every((f) => f.updatedBy === "seed")).toBe(true);
  });

  it("over a slow store, readers arriving while the FAQ is being seeded never get half of it", async () => {
    // What a database is like: every call takes a moment and other requests run in between.
    class SlowStore extends MemoryInquiryStore {
      private pause = () => new Promise((resolve) => setTimeout(resolve, 3));
      override async listFaqs() {
        await this.pause();
        return super.listFaqs();
      }
      override async seedFaqs(faqs: Parameters<MemoryInquiryStore["seedFaqs"]>[0]) {
        await this.pause();
        await super.seedFaqs(faqs);
        await this.pause();
      }
      override async saveFaq(faq: Parameters<MemoryInquiryStore["saveFaq"]>[0]) {
        await this.pause();
        return super.saveFaq(faq);
      }
    }
    const store = new SlowStore();
    const { service } = setup({ store });
    // Two servers on one database, and several requests on each, all at the first moment.
    const other = setup({ store }).service;
    const lists = await Promise.all([
      service.visibleFaqs(),
      other.visibleFaqs(),
      service.visibleFaqs(),
      new Promise((r) => setTimeout(r, 4)).then(() => other.visibleFaqs()),
      new Promise((r) => setTimeout(r, 7)).then(() => service.visibleFaqs()),
    ]);
    for (const list of lists) expect(list.map((f) => f.id)).toEqual(SEED_FAQS.map((f) => f.id));
    expect(await store.listFaqs()).toHaveLength(SEED_FAQS.length);
  });

  it("a seed that fails leaves nothing behind, and the next request seeds again", async () => {
    let fail = true;
    class FlakyStore extends MemoryInquiryStore {
      override async seedFaqs(faqs: Parameters<MemoryInquiryStore["seedFaqs"]>[0]) {
        if (fail) throw new Error("connection cut");
        return super.seedFaqs(faqs);
      }
    }
    const store = new FlakyStore();
    const { service } = setup({ store });
    await expect(service.faqs()).rejects.toThrow("connection cut");
    expect(await store.listFaqs()).toEqual([]);
    fail = false;
    expect((await service.faqs()).map((f) => f.id)).toEqual(SEED_FAQS.map((f) => f.id));
  });

  it("the seed is not re-applied over staff edits", async () => {
    const { service } = setup();
    await service.saveFaq(
      { id: "hours", question: { ko: "언제 열어요?", en: "" }, answer: { ko: "매일 7시", en: "" } },
      "staff-1",
    );
    const again = await service.faqs();
    expect(again.find((f) => f.id === "hours")).toMatchObject({
      question: { ko: "언제 열어요?" },
      answer: { ko: "매일 7시" },
      updatedBy: "staff-1",
    });
    expect(again).toHaveLength(SEED_FAQS.length);
  });

  it("an edit reaches the page and the model's answer with no restart", async () => {
    const { service, ask } = setup();
    // An entry staff have emptied ("not known"): the page says to ask, and the model is not even
    // shown it.
    await service.saveFaq(
      {
        id: "cost",
        question: { ko: "비용이 있어요?", en: "Does it cost anything?" },
        answer: { ko: "", en: "" },
      },
      "staff-1",
    );
    expect((await service.poll(null)).faqs!.find((f) => f.id === "cost")!.answer.ko).toBe("");
    const before = await ask("비용이 있어요?");
    expect(codes(before.state)).toContain("out_of_scope");

    await service.saveFaq(
      {
        id: "cost",
        question: { ko: "비용이 있어요?", en: "Does it cost anything?" },
        answer: { ko: "무료예요.", en: "It is free." },
      },
      "staff-1",
    );
    expect((await service.poll(null)).faqs!.find((f) => f.id === "cost")!.answer.ko).toBe(
      "무료예요.",
    );
    const after = await ask("비용이 있어요?");
    expect(after.state.messages.at(-1)).toMatchObject({
      role: "bot",
      body: "무료예요.",
      faqIds: ["cost"],
    });
  });

  it("hidden entries are shown to nobody; add, reorder, delete", async () => {
    const { service } = setup();
    const added = await service.saveFaq(
      { question: { ko: "주차 돼요?", en: "Parking?" }, answer: { ko: "", en: "" } },
      "staff-1",
    );
    if ("error" in added) throw new Error(added.error);
    expect((await service.visibleFaqs()).at(-1)!.id).toBe(added.faq.id);
    await service.saveFaq({ ...added.faq, hidden: true }, "staff-1");
    expect((await service.visibleFaqs()).some((f) => f.id === added.faq.id)).toBe(false);
    expect((await service.faqs()).some((f) => f.id === added.faq.id)).toBe(true);

    expect(await service.reorderFaqs(["print", "hours"], "staff-1")).toBe(true);
    expect((await service.faqs()).slice(0, 2).map((f) => f.id)).toEqual(["print", "hours"]);
    expect(await service.deleteFaq(added.faq.id, "staff-1")).toBe(true);
    expect((await service.faqs()).some((f) => f.id === added.faq.id)).toBe(false);
  });

  it("refuses what it should not store", async () => {
    const { service } = setup();
    expect(
      await service.saveFaq({ question: { ko: "", en: "" }, answer: { ko: "", en: "" } }, "s"),
    ).toEqual({ error: "question_required" });
    expect(
      await service.saveFaq(
        { question: { ko: "가".repeat(121), en: "" }, answer: { ko: "", en: "" } },
        "s",
      ),
    ).toEqual({ error: "question_too_long" });
    expect(
      await service.saveFaq(
        { id: "Bad Id!", question: { ko: "q", en: "" }, answer: { ko: "", en: "" } },
        "s",
      ),
    ).toEqual({ error: "bad_id" });
    expect(await service.reorderFaqs("print", "s")).toBe(false);
  });
});

describe("a typed question", () => {
  it("is answered from the FAQ, and the conversation continues from its token", async () => {
    const { service, ask, store } = setup();
    const first = await ask("운영 시간이 언제예요?");
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(first.state.thread).toMatchObject({ status: "open", number: 1 });
    expect(first.state.messages.map((m) => m.role)).toEqual(["visitor", "bot"]);
    expect(first.state.messages[1]!.faqIds).toEqual(["hours"]);
    // Only the hash is kept.
    const thread = await store.threadByToken(hashToken(first.token));
    expect(thread!.tokenHash).not.toContain(first.token);

    // The same phone, later: the whole conversation is there.
    const back = await service.poll(first.token);
    expect(back.messages).toHaveLength(2);
    const second = await ask("인쇄해 주나요?", first.token);
    expect(second.state.thread!.number).toBe(1);
    expect((await service.poll(first.token)).messages).toHaveLength(4);
    // Only what is new, with a cursor, and without the FAQ the page already has.
    const fresh = await service.poll(first.token, back.messages.at(-1)!.id);
    expect(fresh.messages).toHaveLength(2);
    expect(fresh.faqs).toBeNull();
    expect(back.faqs!.length).toBeGreaterThan(5);
  });

  it("a wrong or unknown token is no conversation, never someone else's", async () => {
    const { service, ask } = setup();
    await ask("운영 시간이 언제예요?");
    expect((await service.poll("x".repeat(32))).thread).toBeNull();
    expect((await service.poll("short")).thread).toBeNull();
    expect(await service.post({ token: "x".repeat(32), lang: "ko", text: "hi" })).toEqual({
      error: "unknown_thread",
    });
  });

  it("abuse and spam are refused and not stored", async () => {
    const { service, ask } = setup();
    const { token } = await ask("운영 시간이 언제예요?");
    expect(await service.post({ token, lang: "ko", text: "씨발" })).toEqual({
      error: "blocked",
      reason: "abuse",
    });
    expect(await service.post({ token, lang: "ko", text: "http://spam.example" })).toEqual({
      error: "blocked",
      reason: "link",
    });
    expect(await service.post({ token, lang: "ko", text: 123 })).toEqual({ error: "invalid" });
    expect((await service.poll(token)).messages).toHaveLength(2);
    // Abuse as the very first message starts no conversation at all.
    expect(await service.post({ token: null, lang: "ko", text: "개새끼" })).toEqual({
      error: "blocked",
      reason: "abuse",
    });
  });

  it("도배 방지: per minute, then again after the minute has passed", async () => {
    const { service, ask, advance } = setup();
    const { token } = await ask("질문 0번이에요");
    for (let i = 1; i < INQUIRY_CONFIG.limits.perMinute; i++) await ask(`질문 ${i}번이에요`, token);
    expect(await service.post({ token, lang: "ko", text: "한 번 더요" })).toEqual({
      error: "rate",
    });
    advance(61_000);
    expect("error" in (await service.post({ token, lang: "ko", text: "이제 될까요" }))).toBe(false);
  });

  it("도배 방지: per hour", async () => {
    const { service, ask, advance } = setup({ provider: null });
    const { token } = await ask("질문 0");
    for (let i = 1; i < INQUIRY_CONFIG.limits.perHour; i++) {
      advance(11_000);
      await ask(`질문 ${i}`, token);
    }
    advance(11_000);
    expect(await service.post({ token, lang: "ko", text: "또 질문" })).toEqual({ error: "rate" });
  });

  it("a pasted photo link is kept without its token", async () => {
    const { ask } = setup();
    const { state } = await ask(
      `제 사진 https://shalom.example/p/aB3dE6gH9jK2mN5pQ8sT1vW4yZ7cF0xR 영상도 있나요`,
    );
    expect(state.messages[0]!.body).toBe(
      "제 사진 https://shalom.example/p/[사진 링크] 영상도 있나요",
    );
  });
});

describe("the model fails closed, out loud", () => {
  it.each([
    ["an outage", createMockProvider("fail"), "unavailable"],
    ["a hung provider (our timeout)", createMockProvider("slow"), "timeout"],
    ["an unreadable answer", createMockProvider(() => '{"type":"poem"}'), "bad_response"],
    ["a rate limit", createMockProvider(() => "rate_limited"), "rate_limited"],
  ])(
    "%s → 지금은 자동 답변이 어려워요, FAQ and staff still work, staff are told",
    async (_name, provider, code) => {
      const { service, ask, sent } = setup({ provider });
      const { token, state } = await ask("운영 시간이 언제예요?");
      expect(state.messages.at(-1)).toMatchObject({ role: "bot", code: "ai_down", body: "" });
      expect(state.thread!.status).toBe("open");
      expect(state.faqs!.length).toBeGreaterThan(5);
      const { incidents } = await service.console();
      expect(incidents[0]).toMatchObject({ kind: "ai_error", code });
      // The handoff does not need the model.
      const handed = state2(await service.requestStaff({ token, lang: "ko" }));
      expect(handed.thread!.status).toBe("waiting");
      expect(sent.some((m) => m.text.startsWith("🔔"))).toBe(true);
    },
  );

  const state2 = (r: PostResult) => {
    if ("error" in r) throw new Error(JSON.stringify(r));
    return r.state;
  };

  it("no model configured: the same visitor message, and no incident", async () => {
    const { service, ask } = setup({ provider: null });
    const { state } = await ask("운영 시간이 언제예요?");
    expect(state.auto).toBe(false);
    expect(state.messages.at(-1)!.code).toBe("ai_down");
    expect((await service.console()).incidents).toEqual([]);
  });

  it("past the daily limit the model is not called", async () => {
    let calls = 0;
    const provider = createMockProvider(() => {
      calls++;
      return '{"type":"greeting"}';
    });
    const store = new MemoryInquiryStore();
    const { ask, service } = setup({ store, ai: { provider, timeoutMs: 200, dailyLimit: 2 } });
    const a = await ask("안녕하세요");
    await ask("안녕하세요 또 왔어요", a.token);
    const third = await ask("세 번째예요", a.token);
    expect(calls).toBe(2);
    expect(third.state.messages.at(-1)!.code).toBe("ai_down");
    expect((await service.console()).incidents[0]).toMatchObject({ code: "daily_limit" });
  });

  it("a fallback provider answers when the primary cannot", async () => {
    const { ask, service } = setup({
      provider: createMockProvider("fail"),
      aiFallback: { provider: createMockProvider("faq"), timeoutMs: 200 },
    });
    const { state } = await ask("사진을 인쇄해 주나요?");
    expect(state.messages.at(-1)).toMatchObject({ role: "bot", faqIds: ["print"] });
    expect((await service.console()).incidents).toEqual([]);
  });

  it("a model that makes things up shows the FAQ's own words", async () => {
    const { ask } = setup({ provider: createMockProvider("liar") });
    const { state } = await ask("운영 시간이 언제예요?");
    const answer = SEED_FAQS.find((f) => f.id === "hours")!.answer.ko;
    expect(state.messages.at(-1)).toMatchObject({ role: "bot", body: answer });
  });
});

describe("상담사 연결: the five ways a person is called", () => {
  it("1. the button: only after the chatbot has had its turn (D129)", async () => {
    const { service, ask, sent } = setup();
    // No conversation yet: nobody is called and nothing is stored.
    expect(await service.requestStaff({ token: null, lang: "ko" })).toEqual({
      error: "ask_first",
    });
    expect(sent).toHaveLength(0);
    expect((await service.console()).threads).toHaveLength(0);
    // One question, the chatbot's answer, and now the button is offered and works.
    const { token, state: answered } = await ask("운영 시간이 언제예요?");
    expect(answered.thread).toMatchObject({ status: "open", canCallStaff: true });
    expect(sent).toHaveLength(0);
    const r = await service.requestStaff({ token, lang: "ko" });
    if ("error" in r) throw new Error();
    const s = r.state;
    expect(s.thread).toMatchObject({
      status: "waiting",
      reason: "button",
      number: 1,
      canCallStaff: false,
    });
    expect(codes(s).at(-1)).toBe("handoff");
    const alert = alertOf(sent);
    expect(alert.text).toContain("상담 #1");
    expect(alert.text).toContain("상담사 연결 버튼");
    expect(alert.text).toContain(
      "방문자 질문 1개, 자동 답변 1개 · 첫 질문 “운영 시간이 언제예요?”",
    );
    expect(alert.text).toContain("https://shalom.example/admin/inquiries?t=");
  });

  it("2. two questions in a row that the FAQ does not answer", async () => {
    const { ask, sent } = setup();
    const first = await ask("주차장은 어디에 있어요?");
    expect(first.state.thread!.status).toBe("open");
    expect(first.state.messages.at(-1)!.code).toBe("out_of_scope");
    const second = await ask("근처 맛집 추천해 주세요", first.token);
    expect(second.state.thread).toMatchObject({ status: "waiting", reason: "out_of_scope" });
    const alert = alertOf(sent);
    expect(alert.text).toContain("FAQ에 없는 질문 2회");
    expect(alert.text).toContain("방문자 질문 2개");
    expect(alert.text).toContain("첫 질문 “주차장은 어디에 있어요?”");
    expect(alert.text).toContain("· 방문자: 근처 맛집 추천해 주세요");
  });

  it("2b. an answered question in between starts the count again", async () => {
    const { ask } = setup();
    const a = await ask("주차장은 어디에 있어요?");
    await ask("사진을 인쇄해 주나요?", a.token);
    const c = await ask("근처 맛집 추천해 주세요", a.token);
    expect(c.state.thread!.status).toBe("open");
  });

  it("3. a request to remove a photo: the model is not asked, nothing is deleted", async () => {
    let calls = 0;
    const provider = createMockProvider(() => (calls++, '{"type":"greeting"}'));
    const { ask, sent } = setup({ provider });
    const { state } = await ask("미디어월에 올라간 제 사진 지워 주세요");
    expect(calls).toBe(0);
    expect(state.thread).toMatchObject({
      status: "waiting",
      reason: "photo_delete",
      deletionSent: false,
    });
    expect(state.messages.at(-1)!.code).toBe("handoff_delete");
    expect(alertOf(sent).text).toContain("사진 삭제 요청");
  });

  it("4. a complaint", async () => {
    const { ask, sent } = setup();
    const { state } = await ask("직원이 너무 불친절해요");
    expect(state.thread).toMatchObject({ status: "waiting", reason: "complaint" });
    expect(alertOf(sent).text).toContain("사유: 불만");
  });

  it("5. something broken, lost, or someone hurt", async () => {
    for (const text of [
      "부스 화면이 멈췄어요",
      "지갑을 잃어버렸어요",
      "아이가 넘어져서 다쳤어요",
    ]) {
      const { ask, sent } = setup();
      const { state } = await ask(text);
      expect(state.thread, text).toMatchObject({ status: "waiting", reason: "incident" });
      expect(alertOf(sent).text).toContain("고장·분실·부상");
    }
  });

  it("the model may ask for a person too (privacy), and may do nothing else", async () => {
    const provider = createMockProvider(() => '{"type":"handoff","reason":"privacy"}');
    const { ask } = setup({ provider });
    const { state } = await ask("내 얼굴 데이터는 어디에 저장돼요?");
    expect(state.thread).toMatchObject({ status: "waiting", reason: "privacy" });
  });

  it("outside staffed hours the page says so and the alert says so", async () => {
    const { service, callStaff, sent, setNow } = setup();
    setNow("2026-12-01T10:00:00+09:00");
    expect((await service.poll(null)).staffed).toBe(false);
    await callStaff("en");
    expect(alertOf(sent).text).toContain("English · 운영 시간 외");
  });

  it("a second press does not call twice", async () => {
    const { service, state, callStaff, sent } = setup();
    const r = await callStaff();
    state(await service.requestStaff({ token: r.token, lang: "ko" }));
    expect(sent.filter((m) => m.text.startsWith("🔔"))).toHaveLength(1);
  });

  it("Telegram down: the handoff still happens and staff see the failure in /admin", async () => {
    const { service, callStaff } = setup({ telegramFails: true });
    const s = (await callStaff()).state;
    expect(s.thread!.status).toBe("waiting");
    const view = await service.console();
    expect(view.threads[0]!.status).toBe("waiting");
    expect(view.incidents[0]).toMatchObject({ kind: "telegram_error", code: "HTTP 403" });
  });
});

describe("staff answer from Telegram", () => {
  async function waiting() {
    const ctx = setup();
    const r = await ctx.callStaff();
    return { ...ctx, token: r.token, alert: alertOf(ctx.sent) };
  }

  it("a reply to the alert reaches the visitor as STUDIO SHALOM 스태프, with a ✓", async () => {
    const { service, tg, token, alert, sent } = await waiting();
    expect(await tg("안녕하세요, 무엇을 도와드릴까요?", alert.id)).toBe("handled");
    const s = await service.poll(token);
    expect(s.thread!.status).toBe("active");
    const last = s.messages.at(-1)!;
    expect(last).toMatchObject({ role: "staff", body: "안녕하세요, 무엇을 도와드릴까요?" });
    // Nothing about who answered leaves the server.
    expect(JSON.stringify(s)).not.toContain("선재");
    expect(JSON.stringify(s)).not.toContain("텔레그램");
    expect(sent.at(-1)!.text).toBe("✓ #1 방문자에게 전달했어요.");
    // Staff see who it was.
    const view = await service.consoleThread((await service.console()).threads[0]!.id);
    expect(view!.messages.at(-1)!.staffLabel).toBe("텔레그램 · 선재");
  });

  it("a reply to the ✓ keeps the conversation going", async () => {
    const { service, tg, token, alert, sent } = await waiting();
    await tg("첫 답", alert.id);
    await tg("둘째 답", sent.at(-1)!.id);
    expect((await service.poll(token)).messages.slice(-2).map((m) => m.body)).toEqual([
      "첫 답",
      "둘째 답",
    ]);
  });

  it("a message that is not a reply is not delivered; the bot says how", async () => {
    const { service, tg, token, sent } = await waiting();
    const before = (await service.poll(token)).messages.length;
    await tg("다들 저녁 먹었어요?", null);
    expect((await service.poll(token)).messages).toHaveLength(before);
    expect(sent.at(-1)!.text).toContain("알림에 ‘답장’으로 보내 주세요");
  });

  it("/note is kept for staff and never shown to the visitor", async () => {
    const { service, tg, token, alert, sent } = await waiting();
    await tg("/note 어제도 왔던 분, 12/1 19시대 사진", alert.id);
    const s = await service.poll(token);
    expect(JSON.stringify(s)).not.toContain("어제도 왔던 분");
    expect(s.thread!.status).toBe("waiting");
    expect(sent.at(-1)!.text).toBe("✓ #1 메모를 저장했어요. 방문자에게는 보이지 않아요.");
    const view = await service.consoleThread((await service.console()).threads[0]!.id);
    expect(view!.messages.at(-1)).toMatchObject({
      role: "note",
      body: "어제도 왔던 분, 12/1 19시대 사진",
    });
  });

  it("/close ends it: the visitor is told, and nothing more can be sent either way", async () => {
    const { service, tg, token, alert, sent } = await waiting();
    await tg("/close", alert.id);
    const s = await service.poll(token);
    expect(s.thread!.status).toBe("closed");
    expect(s.messages.at(-1)).toMatchObject({ role: "system", code: "closed" });
    expect(sent.at(-1)!.text).toContain("✓ #1 상담을 종료했어요");
    expect(await service.post({ token, lang: "ko", text: "저기요" })).toEqual({ error: "closed" });
    await tg("늦은 답장", alert.id);
    expect(sent.at(-1)!.text).toBe("✗ #1 전달 실패: 이미 끝난 상담이에요.");
    expect((await service.poll(token)).messages.at(-1)!.code).toBe("closed");
  });

  it("staff answering each other in the chat is none of the bot's business", async () => {
    const { service, tg, token, sent } = await waiting();
    const before = sent.length;
    const messages = (await service.poll(token)).messages.length;
    // The chat is the review alerts' chat too: people reply to people there.
    expect(await tg("제가 볼게요", 777, CHAT, "person")).toBe("ignored");
    expect(await tg(null, 777, CHAT, "person")).toBe("ignored");
    expect(sent.length).toBe(before);
    expect((await service.poll(token)).messages.length).toBe(messages);
  });

  it("delivery failures are said in the chat", async () => {
    const { tg, alert, sent } = await waiting();
    // A reply to a message of the bot's that is no 문의 alert (a photo-review alert, D127).
    await tg("답", 999_999);
    expect(sent.at(-1)!.text).toContain("✗ 전달 실패: 문의 알림이 아닌 메시지예요");
    await tg(null, alert.id);
    expect(sent.at(-1)!.text).toContain("✗ 전달 실패: 글자만 보낼 수 있어요");
    await tg("/note", alert.id);
    expect(sent.at(-1)!.text).toContain("✗ #1 전달 실패: 내용이 비었거나");
  });

  it("the same update delivered twice is shown once", async () => {
    const { service, token, alert } = await waiting();
    const update = parseUpdate({
      update_id: 777,
      message: {
        message_id: 1,
        chat: { id: Number(CHAT) },
        from: { first_name: "A" },
        text: "한 번만",
        reply_to_message: { message_id: alert.id },
      },
    });
    await service.handleTelegram(update);
    await service.handleTelegram(update);
    expect((await service.poll(token)).messages.filter((m) => m.body === "한 번만")).toHaveLength(
      1,
    );
  });

  it("another chat is not listened to, and gets no answer", async () => {
    const { service, tg, token, alert, sent } = await waiting();
    const n = sent.length;
    expect(await tg("나도 스태프야", alert.id, "-999")).toBe("ignored");
    expect(sent).toHaveLength(n);
    expect((await service.poll(token)).thread!.status).toBe("waiting");
  });

  it("what the visitor writes next goes to staff, not to the model, and can be answered by reply", async () => {
    const { service, tg, token, ask, sent } = await waiting();
    await ask("제 QR이 안 열려요", token);
    const forwarded = sent.at(-1)!;
    expect(forwarded.text).toBe("💬 #1 방문자: 제 QR이 안 열려요");
    expect((await service.poll(token)).messages.at(-1)!.role).toBe("visitor");
    await tg("링크 다시 만들어 드릴게요", forwarded.id);
    expect((await service.poll(token)).messages.at(-1)).toMatchObject({
      role: "staff",
      body: "링크 다시 만들어 드릴게요",
    });
  });
});

describe("staff answer from /admin: the same conversation", () => {
  it("reply, note and close from the console, alongside Telegram", async () => {
    const { service, tg, sent, callStaff } = setup();
    const r = await callStaff();
    const id = (await service.console()).threads[0]!.id;
    const by = { source: "admin" as const, label: "책임자" };

    expect(await service.staffReply(id, "관리자 화면에서 답해요", by)).toEqual({ ok: true });
    await tg("텔레그램에서도 답해요", alertOf(sent).id);
    expect(await service.staffNote(id, "내부 메모", by)).toEqual({ ok: true });
    const visitor = await service.poll(r.token);
    expect(visitor.messages.filter((m) => m.role === "staff").map((m) => m.body)).toEqual([
      "관리자 화면에서 답해요",
      "텔레그램에서도 답해요",
    ]);
    expect(JSON.stringify(visitor)).not.toContain("내부 메모");
    expect(JSON.stringify(visitor)).not.toContain("책임자");

    expect(await service.staffClose(id, by)).toEqual({ ok: true });
    expect(await service.staffClose(id, by)).toEqual({ ok: false, error: "closed" });
    expect(await service.staffReply(id, "늦음", by)).toEqual({ ok: false, error: "closed" });
    expect(await service.staffReply("00000000-0000-4000-8000-000000000000", "x", by)).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await service.staffReply(id, "   ", by)).toEqual({ ok: false, error: "invalid" });
    expect((await service.poll(r.token)).thread!.status).toBe("closed");
  });
});

describe("5분 재알림", () => {
  it("one reminder after five quiet minutes; the visitor sees 확인 중이에요", async () => {
    const { service, sent, advance, callStaff } = setup();
    const r = await callStaff();
    advance(4 * 60_000 + 59_000);
    expect(await service.runReminders()).toBe(0);
    advance(2_000);
    expect(await service.runReminders()).toBe(1);
    expect(sent.at(-1)!.text).toContain("⏰ 상담 #1 · 5분째 답이 없어요");
    expect((await service.poll(r.token)).messages.at(-1)).toMatchObject({
      role: "system",
      code: "checking",
    });
    advance(10 * 60_000);
    expect(await service.runReminders()).toBe(0);
    // The reminder can be answered by reply as well.
    const id = sent.at(-1)!.id;
    await service.handleTelegram(
      parseUpdate({
        update_id: 1,
        message: {
          message_id: 9,
          chat: { id: Number(CHAT) },
          from: {},
          text: "죄송해요, 지금 봤어요",
          reply_to_message: { message_id: id },
        },
      }),
    );
    expect((await service.poll(r.token)).messages.at(-1)!.body).toBe("죄송해요, 지금 봤어요");
  });

  it("an answered conversation is not reminded", async () => {
    const { service, sent, advance, tg, callStaff } = setup();
    await callStaff();
    await tg("네", alertOf(sent).id);
    advance(6 * 60_000);
    expect(await service.runReminders()).toBe(0);
  });
});

describe("사진 삭제 요청: staff are given what they need; nothing is removed here", () => {
  it("day, hour, note and a screenshot go to staff; the picture stays on the server", async () => {
    const { service, ask, sent, objects, state } = setup();
    const { token } = await ask("제 사진 삭제해 주세요");
    const s = state(
      await service.submitDeletion({
        token,
        date: "2026-12-01",
        slot: "19",
        note: "빨간 체크 틀, 세 명",
      }),
    );
    expect(s.thread).toMatchObject({ reason: "photo_delete", deletionSent: true });
    expect(s.messages.at(-1)!.code).toBe("deletion_received");
    const info = sent.at(-1)!.text;
    expect(info).toContain("🗑 #1 사진 삭제 요청");
    expect(info).toContain("날짜: 2026-12-01 · 시간: 19시대");
    expect(info).toContain("설명: 빨간 체크 틀, 세 명");
    expect(info).toContain("삭제는 관리자 화면에서 사진을 확인한 뒤 직접 해 주세요.");

    const shot = state(await service.attach({ token, data: new Uint8Array([0xff, 0xd8, 9, 9]) }));
    expect(shot.messages.at(-1)).toMatchObject({ role: "visitor", kind: "image", body: "" });
    expect(JSON.stringify(shot)).not.toContain("inquiry/");
    expect(objects.size).toBe(1);
    expect(sent.at(-1)!.text).toContain("🖼 #1 방문자가 캡처 사진을 보냈어요");
    // Staff read it through the console.
    const view = await service.consoleThread((await service.console()).threads[0]!.id);
    const image = view!.messages.find((m) => m.kind === "image")!;
    expect(await service.attachment(view!.thread.id, image.id)).toBeInstanceOf(Uint8Array);
    expect(view!.thread.deletion).toMatchObject({ date: "2026-12-01", slot: "19" });
  });

  it("unknown day and hour are fine; bad values, bad files and too many are refused", async () => {
    const { service, ask, state } = setup();
    const { token } = await ask("사진 삭제해 주세요");
    expect(await service.submitDeletion({ token, date: "12/01", slot: "19", note: "" })).toEqual({
      error: "invalid",
    });
    expect(await service.submitDeletion({ token, date: null, slot: "25", note: "" })).toEqual({
      error: "invalid",
    });
    expect(
      await service.submitDeletion({ token, date: null, slot: "unknown", note: "씨발" }),
    ).toEqual({ error: "blocked", reason: "abuse" });
    state(await service.submitDeletion({ token, date: null, slot: "unknown", note: "" }));
    expect(await service.attach({ token, data: new Uint8Array([1, 2, 3]) })).toEqual({
      error: "image",
    });
    for (let i = 0; i < INQUIRY_CONFIG.limits.attachments; i++)
      state(await service.attach({ token, data: new Uint8Array([0xff, 0xd8]) }));
    expect(await service.attach({ token, data: new Uint8Array([0xff, 0xd8]) })).toEqual({
      error: "too_many",
    });
  });

  it("a picture is only taken once a person is involved", async () => {
    const { service, ask } = setup();
    const { token } = await ask("운영 시간이 언제예요?");
    expect(await service.attach({ token, data: new Uint8Array([0xff, 0xd8]) })).toEqual({
      error: "unavailable",
    });
    expect(await service.attach({ token: null, data: new Uint8Array([0xff, 0xd8]) })).toEqual({
      error: "unknown_thread",
    });
  });
});

describe("보관: deleted 30 days after the event, screenshots included", () => {
  it("nothing goes before its time; then conversations, messages and pictures all go", async () => {
    const { service, ask, state, objects, setNow, store } = setup();
    const { token } = await ask("제 사진 삭제해 주세요");
    state(await service.attach({ token, data: new Uint8Array([0xff, 0xd8]) }));
    expect(objects.size).toBe(1);

    setNow("2026-12-26T09:00:00+09:00");
    expect(await service.purge()).toEqual({ threads: 0, attachments: 0, failed: 0 });
    setNow("2027-01-24T23:00:00+09:00");
    expect(await service.purge()).toEqual({ threads: 0, attachments: 0, failed: 0 });
    expect((await service.poll(token)).thread).not.toBeNull();

    setNow("2027-01-25T00:05:00+09:00");
    expect(await service.purge()).toEqual({ threads: 1, attachments: 1, failed: 0 });
    expect(objects.size).toBe(0);
    expect((await service.poll(token)).thread).toBeNull();
    expect(await store.listThreads({ limit: 10 })).toEqual([]);
    // The FAQ is not a conversation: it stays.
    expect((await service.faqs()).length).toBe(SEED_FAQS.length);
  });

  it("a question asked after the event is kept 30 days from its last message", async () => {
    const { service, ask, setNow } = setup();
    setNow("2027-02-01T12:00:00+09:00");
    const { token } = await ask("운영 시간이 언제예요?");
    setNow("2027-02-20T12:00:00+09:00");
    expect((await service.purge()).threads).toBe(0);
    setNow("2027-03-04T12:00:00+09:00");
    expect((await service.purge()).threads).toBe(1);
    expect((await service.poll(token)).thread).toBeNull();
  });
});

describe("the console", () => {
  it("lists waiting conversations first", async () => {
    const { ask, advance, callStaff, service } = setup();
    await ask("운영 시간이 언제예요?");
    advance(1000);
    await callStaff();
    advance(1000);
    await ask("사진을 인쇄해 주나요?");
    expect((await service.console()).threads.map((t) => t.status)).toEqual([
      "waiting",
      "open",
      "open",
    ]);
  });
});
