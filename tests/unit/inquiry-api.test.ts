// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetInquiryForTests, settleInquiryForTests } from "@/lib/inquiry/server";
import type { VisitorState } from "@/lib/inquiry/service";
import sharp from "sharp";

/**
 * 문의 채팅 through its real route handlers (local backend, the built-in mock model, Telegram
 * replaced at `fetch`): who may call what, and that the three sides (visitor page, Telegram,
 * /admin) are one conversation.
 */
const ORIGIN = "https://shalom.example.org";
const PASSWORD = "shared-enroll-password-for-tests";
const CRON = "c".repeat(40);
const BOT = `123456789:${"B".repeat(35)}`;
const HOOK = "h".repeat(32);
const CHAT = "-1009998887";
let dir: string;
let telegramSent: { method: string; body: Record<string, unknown> }[] = [];
let telegramDown = false;
/** A phone screenshot's worth of picture, with metadata the server must not keep. */
let JPEG: Uint8Array;

beforeAll(async () => {
  JPEG = new Uint8Array(
    await sharp({ create: { width: 360, height: 640, channels: 3, background: "#aa8866" } })
      .withExif({ IFD0: { Copyright: "visitor-secret-exif" } })
      .jpeg()
      .toBuffer(),
  );
  dir = await mkdtemp(path.join(os.tmpdir(), "ftl-inquiry-"));
  Object.assign(process.env, {
    // The hub: staff sign in with the shared password or a PIN (no Supabase in a unit test).
    FTL_ROLE: "hub",
    FTL_DATA_DIR: dir,
    PHOTO_STORE: "local",
    KIOSK_SESSION_SECRET: "s".repeat(48),
    KIOSK_ENROLL_SECRET: PASSWORD,
    CRON_SECRET: CRON,
    PUBLIC_BASE_URL: ORIGIN,
    HELP_AI_PROVIDER: "mock",
    TELEGRAM_BOT_TOKEN: BOT,
    TELEGRAM_CHAT_ID: CHAT,
    TELEGRAM_WEBHOOK_SECRET: HOOK,
  });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

beforeEach(() => {
  resetInquiryForTests();
  telegramSent = [];
  telegramDown = false;
  let id = 500;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (!String(url).startsWith("https://api.telegram.org/"))
      throw new Error(`unexpected fetch ${url}`);
    const method = String(url).split("/").pop()!;
    const body = JSON.parse(init.body as string);
    telegramSent.push({ method, body });
    if (telegramDown)
      return new Response(JSON.stringify({ ok: false, description: "Bad Gateway" }), {
        status: 502,
      });
    const result =
      method === "sendMessage"
        ? { message_id: id++ }
        : method === "getWebhookInfo"
          ? { url: `${ORIGIN}/api/telegram/webhook`, pending_update_count: 0 }
          : true;
    return new Response(JSON.stringify({ ok: true, result }));
  });
});
afterEach(async () => {
  await settleInquiryForTests();
  vi.unstubAllGlobals();
});

let ipSeq = 1;
const visitorIp = () => `198.51.100.${ipSeq++ % 250}`;

async function visit(
  method: "GET" | "POST",
  token: string | null,
  body?: unknown,
  headers: Record<string, string> = {},
  query = "",
) {
  const mod = await import("@/app/api/help/thread/route");
  const request = new Request(`${ORIGIN}/api/help/thread${query}`, {
    method,
    headers: {
      "x-forwarded-for": visitorIp(),
      ...(token ? { "x-help-token": token } : {}),
      ...(method === "POST" ? { "content-type": "application/json", origin: ORIGIN } : {}),
      ...headers,
    },
    body: method === "POST" ? JSON.stringify(body) : undefined,
  });
  const res = await (method === "GET" ? mod.GET(request) : mod.POST(request));
  return {
    status: res.status,
    json: (await res.json()) as Record<string, unknown> & { token?: string; state?: VisitorState },
  };
}

/**
 * A conversation in which staff have been called, the way a visitor gets there (D129): one
 * question, the chatbot's turn, then the button. Shaped like `visit`'s answer, with the key.
 */
async function callStaff() {
  const asked = await visit("POST", null, {
    action: "message",
    lang: "ko",
    text: "운영 시간이 언제예요?",
  });
  const token = asked.json.token!;
  const called = await visit("POST", token, { action: "staff", lang: "ko" });
  return { status: called.status, json: { ...called.json, token } };
}

async function webhook(body: unknown, secret: string | null = HOOK) {
  const { POST } = await import("@/app/api/telegram/webhook/route");
  return POST(
    new Request(`${ORIGIN}/api/telegram/webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(secret === null ? {} : { "x-telegram-bot-api-secret-token": secret }),
      },
      body: JSON.stringify(body),
    }),
  );
}

let updateId = 9000;
const staffReply = (text: string, replyTo: number | null, chat = CHAT) => ({
  update_id: updateId++,
  message: {
    message_id: updateId,
    chat: { id: Number(chat) },
    from: { is_bot: false, first_name: "스태프이름" },
    text,
    ...(replyTo ? { reply_to_message: { message_id: replyTo } } : {}),
  },
});

async function adminCookie() {
  const { POST } = await import("@/app/api/admin/auth/password/route");
  const res = await POST(
    new Request(`${ORIGIN}/api/admin/auth/password`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-forwarded-for": "203.0.113.9",
      },
      body: JSON.stringify({ password: PASSWORD }),
    }),
  );
  return res.headers
    .getSetCookie()
    .find((c) => c.startsWith("ftl_admin="))!
    .split(";")[0]!;
}

async function admin(
  pathname: string,
  cookie: string | null,
  body?: unknown,
  params: Record<string, string> = {},
) {
  const routes: Record<string, () => Promise<Record<string, unknown>>> = {
    "/api/admin/inquiries": () => import("@/app/api/admin/inquiries/route"),
    "/api/admin/faq": () => import("@/app/api/admin/faq/route"),
    "/api/admin/inquiries/telegram": () => import("@/app/api/admin/inquiries/telegram/route"),
    thread: () => import("@/app/api/admin/inquiries/[id]/route"),
    candidates: () => import("@/app/api/admin/inquiries/[id]/candidates/route"),
    attachment: () => import("@/app/api/admin/inquiries/[id]/attachment/[messageId]/route"),
  };
  const key = params.messageId
    ? "attachment"
    : pathname.endsWith("/candidates")
      ? "candidates"
      : params.id
        ? "thread"
        : pathname.split("?")[0]!;
  const mod = await routes[key]!();
  const method = body === undefined ? "GET" : "POST";
  const handler = mod[method] as (
    r: Request,
    c: { params: Promise<Record<string, string>> },
  ) => Promise<Response>;
  return handler(
    new Request(`${ORIGIN}${pathname}`, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(method === "POST" ? { "content-type": "application/json", origin: ORIGIN } : {}),
      },
      body: method === "POST" ? JSON.stringify(body) : undefined,
    }),
    { params: Promise.resolve(params) },
  );
}

const alertId = () => {
  const i = telegramSent.findIndex(
    (c) => c.method === "sendMessage" && String(c.body.text).startsWith("🔔"),
  );
  return 500 + telegramSent.filter((c) => c.method === "sendMessage").indexOf(telegramSent[i]!);
};

describe("visitor routes", () => {
  it("GET without a token: the FAQ and nothing else", async () => {
    const { status, json } = await visit("GET", null);
    expect(status).toBe(200);
    const state = json as unknown as VisitorState;
    expect(state.thread).toBeNull();
    expect(state.messages).toEqual([]);
    expect(state.faqs!.map((f) => f.id)).toContain("hours");
    expect(state.auto).toBe(true);
  });

  it("a question starts a conversation, answers from the FAQ, and hands back the only key to it", async () => {
    const first = await visit("POST", null, {
      action: "message",
      lang: "ko",
      text: "운영 시간이 언제예요?",
    });
    expect(first.status).toBe(200);
    expect(first.json.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(first.json.state!.messages.map((m) => m.role)).toEqual(["visitor", "bot"]);
    const again = await visit("GET", first.json.token!);
    expect((again.json as unknown as VisitorState).messages).toHaveLength(2);
    // The answer carries nothing a browser should not have.
    const text = JSON.stringify(again.json);
    for (const leak of [
      "tokenHash",
      "token_hash",
      "attachmentPath",
      "staffLabel",
      "externalId",
      "source",
    ])
      expect(text, leak).not.toContain(leak);
  });

  it("error codes", async () => {
    const start = await visit("POST", null, {
      action: "message",
      lang: "ko",
      text: "운영 시간이 언제예요?",
    });
    const token = start.json.token!;
    expect(
      (await visit("POST", token, { action: "message", lang: "ko", text: "씨발" })).status,
    ).toBe(422);
    expect(
      (await visit("POST", "z".repeat(32), { action: "message", lang: "ko", text: "hi there" }))
        .status,
    ).toBe(404);
    expect((await visit("POST", token, { action: "dance" })).status).toBe(400);
    expect(
      (await visit("POST", token, { action: "deletion", date: "nope", slot: "19" })).status,
    ).toBe(400);
    expect((await visit("POST", null, { action: "deletion", date: null, slot: "19" })).status).toBe(
      404,
    );
  });

  it("상담사 연결 before any question is refused: the chatbot goes first (D129)", async () => {
    const res = await visit("POST", null, { action: "staff", lang: "ko" });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: "ask_first" });
    expect(telegramSent).toHaveLength(0);
    // After one question the same button works, and only then is a person called.
    const start = await callStaff();
    expect(start.status).toBe(200);
    expect(start.json.state!.thread).toMatchObject({ status: "waiting", reason: "button" });
    expect(telegramSent.some((m) => String(m.body.text).startsWith("🔔"))).toBe(true);
  });

  it("a cross-site POST is refused", async () => {
    const res = await visit(
      "POST",
      null,
      { action: "staff", lang: "ko" },
      { origin: "https://evil.example" },
    );
    expect(res.status).toBe(403);
  });

  it("one address cannot open conversations without end", async () => {
    const ip = "198.51.100.251";
    let last = 200;
    for (let i = 0; i < 61; i++)
      last = (await visit("POST", null, { action: "staff", lang: "ko" }, { "x-forwarded-for": ip }))
        .status;
    expect(last).toBe(429);
  }, 20_000);

  it("a screenshot: only with a conversation that has a person on it, re-encoded, never echoed", async () => {
    const { POST } = await import("@/app/api/help/attachment/route");
    const upload = (token: string | null, data: Uint8Array = JPEG) =>
      POST(
        new Request(`${ORIGIN}/api/help/attachment`, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "image/jpeg",
            "x-forwarded-for": visitorIp(),
            ...(token ? { "x-help-token": token } : {}),
          },
          body: data as BodyInit,
        }),
      );
    expect((await upload(null)).status).toBe(404);
    const open = await visit("POST", null, {
      action: "message",
      lang: "ko",
      text: "운영 시간이 언제예요?",
    });
    expect((await upload(open.json.token!)).status).toBe(409);
    const del = await visit("POST", null, {
      action: "message",
      lang: "ko",
      text: "제 사진 삭제해 주세요",
    });
    expect((await upload(del.json.token!, new Uint8Array([1, 2, 3, 4]))).status).toBe(415);
    const ok = await upload(del.json.token!);
    expect(ok.status).toBe(200);
    const state = ((await ok.json()) as { state: VisitorState }).state;
    expect(state.messages.at(-1)).toMatchObject({ kind: "image", body: "" });
  });
});

describe("Telegram webhook", () => {
  it("a call without the secret, or with another one, is refused before anything happens", async () => {
    const start = await callStaff();
    const update = staffReply("몰래 보낸 답", alertId());
    expect((await webhook(update, null)).status).toBe(401);
    expect((await webhook(update, "wrong-secret-wrong-secret-wrong")).status).toBe(401);
    expect((await webhook(update, HOOK.toUpperCase())).status).toBe(401);
    expect((await webhook(update, `${HOOK}x`)).status).toBe(401);
    const state = (await visit("GET", start.json.token!)).json as unknown as VisitorState;
    expect(state.messages.some((m) => m.role === "staff")).toBe(false);
    expect(state.thread!.status).toBe("waiting");
  });

  it("with the secret: the reply is on the visitor's next poll, as STUDIO SHALOM 스태프", async () => {
    const start = await callStaff();
    const t0 = performance.now();
    const res = await webhook(staffReply("안녕하세요, 스태프예요", alertId()));
    expect(res.status).toBe(200);
    const poll = await visit("GET", start.json.token!, undefined, {}, "?after=1");
    const ms = performance.now() - t0;
    const state = poll.json as unknown as VisitorState;
    expect(state.thread!.status).toBe("active");
    expect(state.messages.at(-1)).toMatchObject({ role: "staff", body: "안녕하세요, 스태프예요" });
    expect(JSON.stringify(state)).not.toContain("스태프이름");
    expect(telegramSent.at(-1)!.body.text).toBe(
      `✓ #${state.thread!.number} 방문자에게 전달했어요.`,
    );
    // Server-side time from Telegram's call to the visitor's poll answer (no network in it).
    expect(ms).toBeLessThan(1000);
  });

  it("a plain message, /note and /close", async () => {
    const start = await callStaff();
    const alert = alertId();
    await webhook(staffReply("그냥 한 말", null));
    expect(String(telegramSent.at(-1)!.body.text)).toContain("알림에 ‘답장’으로 보내 주세요");
    await webhook(staffReply("/note 내부 메모예요", alert));
    await webhook(staffReply("/close", alert));
    const state = (await visit("GET", start.json.token!)).json as unknown as VisitorState;
    expect(JSON.stringify(state)).not.toContain("내부 메모예요");
    expect(JSON.stringify(state)).not.toContain("그냥 한 말");
    expect(state.thread!.status).toBe("closed");
    expect(state.messages.at(-1)!.code).toBe("closed");
    expect(
      (await visit("POST", start.json.token!, { action: "message", lang: "ko", text: "저기요" }))
        .status,
    ).toBe(409);
  });

  it("garbage with the right secret is a 400, an unknown update a quiet 200", async () => {
    const { POST } = await import("@/app/api/telegram/webhook/route");
    const bad = await POST(
      new Request(`${ORIGIN}/api/telegram/webhook`, {
        method: "POST",
        headers: { "x-telegram-bot-api-secret-token": HOOK },
        body: "{not json",
      }),
    );
    expect(bad.status).toBe(400);
    const other = await webhook({ update_id: 1, channel_post: {} });
    expect(other.status).toBe(200);
    expect(await other.json()).toEqual({ ok: true, outcome: "ignored" });
  });

  it("with no Telegram configured the route does not exist", async () => {
    const saved = process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    resetInquiryForTests();
    try {
      expect((await webhook(staffReply("x", 1))).status).toBe(404);
      // And the chat itself still works: FAQ, questions, handoff.
      const start = await callStaff();
      expect(start.json.state!.thread!.status).toBe("waiting");
    } finally {
      Object.assign(process.env, {
        TELEGRAM_BOT_TOKEN: saved,
        TELEGRAM_CHAT_ID: CHAT,
        TELEGRAM_WEBHOOK_SECRET: HOOK,
      });
      resetInquiryForTests();
    }
  });
});

describe("staff routes: the ordinary /admin login, nothing else", () => {
  it("without a staff session every route is 401; a visitor token is not a staff session", async () => {
    const start = await callStaff();
    const id = "00000000-0000-4000-8000-000000000000";
    expect((await admin("/api/admin/inquiries", null)).status).toBe(401);
    expect((await admin("/api/admin/faq", null)).status).toBe(401);
    expect((await admin("/api/admin/faq", null, { action: "delete", id: "hours" })).status).toBe(
      401,
    );
    expect(
      (await admin(`/api/admin/inquiries/${id}`, null, { action: "close" }, { id })).status,
    ).toBe(401);
    expect(
      (await admin(`/api/admin/inquiries/${id}/candidates`, null, undefined, { id })).status,
    ).toBe(401);
    expect(
      (
        await admin(`/api/admin/inquiries/${id}/attachment/1`, null, undefined, {
          id,
          messageId: "1",
        })
      ).status,
    ).toBe(401);
    expect(
      (await admin("/api/admin/inquiries/telegram", null, { action: "register" })).status,
    ).toBe(401);
    expect((await admin("/api/admin/inquiries", `x-help-token=${start.json.token}`)).status).toBe(
      401,
    );
  });

  it("console: list, read with notes, reply, note, close; the visitor sees the reply at once", async () => {
    const cookie = await adminCookie();
    const start = await visit("POST", null, {
      action: "message",
      lang: "ko",
      text: "직원이 너무 불친절해요",
    });
    const list = (await (await admin("/api/admin/inquiries", cookie)).json()) as {
      threads: { id: string; status: string; reason: string; number: number }[];
      setup: Record<string, unknown>;
    };
    expect(list.setup).toMatchObject({
      telegram: "on",
      ai: "on",
      aiName: "mock",
      webhookUrl: `${ORIGIN}/api/telegram/webhook`,
    });
    const thread = list.threads[0]!;
    expect(thread).toMatchObject({ status: "waiting", reason: "complaint" });
    expect(JSON.stringify(list)).not.toContain("tokenHash");

    const id = thread.id;
    expect(
      (
        await admin(
          `/api/admin/inquiries/${id}`,
          cookie,
          { action: "reply", text: "죄송합니다. 바로 확인할게요." },
          { id },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await admin(
          `/api/admin/inquiries/${id}`,
          cookie,
          { action: "note", text: "19시대 부스 근무자 확인" },
          { id },
        )
      ).status,
    ).toBe(200);
    const visitor = (await visit("GET", start.json.token!)).json as unknown as VisitorState;
    expect(visitor.messages.at(-1)).toMatchObject({
      role: "staff",
      body: "죄송합니다. 바로 확인할게요.",
    });
    expect(JSON.stringify(visitor)).not.toContain("19시대 부스 근무자 확인");

    const view = (await (
      await admin(`/api/admin/inquiries/${id}`, cookie, undefined, { id })
    ).json()) as {
      thread: { status: string };
      messages: { role: string; body: string; staffLabel: string | null }[];
    };
    expect(view.thread.status).toBe("active");
    expect(view.messages.map((m) => m.role)).toEqual(["visitor", "system", "staff", "note"]);
    expect(view.messages[2]!.staffLabel).toBeTruthy();

    expect(
      (await admin(`/api/admin/inquiries/${id}`, cookie, { action: "close" }, { id })).status,
    ).toBe(200);
    expect(
      (await admin(`/api/admin/inquiries/${id}`, cookie, { action: "reply", text: "늦음" }, { id }))
        .status,
    ).toBe(409);
    expect(
      (await admin(`/api/admin/inquiries/${id}`, cookie, { action: "burn" }, { id })).status,
    ).toBe(400);
    expect(
      ((await visit("GET", start.json.token!)).json as unknown as VisitorState).thread!.status,
    ).toBe("closed");
  });

  it("FAQ: an edit is on the visitor's page and in the automatic answer at once", async () => {
    const cookie = await adminCookie();
    const before = (await visit("GET", null)).json as unknown as VisitorState;
    expect(before.faqs!.find((f) => f.id === "location")!.answer.ko).toBe(
      "제주성안교회 지하 1층, 식당 옆에 있어요.",
    );
    const save = await admin("/api/admin/faq", cookie, {
      action: "save",
      faq: {
        id: "location",
        question: { ko: "부스는 어디에 있어요?", en: "Where is the booth?" },
        answer: { ko: "본당 1층 로비에 있어요.", en: "In the lobby on the first floor." },
      },
    });
    expect(save.status).toBe(200);
    const after = (await visit("GET", null)).json as unknown as VisitorState;
    expect(after.faqs!.find((f) => f.id === "location")!.answer.ko).toBe("본당 1층 로비에 있어요.");
    const asked = await visit("POST", null, {
      action: "message",
      lang: "ko",
      text: "부스는 어디에 있어요?",
    });
    expect(asked.json.state!.messages.at(-1)).toMatchObject({
      role: "bot",
      body: "본당 1층 로비에 있어요.",
      faqIds: ["location"],
    });

    // Hide it: gone from the page and from the model.
    await admin("/api/admin/faq", cookie, {
      action: "save",
      faq: {
        id: "location",
        question: { ko: "부스는 어디에 있어요?", en: "" },
        answer: { ko: "본당 1층 로비에 있어요.", en: "" },
        hidden: true,
      },
    });
    expect(
      ((await visit("GET", null)).json as unknown as VisitorState).faqs!.some(
        (f) => f.id === "location",
      ),
    ).toBe(false);
    const hidden = await visit("POST", null, {
      action: "message",
      lang: "ko",
      text: "부스는 어디에 있어요?",
    });
    expect(hidden.json.state!.messages.at(-1)!.code).toBe("out_of_scope");

    expect(
      (await admin("/api/admin/faq", cookie, { action: "order", ids: ["print", "hours"] })).status,
    ).toBe(200);
    expect(
      ((await visit("GET", null)).json as unknown as VisitorState)
        .faqs!.slice(0, 2)
        .map((f) => f.id),
    ).toEqual(["print", "hours"]);
    expect((await admin("/api/admin/faq", cookie, { action: "delete", id: "print" })).status).toBe(
      200,
    );
    expect((await admin("/api/admin/faq", cookie, { action: "delete", id: "print" })).status).toBe(
      404,
    );
    expect(
      (await admin("/api/admin/faq", cookie, { action: "save", faq: { question: { ko: "" } } }))
        .status,
    ).toBe(400);
  });

  it("deletion request: the visitor's hour gives staff candidates; the screenshot is staff-only", async () => {
    const cookie = await adminCookie();
    const start = await visit("POST", null, {
      action: "message",
      lang: "ko",
      text: "미디어월에서 제 사진 내려 주세요",
    });
    const token = start.json.token!;
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
    expect(
      (
        await visit("POST", token, {
          action: "deletion",
          date: today,
          slot: "unknown",
          note: "체크 틀",
        })
      ).status,
    ).toBe(200);
    const { POST } = await import("@/app/api/help/attachment/route");
    await POST(
      new Request(`${ORIGIN}/api/help/attachment`, {
        method: "POST",
        headers: { origin: ORIGIN, "x-help-token": token, "x-forwarded-for": visitorIp() },
        body: JPEG as BodyInit,
      }),
    );
    const list = (await (await admin("/api/admin/inquiries", cookie)).json()) as {
      threads: { id: string; reason: string }[];
    };
    const id = list.threads.find((t) => t.reason === "photo_delete")!.id;
    const view = (await (
      await admin(`/api/admin/inquiries/${id}`, cookie, undefined, { id })
    ).json()) as {
      thread: { deletion: Record<string, unknown> };
      messages: { id: number; kind: string }[];
    };
    expect(view.thread.deletion).toMatchObject({ date: today, slot: "unknown", note: "체크 틀" });
    const image = view.messages.find((m) => m.kind === "image")!;
    const picture = await admin(
      `/api/admin/inquiries/${id}/attachment/${image.id}`,
      cookie,
      undefined,
      { id, messageId: String(image.id) },
    );
    expect(picture.status).toBe(200);
    expect(picture.headers.get("content-type")).toBe("image/jpeg");
    expect(picture.headers.get("cache-control")).toBe("private, no-store");
    const bytes = new Uint8Array(await picture.arrayBuffer());
    expect([bytes[0], bytes[1]]).toEqual([0xff, 0xd8]);
    // Our own JPEG: what the phone wrote into the file is gone.
    expect(Buffer.from(JPEG).includes("visitor-secret-exif")).toBe(true);
    expect(Buffer.from(bytes).includes("visitor-secret-exif")).toBe(false);

    const candidates = await admin(`/api/admin/inquiries/${id}/candidates`, cookie, undefined, {
      id,
    });
    expect(candidates.status).toBe(200);
    expect(await candidates.json()).toMatchObject({ date: today, slot: "unknown", photos: [] });
  });

  it("Telegram from /admin: status, register (with our secret), test; failures are said", async () => {
    const cookie = await adminCookie();
    const register = await admin("/api/admin/inquiries/telegram", cookie, { action: "register" });
    expect(await register.json()).toMatchObject({
      ok: true,
      registered: true,
      expected: `${ORIGIN}/api/telegram/webhook`,
    });
    const call = telegramSent.find((c) => c.method === "setWebhook")!;
    expect(call.body).toMatchObject({ url: `${ORIGIN}/api/telegram/webhook`, secret_token: HOOK });
    expect(
      JSON.stringify(
        await (await admin("/api/admin/inquiries/telegram", cookie, { action: "status" })).json(),
      ),
    ).not.toContain(HOOK);
    expect(
      await (await admin("/api/admin/inquiries/telegram", cookie, { action: "test" })).json(),
    ).toEqual({ ok: true, sent: true });
    telegramDown = true;
    const failed = await admin("/api/admin/inquiries/telegram", cookie, { action: "test" });
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({ error: "telegram_failed", detail: "Bad Gateway" });
  });
});

describe("cron", () => {
  it("needs the cron secret; runs reminders and retention", async () => {
    const { GET } = await import("@/app/api/cron/inquiry/route");
    const call = (auth?: string) =>
      GET(
        new Request(`${ORIGIN}/api/cron/inquiry`, { headers: auth ? { authorization: auth } : {} }),
      );
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong")).status).toBe(401);
    const ok = await call(`Bearer ${CRON}`);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ reminders: 0, threads: 0, attachments: 0, failed: 0 });
  });

  it("time moved forward: the reminder goes out, then the conversation is deleted on its day", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T19:00:00+09:00") });
    try {
      const { GET } = await import("@/app/api/cron/inquiry/route");
      const cron = async () =>
        (await (
          await GET(
            new Request(`${ORIGIN}/api/cron/inquiry`, {
              headers: { authorization: `Bearer ${CRON}` },
            }),
          )
        ).json()) as Record<string, number>;
      const start = await callStaff();
      await settleInquiryForTests();
      vi.setSystemTime(new Date("2026-12-01T19:05:01+09:00"));
      expect((await cron()).reminders).toBe(1);
      expect(String(telegramSent.at(-1)!.body.text)).toContain("5분째 답이 없어요");
      const state = (await visit("GET", start.json.token!)).json as unknown as VisitorState;
      expect(state.messages.at(-1)!.code).toBe("checking");
      await settleInquiryForTests();

      vi.setSystemTime(new Date("2027-01-20T12:00:00+09:00"));
      expect((await cron()).threads).toBe(0);
      vi.setSystemTime(new Date("2027-01-21T03:17:00+09:00"));
      expect((await cron()).threads).toBe(1);
      expect(
        ((await visit("GET", start.json.token!)).json as unknown as VisitorState).thread,
      ).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
