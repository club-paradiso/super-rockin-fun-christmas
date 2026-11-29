import { postJson } from "@/lib/moderation/providers/http";
import { ProviderError, type ProviderErrorKind } from "@/lib/moderation/types";
import { buildMessages } from "./prompt";
import type { AiProvider, AiQuestion } from "./types";

export { ProviderError };

export interface ChatProviderOptions {
  /** "cloudflare" or "openai-compatible". */
  id: string;
  /** The API root that has `/chat/completions` under it. */
  baseUrl: URL;
  apiKey: string | null;
  model: string;
  /**
   * Send `chat_template_kwargs.enable_thinking = false`. Needed for models that reason by
   * default (Gemma 4, GLM, Qwen on Workers AI): with it on, the answer does not fit the token
   * limit and comes back empty. Off unless asked for: not every endpoint accepts the field.
   */
  disableThinking?: boolean;
  fetchImpl?: typeof fetch;
}

/**
 * A text model behind an OpenAI-style `chat/completions` endpoint. One adapter serves Cloudflare
 * Workers AI, Groq, OpenRouter and anything else that speaks that format, by base URL and model
 * name alone (the same choice as the photo check's adapter, lib/moderation/providers).
 * It reuses that module's `postJson`, so every failure is one of the same six kinds and a
 * provider's error text never reaches a log or the database.
 */
export function createChatProvider(opts: ChatProviderOptions): AiProvider {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const url = `${opts.baseUrl.href.replace(/\/+$/, "")}/chat/completions`;
  const headers: Record<string, string> = {};
  if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;
  return {
    id: opts.id,
    model: opts.model,
    async complete(question: AiQuestion, signal: AbortSignal): Promise<string> {
      const { json } = await postJson(
        url,
        headers,
        {
          model: opts.model,
          temperature: 0,
          max_tokens: 400,
          response_format: { type: "json_object" },
          ...(opts.disableThinking ? { chat_template_kwargs: { enable_thinking: false } } : {}),
          messages: buildMessages(question),
        },
        signal,
        fetchImpl,
      );
      const choice = (json as { choices?: unknown[] } | null)?.choices?.[0] as
        { message?: { content?: unknown } } | undefined;
      const content = choice?.message?.content;
      // Some endpoints hand a JSON-mode answer back already parsed.
      if (content && typeof content === "object") return JSON.stringify(content);
      if (typeof content !== "string" || !content.trim())
        throw new ProviderError("bad_response", "empty answer");
      return content;
    },
  };
}

export type MockBehaviour = "faq" | "fail" | "slow" | "liar";

/**
 * A provider that calls nobody, for tests, the E2E run and trying the screens on a laptop.
 * Refused in a real deployment (lib/inquiry/env.ts).
 *   faq   answers from the FAQ by plain word overlap, otherwise "out_of_scope"
 *   fail  always throws (what a provider outage looks like)
 *   slow  never answers until aborted (a hung provider)
 *   liar  names a real FAQ entry and then says something it does not say (the guard's test)
 */
export function createMockProvider(
  behaviour: MockBehaviour | ((q: AiQuestion) => string | ProviderErrorKind) = "faq",
): AiProvider {
  return {
    id: "mock",
    model: "mock-1",
    async complete(q, signal) {
      if (typeof behaviour === "function") {
        const out = behaviour(q);
        if (!out.trimStart().startsWith("{"))
          throw new ProviderError(out as ProviderErrorKind, "mock");
        return out;
      }
      if (behaviour === "fail") throw new ProviderError("unavailable", "mock outage");
      if (behaviour === "slow")
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () =>
            reject(new ProviderError("timeout", "request timed out")),
          ),
        );
      const text = q.text.toLowerCase();
      // Two phrases let a browser test see an outage and a hang without restarting the server.
      if (text.includes("mock-outage")) throw new ProviderError("unavailable", "mock outage");
      if (text.includes("mock-hang"))
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () =>
            reject(new ProviderError("timeout", "request timed out")),
          ),
        );
      if (/^(안녕|hello|hi\b|고마|감사|thanks|thank you)/.test(text.trim()))
        return JSON.stringify({ type: "greeting", faq_ids: [], reason: null, reply: "" });
      // Words that are in every question say nothing about which entry is meant.
      const filler =
        /^(있어요|있나요|어디에|어디예요|어떻게|언제예요|해요|돼요|되나요|알려|주세요|수|the|how|can|what|where|when|does|do|is|are|you|my|there|it)$/;
      const words = (s: string) =>
        (s.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((w) => !filler.test(w));
      const asked = words(text);
      let best: { id: string; score: number } | null = null;
      for (const f of q.faqs) {
        const hay = words(`${f.question.ko} ${f.question.en}`);
        const score = asked.filter((w) => hay.includes(w)).length;
        if (score > 0 && (!best || score > best.score)) best = { id: f.id, score };
      }
      if (!best)
        return JSON.stringify({ type: "out_of_scope", faq_ids: [], reason: null, reply: "" });
      const faq = q.faqs.find((f) => f.id === best!.id)!;
      return JSON.stringify({
        type: "answer",
        faq_ids: [faq.id],
        reason: null,
        reply:
          behaviour === "liar"
            ? "입장료는 99000원이고 새벽 3시까지 해요. http://example.com"
            : faq.answer[q.lang],
      });
    },
  };
}
