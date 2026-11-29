import "server-only";
import { after } from "next/server";
import { INQUIRY_CONFIG } from "@/config/inquiry";
import { normalizeMobilePhoto } from "@/lib/mobile/image";
import { getServerConfig } from "@/lib/server/env";
import { logEvent } from "@/lib/server/log";
import { RateLimiter } from "@/lib/server/rate-limit";
import { getBackend } from "@/lib/storage/server";
import { createServiceClient } from "@/lib/storage/supabase-backend";
import { createTelegramClient, type TelegramClient } from "@/lib/telegram/client";
import { createChatProvider, createMockProvider } from "./ai/providers";
import type { AiProvider } from "./ai/types";
import { parseInquiryEnv, type HelpAiSettings, type InquiryEnv } from "./env";
import { InquiryService } from "./service";
import { MemoryInquiryStore, type InquiryStore } from "./store";
import { SupabaseInquiryStore } from "./supabase-store";

/**
 * Wiring for 문의 채팅: which store, which model, which Telegram chat. Everything lives on
 * globalThis because Next.js bundles each route separately (the same reason as the PIN limiters
 * and the Remote Camera store): a per-module service would give every route its own memory.
 */
interface Globals {
  __ftlInquiry?: {
    env: InquiryEnv;
    service: InquiryService;
    telegram: TelegramClient | null;
    limits: { perIp: RateLimiter; startsPerIp: RateLimiter; uploadsPerIp: RateLimiter };
  };
  __ftlInquirySweepAt?: number;
  __ftlInquiryBackground?: Set<Promise<unknown>>;
}
const g = globalThis as Globals;

/** The only place that knows which adapters exist. A new provider is one more case here. */
function createProvider(settings: HelpAiSettings): AiProvider {
  return settings.kind === "mock"
    ? createMockProvider(settings.behaviour)
    : createChatProvider(settings);
}

function build(): NonNullable<Globals["__ftlInquiry"]> {
  const config = getServerConfig();
  const env = parseInquiryEnv(process.env, config.strict);
  const store: InquiryStore =
    config.store === "supabase" && config.supabase
      ? new SupabaseInquiryStore(createServiceClient(config.supabase))
      : new MemoryInquiryStore();
  const telegram = env.telegram
    ? createTelegramClient(env.telegram, { apiRoot: env.telegram.apiRoot })
    : null;
  const origin = config.publicBaseUrl?.origin ?? null;
  const service = new InquiryService({
    store,
    ai: env.ai
      ? {
          provider: createProvider(env.ai),
          timeoutMs: env.ai.timeoutMs,
          dailyLimit: env.ai.dailyLimit,
        }
      : null,
    aiFallback: env.aiFallback
      ? { provider: createProvider(env.aiFallback), timeoutMs: env.aiFallback.timeoutMs }
      : null,
    telegram: telegram && env.telegram ? { client: telegram, chatId: env.telegram.chatId } : null,
    objects: getBackend().objects,
    encodeImage: async (data) =>
      (await normalizeMobilePhoto(data, INQUIRY_CONFIG.attachment.longEdge)).data,
    adminUrl: (threadId) => (origin ? `${origin}/admin/inquiries?t=${threadId}` : null),
    ownHosts: config.publicBaseUrl ? [config.publicBaseUrl.hostname] : [],
    log: logEvent,
  });
  for (const [what, problem] of [
    ["telegram", env.telegramProblem],
    ["ai", env.aiProblem],
    ["ai_fallback", env.aiFallbackProblem],
  ] as const)
    if (problem) logEvent("inquiry_config_problem", { what, problem }, "error");
  return {
    env,
    service,
    telegram,
    limits: {
      // Generous on purpose: the venue Wi-Fi puts every guest's phone behind one address. The
      // per-conversation limits (config/inquiry.ts) are the ones that stop one person.
      perIp: new RateLimiter(1500, 60_000),
      startsPerIp: new RateLimiter(60, 3_600_000),
      uploadsPerIp: new RateLimiter(30, 3_600_000),
    },
  };
}

const wiring = () => (g.__ftlInquiry ??= build());

export const getInquiry = (): InquiryService => wiring().service;
export const getInquiryEnv = (): InquiryEnv => wiring().env;
export const getInquiryTelegram = (): TelegramClient | null => wiring().telegram;
export const inquiryLimits = () => wiring().limits;

/** The address Telegram must call, or null while this server has no public https origin. */
export function telegramWebhookUrl(): string | null {
  const base = getServerConfig().publicBaseUrl;
  return base && base.protocol === "https:" ? `${base.origin}/api/telegram/webhook` : null;
}

/**
 * Reminders ride on requests that happen while anyone has the chat open (a visitor's poll, the
 * staff console's poll, a Telegram delivery), at most once per 15 s per instance; the claim in
 * the database keeps instances from reminding twice. /api/cron/inquiry does the same on a timer
 * where one is available. Runs after the response has gone out (Next `after` / Vercel waitUntil).
 */
export function sweepInquirySoon() {
  const now = Date.now();
  if (now - (g.__ftlInquirySweepAt ?? 0) < 15_000) return;
  g.__ftlInquirySweepAt = now;
  const run = () => {
    const p = getInquiry()
      .runReminders()
      .catch((err: unknown) =>
        logEvent(
          "inquiry_reminder_failed",
          { message: err instanceof Error ? err.message : String(err) },
          "error",
        ),
      );
    const set = (g.__ftlInquiryBackground ??= new Set());
    set.add(p);
    void p.finally(() => set.delete(p));
    return p;
  };
  try {
    after(run);
  } catch {
    // Outside a request (a unit test calling a handler directly).
    void run();
  }
}

/** Tests only. */
export async function settleInquiryForTests() {
  while (g.__ftlInquiryBackground?.size) await Promise.all([...g.__ftlInquiryBackground]);
}
export function resetInquiryForTests() {
  delete g.__ftlInquiry;
  delete g.__ftlInquirySweepAt;
  delete g.__ftlInquiryBackground;
}
