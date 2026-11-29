import {
  isPrivateHost,
  parseTelegram as parseServerTelegram,
  type TelegramProblem,
} from "@/lib/server/env";
import type { MockBehaviour } from "./ai/providers";

/**
 * 문의 채팅 settings from the environment. Like the photo check's settings (lib/server/env.ts
 * `parseAiModeration`) a mistake here is never a ConfigError: the booth, the wall and the FAQ
 * buttons must keep working, so a bad value switches that one part off and `…Problem` says why
 * (shown on /admin → 문의). Problems name variables, never values.
 *
 *   TELEGRAM_BOT_TOKEN        the bot's token from @BotFather            (secret)
 *   TELEGRAM_CHAT_ID          the staff chat that gets alerts and may answer
 *                             (both are the review alerts' too, D127: one bot, one chat)
 *   TELEGRAM_WEBHOOK_SECRET   1-256 of A-Z a-z 0-9 _ -, at least 24      (secret)
 *
 *   HELP_AI_PROVIDER          cloudflare | openai-compatible | mock       (unset = FAQ + staff only)
 *   HELP_AI_API_KEY           (secret) cloudflare: falls back to AI_MODERATION_API_KEY
 *   HELP_AI_MODEL             the provider's model id (required)
 *   HELP_AI_ACCOUNT_ID        cloudflare only; falls back to AI_MODERATION_ACCOUNT_ID
 *   HELP_AI_BASE_URL          openai-compatible only: https root that has /chat/completions
 *   HELP_AI_TIMEOUT_MS        1000..20000, default 8000
 *   HELP_AI_DAILY_LIMIT       model calls per day, default 150 (the free allocation is shared
 *                             with the photo check; past the limit visitors get FAQ + staff)
 *   HELP_AI_DISABLE_THINKING  "1" for models that reason by default (Gemma 4, GLM, Qwen)
 *   HELP_AI_FALLBACK_PROVIDER / _API_KEY / _MODEL / _ACCOUNT_ID / _BASE_URL / _TIMEOUT_MS /
 *   _DISABLE_THINKING         a second provider, asked only when the first could not answer
 */
type Env = Record<string, string | undefined>;

export type HelpAiSettings =
  | {
      kind: "chat";
      id: "cloudflare" | "openai-compatible";
      baseUrl: URL;
      apiKey: string | null;
      model: string;
      disableThinking: boolean;
      timeoutMs: number;
    }
  | { kind: "mock"; behaviour: MockBehaviour; timeoutMs: number };

export interface InquiryEnv {
  telegram: {
    botToken: string;
    chatId: string;
    webhookSecret: string;
    /** Tests only (TELEGRAM_API_ROOT, ignored on a real deployment): a stand-in for Telegram. */
    apiRoot?: string;
  } | null;
  telegramProblem: string | null;
  ai: (HelpAiSettings & { dailyLimit: number }) | null;
  aiProblem: string | null;
  aiFallback: HelpAiSettings | null;
  aiFallbackProblem: string | null;
}

function whole(env: Env, key: string, fallback: number, min: number, max: number): number | null {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

/** The shared reading's codes (lib/server/env.ts), said the way this file says a problem. */
const SHARED_PROBLEM: Record<TelegramProblem, string> = {
  not_configured: "TELEGRAM_BOT_TOKEN is missing",
  missing_token: "TELEGRAM_BOT_TOKEN is missing",
  missing_chat_id: "TELEGRAM_CHAT_ID is missing",
  bad_token: "TELEGRAM_BOT_TOKEN does not look like a bot token (digits, a colon, then letters)",
  bad_chat_id: "TELEGRAM_CHAT_ID must be the chat's number (a group's starts with -)",
};

/**
 * The bot and the chat are the review alerts' (D127): read once, by `parseServerTelegram`. This
 * feature needs two things more: the webhook secret, because staff answer from the chat, and a
 * chat given as a number, because an incoming message names its chat by number (a public
 * "@name", which is enough to send to, cannot be compared with it).
 */
function parseTelegram(
  env: Env,
  strict: boolean,
): Pick<InquiryEnv, "telegram" | "telegramProblem"> {
  const webhookSecret = env.TELEGRAM_WEBHOOK_SECRET?.trim() ?? "";
  const shared = parseServerTelegram(env, strict);
  if (shared.telegramProblem === "not_configured" && !webhookSecret)
    return { telegram: null, telegramProblem: null };
  const off = (telegramProblem: string) => ({ telegram: null, telegramProblem });
  if (!shared.telegram) return off(SHARED_PROBLEM[shared.telegramProblem ?? "not_configured"]);
  if (!/^-?\d{1,20}$/.test(shared.telegram.chatId)) return off(SHARED_PROBLEM.bad_chat_id);
  if (!webhookSecret) return off("TELEGRAM_WEBHOOK_SECRET is missing");
  // Telegram's own rule for secret_token, plus a floor so it cannot be guessed.
  if (!/^[A-Za-z0-9_-]{24,256}$/.test(webhookSecret))
    return off("TELEGRAM_WEBHOOK_SECRET must be 24-256 characters of A-Z a-z 0-9 _ -");
  return { telegram: { ...shared.telegram, webhookSecret }, telegramProblem: null };
}

function parseProvider(
  env: Env,
  prefix: "HELP_AI" | "HELP_AI_FALLBACK",
  strict: boolean,
): { settings: HelpAiSettings | null; problem: string | null } {
  const v = (name: string) => env[`${prefix}_${name}`]?.trim() ?? "";
  const provider = v("PROVIDER").toLowerCase();
  if (!provider) return { settings: null, problem: null };
  const off = (problem: string) => ({ settings: null, problem });
  const timeoutMs = whole(env, `${prefix}_TIMEOUT_MS`, 8000, 1000, 20_000);
  if (timeoutMs === null)
    return off(`${prefix}_TIMEOUT_MS must be a whole number from 1000 to 20000`);

  if (provider === "mock") {
    // Answers without a model: never on a real deployment.
    if (strict) return off(`${prefix}_PROVIDER=mock is for development and tests only`);
    const behaviour = v("MOCK") || "faq";
    if (!["faq", "fail", "slow", "liar"].includes(behaviour))
      return off(`${prefix}_MOCK must be faq, fail, slow or liar`);
    return {
      settings: { kind: "mock", behaviour: behaviour as MockBehaviour, timeoutMs },
      problem: null,
    };
  }
  if (provider !== "cloudflare" && provider !== "openai-compatible")
    return off(`${prefix}_PROVIDER must be cloudflare, openai-compatible or mock`);

  const model = v("MODEL");
  if (!model) return off(`${prefix}_MODEL is required (the provider's model id)`);
  if (!/^[\w@./:-]{1,120}$/.test(model))
    return off(`${prefix}_MODEL has characters a model id cannot have`);
  const thinking = v("DISABLE_THINKING");
  if (!["", "0", "1"].includes(thinking))
    return off(`${prefix}_DISABLE_THINKING must be 1 or empty`);

  let apiKey = v("API_KEY");
  let rawBase: string;
  if (provider === "cloudflare") {
    // The same Cloudflare account already serves the photo check: its token and account id
    // are used when this feature has none of its own.
    apiKey ||= env.AI_MODERATION_API_KEY?.trim() ?? "";
    const account = v("ACCOUNT_ID") || (env.AI_MODERATION_ACCOUNT_ID?.trim() ?? "");
    if (!/^[0-9a-f]{32}$/i.test(account))
      return off(`${prefix}_ACCOUNT_ID must be the 32-character Cloudflare account id`);
    rawBase = `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1`;
  } else rawBase = v("BASE_URL");
  if (!apiKey) return off(`${prefix}_API_KEY is missing`);

  let baseUrl: URL;
  try {
    baseUrl = new URL(rawBase);
  } catch {
    return off(`${prefix}_BASE_URL is not a valid URL`);
  }
  // A visitor's words travel in the request: never over plain HTTP, never to a private address.
  if (baseUrl.protocol !== "https:" || baseUrl.search || baseUrl.hash || baseUrl.username)
    return off(`${prefix}_BASE_URL must be a plain https URL`);
  if (strict && isPrivateHost(baseUrl.hostname))
    return off(`${prefix}_BASE_URL points at a private/local host`);
  return {
    settings: {
      kind: "chat",
      id: provider,
      baseUrl,
      apiKey,
      model,
      disableThinking: thinking === "1",
      timeoutMs,
    },
    problem: null,
  };
}

export function parseInquiryEnv(env: Env, strict: boolean): InquiryEnv {
  const telegram = parseTelegram(env, strict);
  const primary = parseProvider(env, "HELP_AI", strict);
  let ai: InquiryEnv["ai"] = null;
  let aiProblem = primary.problem;
  if (primary.settings) {
    const dailyLimit = whole(env, "HELP_AI_DAILY_LIMIT", 150, 1, 100_000);
    if (dailyLimit === null)
      aiProblem = "HELP_AI_DAILY_LIMIT must be a whole number from 1 to 100000";
    else ai = { ...primary.settings, dailyLimit };
  }
  let aiFallback: InquiryEnv["aiFallback"] = null;
  let aiFallbackProblem: string | null = null;
  if (env.HELP_AI_FALLBACK_PROVIDER?.trim()) {
    if (!ai)
      aiFallbackProblem =
        "HELP_AI_FALLBACK_PROVIDER needs a working HELP_AI_PROVIDER (it only stands in for it)";
    else {
      const second = parseProvider(env, "HELP_AI_FALLBACK", strict);
      aiFallback = second.settings;
      aiFallbackProblem = second.problem;
    }
  }
  return { ...telegram, ai, aiProblem, aiFallback, aiFallbackProblem };
}
