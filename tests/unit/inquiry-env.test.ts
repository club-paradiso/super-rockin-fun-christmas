// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseInquiryEnv } from "@/lib/inquiry/env";
import { parseTelegram } from "@/lib/server/env";
import { clip, createTelegramClient, TelegramError } from "@/lib/telegram/client";
import { parseCommand, parseUpdate } from "@/lib/telegram/updates";

const TOKEN = `123456789:${"A".repeat(35)}`;
const SECRET = "w".repeat(32);
const tg = {
  TELEGRAM_BOT_TOKEN: TOKEN,
  TELEGRAM_CHAT_ID: "-1001234567890",
  TELEGRAM_WEBHOOK_SECRET: SECRET,
};

describe("문의 채팅 settings: a mistake turns one part off and says why; it never throws", () => {
  it("nothing set: no Telegram, no model, no problem", () => {
    expect(parseInquiryEnv({}, true)).toEqual({
      telegram: null,
      telegramProblem: null,
      ai: null,
      aiProblem: null,
      aiFallback: null,
      aiFallbackProblem: null,
    });
  });

  it("the stand-in address is for tests: a real deployment never reads it", () => {
    const env = { ...tg, TELEGRAM_API_ROOT: "http://127.0.0.1:3104" };
    expect(parseInquiryEnv(env, true).telegram).not.toHaveProperty("apiRoot");
    expect(parseTelegram(env, true).telegram).not.toHaveProperty("apiRoot");
    expect(parseTelegram(env).telegram).not.toHaveProperty("apiRoot");
    expect(parseInquiryEnv(env, false).telegram!.apiRoot).toBe("http://127.0.0.1:3104");
    // The review alerts (D127) go to the same place: one bot, one chat, one stand-in.
    expect(parseTelegram(env, false).telegram).toEqual({
      botToken: TOKEN,
      chatId: "-1001234567890",
      apiRoot: "http://127.0.0.1:3104",
    });
  });

  it("Telegram needs all three, well formed", () => {
    expect(parseInquiryEnv(tg, true).telegram).toEqual({
      botToken: TOKEN,
      chatId: "-1001234567890",
      webhookSecret: SECRET,
    });
    const problem = (env: Record<string, string>) => parseInquiryEnv({ ...tg, ...env }, true);
    expect(problem({ TELEGRAM_BOT_TOKEN: "" }).telegramProblem).toMatch(
      /TELEGRAM_BOT_TOKEN is missing/,
    );
    expect(problem({ TELEGRAM_BOT_TOKEN: "not-a-token" }).telegramProblem).toMatch(
      /does not look like/,
    );
    expect(problem({ TELEGRAM_CHAT_ID: "@staffgroup" }).telegramProblem).toMatch(
      /TELEGRAM_CHAT_ID/,
    );
    expect(problem({ TELEGRAM_WEBHOOK_SECRET: "short" }).telegramProblem).toMatch(/24-256/);
    expect(problem({ TELEGRAM_WEBHOOK_SECRET: `${"a".repeat(30)}!` }).telegramProblem).toMatch(
      /24-256/,
    );
    expect(problem({ TELEGRAM_WEBHOOK_SECRET: "" }).telegram).toBeNull();
    // The bot and the chat alone are the review alerts' setup (D127): the chat's Telegram is
    // off and says which value it still needs.
    expect(problem({ TELEGRAM_WEBHOOK_SECRET: "" }).telegramProblem).toBe(
      "TELEGRAM_WEBHOOK_SECRET is missing",
    );
    expect(parseInquiryEnv({ TELEGRAM_WEBHOOK_SECRET: SECRET }, true).telegramProblem).toBe(
      "TELEGRAM_BOT_TOKEN is missing",
    );
    // A problem never repeats a value.
    expect(problem({ TELEGRAM_BOT_TOKEN: "leak-me-123" }).telegramProblem).not.toContain("leak-me");
  });

  it("cloudflare: its own settings, or the photo check's account and token", () => {
    const account = "a".repeat(32);
    const own = parseInquiryEnv(
      {
        HELP_AI_PROVIDER: "cloudflare",
        HELP_AI_MODEL: "@cf/google/gemma-4-26b-a4b-it",
        HELP_AI_API_KEY: "key-1",
        HELP_AI_ACCOUNT_ID: account,
        HELP_AI_DISABLE_THINKING: "1",
      },
      true,
    );
    expect(own.aiProblem).toBeNull();
    expect(own.ai).toMatchObject({
      kind: "chat",
      id: "cloudflare",
      apiKey: "key-1",
      model: "@cf/google/gemma-4-26b-a4b-it",
      disableThinking: true,
      timeoutMs: 8000,
      dailyLimit: 150,
    });
    expect((own.ai as { baseUrl: URL }).baseUrl.href).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1`,
    );
    const shared = parseInquiryEnv(
      {
        HELP_AI_PROVIDER: "cloudflare",
        HELP_AI_MODEL: "m",
        AI_MODERATION_API_KEY: "key-2",
        AI_MODERATION_ACCOUNT_ID: account,
      },
      true,
    );
    expect(shared.ai).toMatchObject({ apiKey: "key-2" });
  });

  it("problems switch the model off; the mock is refused on a real deployment", () => {
    const off = (env: Record<string, string>, strict = true) => parseInquiryEnv(env, strict);
    expect(off({ HELP_AI_PROVIDER: "openai" }).aiProblem).toMatch(/must be cloudflare/);
    expect(off({ HELP_AI_PROVIDER: "cloudflare", HELP_AI_MODEL: "m" }).aiProblem).toMatch(
      /ACCOUNT_ID/,
    );
    expect(off({ HELP_AI_PROVIDER: "openai-compatible" }).aiProblem).toMatch(
      /HELP_AI_MODEL is required/,
    );
    const base = {
      HELP_AI_PROVIDER: "openai-compatible",
      HELP_AI_MODEL: "m",
      HELP_AI_API_KEY: "k",
    };
    expect(off({ ...base, HELP_AI_BASE_URL: "http://llm.example/v1" }).aiProblem).toMatch(
      /plain https/,
    );
    expect(off({ ...base, HELP_AI_BASE_URL: "https://10.0.0.5/v1" }).aiProblem).toMatch(/private/);
    expect(
      off({ ...base, HELP_AI_BASE_URL: "https://llm.example/v1", HELP_AI_API_KEY: "" }).aiProblem,
    ).toMatch(/API_KEY is missing/);
    expect(
      off({ ...base, HELP_AI_BASE_URL: "https://llm.example/v1", HELP_AI_TIMEOUT_MS: "60000" })
        .aiProblem,
    ).toMatch(/TIMEOUT_MS/);
    expect(
      off({ ...base, HELP_AI_BASE_URL: "https://llm.example/v1", HELP_AI_DAILY_LIMIT: "0" }),
    ).toMatchObject({ ai: null });
    expect(off({ ...base, HELP_AI_BASE_URL: "https://llm.example/v1" }).ai).toMatchObject({
      id: "openai-compatible",
    });
    expect(off({ HELP_AI_PROVIDER: "mock" }).aiProblem).toMatch(/development and tests only/);
    expect(off({ HELP_AI_PROVIDER: "mock", HELP_AI_MOCK: "fail" }, false).ai).toMatchObject({
      kind: "mock",
      behaviour: "fail",
    });
    for (const env of [{ HELP_AI_PROVIDER: "x" }, { ...base, HELP_AI_BASE_URL: "nope" }])
      expect(() => off(env)).not.toThrow();
  });

  it("a fallback only stands in for a working primary", () => {
    const fb = {
      HELP_AI_FALLBACK_PROVIDER: "openai-compatible",
      HELP_AI_FALLBACK_MODEL: "openai/gpt-oss-120b",
      HELP_AI_FALLBACK_API_KEY: "k2",
      HELP_AI_FALLBACK_BASE_URL: "https://api.groq.com/openai/v1",
    };
    expect(parseInquiryEnv(fb, true)).toMatchObject({
      aiFallback: null,
      aiFallbackProblem: expect.stringMatching(/needs a working HELP_AI_PROVIDER/),
    });
    const both = parseInquiryEnv({ ...fb, HELP_AI_PROVIDER: "mock" }, false);
    expect(both.aiFallback).toMatchObject({
      id: "openai-compatible",
      model: "openai/gpt-oss-120b",
    });
  });
});

describe("Telegram client", () => {
  function fake(reply: (method: string, body: Record<string, unknown>) => unknown, status = 200) {
    const calls: { url: string; method: string; body: Record<string, unknown> }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const method = url.split("/").pop()!;
      const body = JSON.parse(init.body as string);
      calls.push({ url, method, body });
      return new Response(JSON.stringify(reply(method, body)), { status });
    }) as unknown as typeof fetch;
    return {
      calls,
      client: createTelegramClient(
        { botToken: TOKEN, chatId: "-100", webhookSecret: SECRET },
        { fetchImpl },
      ),
    };
  }

  it("sends plain text to the one chat, threaded under a message when asked", async () => {
    const { calls, client } = fake(() => ({ ok: true, result: { message_id: 42 } }));
    expect(await client.sendMessage("안녕 <b>굵게</b> *별*", { replyTo: 7 })).toBe(42);
    expect(calls[0]!.url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(calls[0]!.body).toEqual({
      chat_id: "-100",
      text: "안녕 <b>굵게</b> *별*",
      link_preview_options: { is_disabled: true },
      reply_parameters: { message_id: 7, allow_sending_without_reply: true },
    });
    // No parse_mode: nothing a visitor types becomes markup.
    expect("parse_mode" in calls[0]!.body).toBe(false);
  });

  it("registers the webhook with our secret, for messages only", async () => {
    const { calls, client } = fake(() => ({ ok: true, result: true }));
    await client.setWebhook("https://shalom.example/api/telegram/webhook");
    expect(calls[0]!.body).toEqual({
      url: "https://shalom.example/api/telegram/webhook",
      secret_token: SECRET,
      allowed_updates: ["message"],
      drop_pending_updates: false,
    });
  });

  it("reads webhook info", async () => {
    const { client } = fake(() => ({
      ok: true,
      result: {
        url: "https://x/api/telegram/webhook",
        pending_update_count: 3,
        last_error_date: 1_800_000_000,
        last_error_message: "Wrong response from the webhook: 401 Unauthorized",
      },
    }));
    expect(await client.getWebhookInfo()).toEqual({
      url: "https://x/api/telegram/webhook",
      pendingUpdateCount: 3,
      lastErrorDate: 1_800_000_000,
      lastErrorMessage: "Wrong response from the webhook: 401 Unauthorized",
    });
  });

  it("a refusal is an error with Telegram's reason and never the token", async () => {
    const { client } = fake(
      () => ({ ok: false, description: "Forbidden: bot was kicked from the group chat" }),
      403,
    );
    const err = await client.sendMessage("x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TelegramError);
    expect((err as TelegramError).code).toBe("Forbidden: bot was kicked from the group chat");
    expect((err as Error).message).not.toContain(TOKEN);
  });

  it("a network failure is an error too", async () => {
    const fetchImpl = (async () => {
      throw new Error(`connect failed https://api.telegram.org/bot${TOKEN}/sendMessage`);
    }) as unknown as typeof fetch;
    const client = createTelegramClient(
      { botToken: TOKEN, chatId: "1", webhookSecret: SECRET },
      { fetchImpl },
    );
    const err = (await client.sendMessage("x").catch((e: unknown) => e)) as TelegramError;
    expect(err.code).toBe("network");
    expect(err.message).not.toContain(TOKEN);
  });

  it("long text is cut on a character", () => {
    expect([...clip("가".repeat(5000))]).toHaveLength(3900);
    expect(clip("짧아요")).toBe("짧아요");
  });
});

describe("reading an update", () => {
  const base = { message_id: 10, chat: { id: -100 }, from: { is_bot: false, first_name: "루카" } };
  it("a text message, a reply, a command", () => {
    expect(parseUpdate({ update_id: 1, message: { ...base, text: " 안녕 " } })).toEqual({
      kind: "message",
      message: {
        updateId: 1,
        chatId: "-100",
        messageId: 10,
        replyToMessageId: null,
        replyToPerson: false,
        text: "안녕",
        fromName: "루카",
      },
    });
    expect(
      parseUpdate({
        update_id: 2,
        message: { ...base, text: "답", reply_to_message: { message_id: 9 } },
      }),
    ).toMatchObject({
      kind: "message",
      // Telegram did not say who wrote message 9: not known to be a person.
      message: { replyToMessageId: 9, replyToPerson: false },
    });
    const answering = (is_bot: boolean) =>
      parseUpdate({
        update_id: 2,
        message: { ...base, text: "답", reply_to_message: { message_id: 9, from: { is_bot } } },
      });
    expect(answering(true)).toMatchObject({ message: { replyToPerson: false } });
    expect(answering(false)).toMatchObject({ message: { replyToPerson: true } });
    expect(parseCommand("/note 메모 내용")).toEqual({ command: "note", rest: "메모 내용" });
    expect(parseCommand("/close")).toEqual({ command: "close", rest: "" });
    expect(parseCommand("/CLOSE@studio_shalom_bot")).toEqual({ command: "close", rest: "" });
    expect(parseCommand("/note\n여러 줄\n메모")).toEqual({
      command: "note",
      rest: "여러 줄\n메모",
    });
    expect(parseCommand("/notes 아님")).toBeNull();
    expect(parseCommand("그냥 /close 라고 썼어요")).toBeNull();
  });

  it("everything else is ignored or 'not text'", () => {
    expect(
      parseUpdate({
        update_id: 3,
        message: { ...base, photo: [{}], reply_to_message: { message_id: 9 } },
      }),
    ).toEqual({
      kind: "not_text",
      updateId: 3,
      chatId: "-100",
      messageId: 10,
      isReply: true,
      replyToPerson: false,
    });
    for (const body of [
      null,
      "text",
      {},
      { update_id: 4 },
      { update_id: 5, edited_message: { ...base, text: "x" } },
      { update_id: 6, message: { ...base, from: { is_bot: true }, text: "bot" } },
      { update_id: 7, message: { ...base, new_chat_members: [{}] } },
      { update_id: "8", message: { ...base, text: "x" } },
      { update_id: 9, message: { text: "no chat" } },
    ])
      expect(parseUpdate(body), JSON.stringify(body)).toEqual({ kind: "ignore" });
  });
});
