/**
 * The smallest Telegram Bot API client this project needs: send a text, manage the webhook.
 * No library. Plain text only (no parse_mode), so nothing a visitor types can become markup.
 *
 * The bot token is part of the request URL (that is Telegram's API), so a URL is never logged
 * and an error carries the method name and a status only.
 */
export interface TelegramConfig {
  botToken: string;
  /** The one chat (a staff group or a person) that gets alerts and may answer. */
  chatId: string;
  /** Checked against the `X-Telegram-Bot-Api-Secret-Token` header of every webhook call. */
  webhookSecret: string;
}

export class TelegramError extends Error {
  constructor(
    readonly method: string,
    /** "HTTP 403", "timeout", "network", or Telegram's own short description. */
    readonly code: string,
  ) {
    super(`telegram ${method}: ${code}`);
    this.name = "TelegramError";
  }
}

export interface WebhookInfo {
  url: string;
  pendingUpdateCount: number;
  lastErrorDate: number | null;
  lastErrorMessage: string | null;
}

export interface TelegramClient {
  /** Returns the new message's id. `replyTo` threads it under an earlier message. */
  sendMessage(text: string, opts?: { replyTo?: number }): Promise<number>;
  setWebhook(url: string): Promise<void>;
  getWebhookInfo(): Promise<WebhookInfo>;
}

/** Telegram refuses a text over 4096 characters. Cut on a character, never inside one. */
export function clip(text: string, max = 3900): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

export function createTelegramClient(
  config: Pick<TelegramConfig, "botToken" | "chatId" | "webhookSecret">,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number; apiRoot?: string } = {},
): TelegramClient {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const root = (opts.apiRoot ?? "https://api.telegram.org").replace(/\/+$/, "");
  const timeoutMs = opts.timeoutMs ?? 6_000;

  async function call<T>(method: string, body: Record<string, unknown>): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetchImpl(`${root}/bot${config.botToken}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: "error",
      });
    } catch {
      throw new TelegramError(method, controller.signal.aborted ? "timeout" : "network");
    } finally {
      clearTimeout(timer);
    }
    const json = (await response.json().catch(() => null)) as {
      ok?: boolean;
      result?: T;
      description?: string;
    } | null;
    if (!response.ok || !json?.ok)
      throw new TelegramError(
        method,
        // Telegram's description is short and is about the request, not about a person.
        (json?.description ?? `HTTP ${response.status}`).slice(0, 120),
      );
    return json.result as T;
  }

  return {
    async sendMessage(text, o = {}) {
      const result = await call<{ message_id: number }>("sendMessage", {
        chat_id: config.chatId,
        text: clip(text),
        link_preview_options: { is_disabled: true },
        ...(o.replyTo
          ? { reply_parameters: { message_id: o.replyTo, allow_sending_without_reply: true } }
          : {}),
      });
      return result.message_id;
    },
    async setWebhook(url) {
      await call<boolean>("setWebhook", {
        url,
        secret_token: config.webhookSecret,
        allowed_updates: ["message"],
        drop_pending_updates: false,
      });
    },
    async getWebhookInfo() {
      const r = await call<{
        url?: string;
        pending_update_count?: number;
        last_error_date?: number;
        last_error_message?: string;
      }>("getWebhookInfo", {});
      return {
        url: r.url ?? "",
        pendingUpdateCount: r.pending_update_count ?? 0,
        lastErrorDate: r.last_error_date ?? null,
        lastErrorMessage: r.last_error_message?.slice(0, 160) ?? null,
      };
    },
  };
}
