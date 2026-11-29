import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { NOTIFY_CONFIG } from "@/config/notify";
import { parseTelegram } from "@/lib/server/env";
import { ReviewAlertService, type AlertSender } from "@/lib/notify/review-alerts";
import { sendTelegramAlert, type FetchLike } from "@/lib/notify/telegram";
import { createMemoryBackend } from "@/lib/storage/memory-backend";
import type { AiReview, PhotoRow } from "@/lib/storage/types";

/**
 * Review alerts (lib/notify, 2026-11-29): the server tells the staff chat the moment a photo
 * needs a person, reminds while nobody handles it, never twice at once, and says on /admin when
 * it cannot. Telegram is a mock here: no request leaves the test.
 */

// Shaped like a real token (digits, colon, 35 characters) but not one.
const TARGET = {
  botToken: "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  chatId: "-1001234567890",
};
const T0 = Date.UTC(2026, 11, 5, 10, 0);

function ai(status: AiReview["status"], over: Partial<AiReview> = {}): AiReview {
  return {
    status,
    attempts: 1,
    nextAttemptAt: null,
    claim: null,
    claimUntil: null,
    reason: null,
    categories: [],
    provider: "mock",
    model: "m",
    latencyMs: 100,
    queuedAt: new Date(T0 - 5_000).toISOString(),
    reviewedAt: new Date(T0 - 1_000).toISOString(),
    ...over,
  };
}

function row(over: Partial<PhotoRow> = {}): PhotoRow {
  const id = randomUUID();
  return {
    id,
    sessionId: randomUUID(),
    kioskId: null,
    frameId: "film4-cream",
    mime: "image/jpeg",
    bytes: 10,
    objectPath: `p/${id}.jpg`,
    thumbPath: null,
    tokenHash: id,
    tokenExpiresAt: new Date(T0 + 86_400_000).toISOString(),
    retentionExpiresAt: new Date(T0 + 86_400_000).toISOString(),
    wallConsent: true,
    wallPublic: false,
    moderationStatus: "PENDING",
    deletedAt: null,
    objectDeletedAt: null,
    videoMime: null,
    videoBytes: null,
    createdAt: new Date(T0 - 60_000).toISOString(),
    updatedAt: new Date(T0 - 60_000).toISOString(),
    ai: ai("UNSAFE", { categories: ["gesture"] }),
    ...over,
  };
}

function setup(opts: { target?: typeof TARGET | null; send?: AlertSender } = {}) {
  const backend = createMemoryBackend();
  let now = T0;
  const sent: { text: string; photo: boolean; buttons: string[] }[] = [];
  const send: AlertSender =
    opts.send ??
    (async (_t, m) => {
      sent.push({ text: m.text, photo: !!m.photo, buttons: m.buttons.map((b) => b.url) });
      return { ok: true, method: m.photo ? "sendPhoto" : "sendMessage" };
    });
  const log = vi.fn();
  const service = new ReviewAlertService(backend, {
    target: opts.target === undefined ? TARGET : opts.target,
    problem: opts.target === null ? "not_configured" : null,
    send,
    baseUrl: new URL("https://studio.example.org"),
    preview: async () => new Uint8Array([0xff, 0xd8, 0xff]),
    timeZone: "Asia/Seoul",
    now: () => new Date(now),
    log,
  });
  return {
    backend,
    service,
    sent,
    log,
    advance: (ms: number) => {
      now += ms;
    },
    add: async (r: PhotoRow) => {
      await backend.photos.insert(r);
      return r;
    },
  };
}

describe("review alerts: who is announced", () => {
  it("a photo the AI flagged goes out at once, with a preview, the time and links", async () => {
    const t = setup();
    const p = await t.add(row());
    expect(await t.service.notify(p.id)).toBe("sent");
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.photo).toBe(true);
    expect(t.sent[0]!.text).toContain("사람 확인이 필요한 사진");
    // 09:59 UTC = 18:59 in Seoul.
    expect(t.sent[0]!.text).toMatch(/18:59/);
    expect(t.sent[0]!.text).toContain("욕설 손동작");
    expect(t.sent[0]!.buttons).toEqual([
      `https://studio.example.org/admin/review/${p.id}?do=approve`,
      `https://studio.example.org/admin/review/${p.id}?do=reject`,
    ]);
  });

  it("uncertain, failed, skipped and manual-mode photos too; approved, queued, no-consent never", async () => {
    const t = setup();
    for (const r of [
      row({ ai: ai("UNCERTAIN") }),
      row({ ai: ai("FAILED", { reason: "timeout" }) }),
      row({ ai: ai("SKIPPED", { reason: "manual_mode" }) }),
      row({ ai: undefined }),
    ]) {
      await t.add(r);
      expect(await t.service.notify(r.id)).toBe("sent");
    }
    for (const r of [
      row({ moderationStatus: "APPROVED", ai: ai("SAFE") }),
      row({ ai: ai("QUEUED") }),
      row({ wallConsent: false }),
      row({ moderationStatus: "HIDDEN" }),
    ]) {
      await t.add(r);
      expect(await t.service.notify(r.id)).toBe("not_needed");
    }
    expect(t.sent).toHaveLength(4);
  });

  it("the fast path sends once; a second call is not due", async () => {
    const t = setup();
    const p = await t.add(row());
    expect(await t.service.notify(p.id)).toBe("sent");
    expect(await t.service.notify(p.id)).toBe("not_due");
    t.advance(10 * 60_000);
    // Reminders are the sweep's, not the fast path's.
    expect(await t.service.notify(p.id)).toBe("not_due");
    expect(t.sent).toHaveLength(1);
  });
});

describe("review alerts: reminders", () => {
  it("again after renotifyMinutes while nobody handled it; never once it is handled", async () => {
    const t = setup();
    const p = await t.add(row());
    await t.service.notify(p.id);
    t.advance(4 * 60_000);
    await t.service.sweep();
    expect(t.sent).toHaveLength(1);
    t.advance(60_000);
    await t.service.sweep();
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]!.text).toContain("재알림 1회째");
    // A person approves it: no more reminders.
    await t.backend.photos.transition({
      photoId: p.id,
      from: "PENDING",
      to: "APPROVED",
      actor: { type: "staff", id: randomUUID() },
      action: "approve",
    });
    t.advance(10 * 60_000);
    await t.service.sweep();
    expect(t.sent).toHaveLength(2);
  });

  it("follows the staff setting (2 minutes)", async () => {
    const t = setup();
    await t.backend.settings.update(
      {
        wallRotation: {
          ...(await t.backend.settings.get()).wallRotation,
          renotifyMinutes: 2,
        },
      },
      randomUUID(),
    );
    const p = await t.add(row());
    await t.service.notify(p.id);
    t.advance(2 * 60_000);
    await t.service.sweep();
    expect(t.sent).toHaveLength(2);
  });

  it("stops after maxReminders", async () => {
    const t = setup();
    const p = await t.add(row());
    await t.service.notify(p.id);
    for (let i = 0; i < NOTIFY_CONFIG.maxReminders + 5; i++) {
      t.advance(5 * 60_000);
      await t.service.sweep();
    }
    expect(t.sent).toHaveLength(NOTIFY_CONFIG.maxReminders + 1);
  });

  it("the sweep also catches a first alert the fast path missed", async () => {
    const t = setup();
    await t.add(row());
    await t.service.sweep();
    expect(t.sent).toHaveLength(1);
  });

  it("a backlog older than maxAgeMs is not announced one by one", async () => {
    const t = setup();
    await t.add(row({ createdAt: new Date(T0 - NOTIFY_CONFIG.maxAgeMs - 1).toISOString() }));
    await t.service.sweep();
    expect(t.sent).toHaveLength(0);
  });
});

describe("review alerts: failures are visible, never silent", () => {
  it("Telegram failing: recorded as a code, retried after retryAfterMs, shown in the overview", async () => {
    let fail = true;
    const sends: string[] = [];
    const t = setup({
      send: async (_t, m) => {
        sends.push(m.text);
        return fail ? { ok: false, code: "http_403" } : { ok: true, method: "sendPhoto" };
      },
    });
    const p = await t.add(row());
    expect(await t.service.notify(p.id)).toBe("failed");
    const o = await t.service.overview();
    expect(o.lastFailureCode).toBe("http_403");
    expect(o.lastSuccessAt).toBeNull();
    // Not before the retry time.
    t.advance(NOTIFY_CONFIG.retryAfterMs - 1000);
    await t.service.sweep();
    expect(sends).toHaveLength(1);
    fail = false;
    t.advance(2000);
    await t.service.sweep();
    expect(sends).toHaveLength(2);
    expect((await t.service.overview()).lastSuccessAt).not.toBeNull();
    expect(t.log).toHaveBeenCalledWith(
      "review_alert",
      expect.objectContaining({ ok: false, code: "http_403" }),
      "warn",
    );
  });

  it("env missing: nothing is sent, the overview says not configured", async () => {
    const t = setup({ target: null });
    const p = await t.add(row());
    expect(await t.service.notify(p.id)).toBe("off");
    await t.service.sweep();
    expect(t.sent).toHaveLength(0);
    const o = await t.service.overview();
    expect(o.configured).toBe(false);
    expect(o.problem).toBe("not_configured");
  });

  it("the alert record cannot be written: nothing is sent (no risk of doubles), and it says so", async () => {
    const t = setup();
    vi.spyOn(t.backend.reviewAlerts, "claim").mockRejectedValue(new Error("relation missing"));
    const p = await t.add(row());
    expect(await t.service.notify(p.id)).toBe("storage_error");
    expect(t.sent).toHaveLength(0);
    expect((await t.service.overview()).storageProblem).toBe("alert_claim_failed");
  });

  it("two senders at once: one message", async () => {
    const t = setup();
    const p = await t.add(row());
    const [a, b] = await Promise.all([t.service.notify(p.id), t.service.notify(p.id)]);
    expect([a, b].sort()).toEqual(["sent", "taken"]);
    expect(t.sent).toHaveLength(1);
  });
});

describe("telegram client", () => {
  const msg = { text: "hello", photo: new Uint8Array([1, 2, 3]), buttons: [] };

  it("sendPhoto first; on failure the same words with sendMessage", async () => {
    const calls: string[] = [];
    const fetchMock: FetchLike = async (url) => {
      calls.push(url.replace(TARGET.botToken, "<token>"));
      return url.endsWith("/sendPhoto")
        ? new Response(JSON.stringify({ ok: false, description: `bad ${TARGET.botToken}` }), {
            status: 400,
          })
        : new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const r = await sendTelegramAlert(TARGET, msg, { fetch: fetchMock, timeoutMs: 1000 });
    expect(r).toEqual({ ok: true, method: "sendMessage" });
    expect(calls).toEqual([
      "https://api.telegram.org/bot<token>/sendPhoto",
      "https://api.telegram.org/bot<token>/sendMessage",
    ]);
  });

  it("errors are codes: never the token or Telegram's text", async () => {
    const fetchMock: FetchLike = async () =>
      new Response(JSON.stringify({ ok: false, description: TARGET.botToken }), { status: 401 });
    const r = await sendTelegramAlert(TARGET, msg, { fetch: fetchMock, timeoutMs: 1000 });
    expect(r).toEqual({ ok: false, code: "http_401" });
    expect(JSON.stringify(r)).not.toContain(TARGET.botToken);
  });

  it("a hang is a timeout", async () => {
    const fetchMock: FetchLike = (_url, init) =>
      new Promise((_, reject) =>
        init.signal!.addEventListener("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
        ),
      );
    const r = await sendTelegramAlert(
      TARGET,
      { ...msg, photo: null },
      { fetch: fetchMock, timeoutMs: 20 },
    );
    expect(r).toEqual({ ok: false, code: "timeout" });
  });

  it("only https buttons; links also go in the text message", async () => {
    let body = "";
    const fetchMock: FetchLike = async (_url, init) => {
      body = String(init.body);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    await sendTelegramAlert(
      TARGET,
      { text: "t", photo: null, buttons: [{ text: "열기", url: "http://192.168.0.2/admin" }] },
      { fetch: fetchMock, timeoutMs: 1000 },
    );
    expect(JSON.parse(body).text).toContain("열기: http://192.168.0.2/admin");
  });
});

describe("telegram env", () => {
  it("both or nothing, shape checked, never a ConfigError", () => {
    expect(parseTelegram({})).toEqual({ telegram: null, telegramProblem: "not_configured" });
    expect(parseTelegram({ TELEGRAM_BOT_TOKEN: TARGET.botToken }).telegramProblem).toBe(
      "missing_chat_id",
    );
    expect(parseTelegram({ TELEGRAM_CHAT_ID: TARGET.chatId }).telegramProblem).toBe(
      "missing_token",
    );
    expect(
      parseTelegram({ TELEGRAM_BOT_TOKEN: "nope", TELEGRAM_CHAT_ID: TARGET.chatId })
        .telegramProblem,
    ).toBe("bad_token");
    expect(
      parseTelegram({ TELEGRAM_BOT_TOKEN: TARGET.botToken, TELEGRAM_CHAT_ID: "room" })
        .telegramProblem,
    ).toBe("bad_chat_id");
    expect(
      parseTelegram({ TELEGRAM_BOT_TOKEN: TARGET.botToken, TELEGRAM_CHAT_ID: TARGET.chatId }),
    ).toEqual({ telegram: TARGET, telegramProblem: null });
  });
});
