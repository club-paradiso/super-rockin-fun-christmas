/**
 * Telegram Bot API, the two calls review alerts need: `sendPhoto` (a preview with a caption and
 * link buttons) and, when that fails, `sendMessage` (the same words with the links in the text).
 *
 * The token is only ever put in the request URL. Nothing here logs, returns or throws it: results
 * are codes (`http_401`, `timeout`, …), never Telegram's own text, so a token that Telegram echoes
 * back in an error description can never reach a log or the admin screen.
 */
export interface TelegramTarget {
  botToken: string;
  chatId: string;
}

export interface AlertMessage {
  /** Plain text (no markup). The caption of the photo, or the whole message. */
  text: string;
  /** JPEG preview, or null to send text only. */
  photo: Uint8Array | null;
  /** Link buttons under the message (https only; Telegram refuses others). */
  buttons: { text: string; url: string }[];
}

export type SendResult =
  { ok: true; method: "sendPhoto" | "sendMessage" } | { ok: false; code: string };

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Telegram's caption limit is 1024 characters; a message may hold 4096. */
const CAPTION_MAX = 1024;
const MESSAGE_MAX = 4096;

export interface TelegramClientOptions {
  fetch?: FetchLike;
  timeoutMs: number;
  /** For tests: where the Bot API lives. */
  apiBase?: string;
}

/** Send one alert: a photo with buttons first; on any failure, a text message with the links. */
export async function sendTelegramAlert(
  target: TelegramTarget,
  message: AlertMessage,
  opts: TelegramClientOptions,
): Promise<SendResult> {
  const doFetch = opts.fetch ?? ((url, init) => fetch(url, init));
  const base = `${opts.apiBase ?? "https://api.telegram.org"}/bot${target.botToken}`;
  const keyboard = message.buttons.filter((b) => /^https:\/\//.test(b.url));
  const markup = keyboard.length
    ? JSON.stringify({ inline_keyboard: [keyboard.map((b) => ({ text: b.text, url: b.url }))] })
    : null;

  let photoCode: string | null = null;
  if (message.photo && message.photo.byteLength > 0) {
    const form = new FormData();
    form.set("chat_id", target.chatId);
    form.set("caption", message.text.slice(0, CAPTION_MAX));
    if (markup) form.set("reply_markup", markup);
    form.set(
      "photo",
      new Blob([message.photo as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }),
      "photo.jpg",
    );
    const r = await call(doFetch, `${base}/sendPhoto`, { method: "POST", body: form }, opts);
    if (r === null) return { ok: true, method: "sendPhoto" };
    photoCode = r;
  }
  // Text only, links in the words (a button Telegram refuses, e.g. a LAN address, must not cost
  // the alert).
  const links = message.buttons.map((b) => `${b.text}: ${b.url}`).join("\n");
  const text = [message.text, links].filter(Boolean).join("\n\n").slice(0, MESSAGE_MAX);
  const r = await call(
    doFetch,
    `${base}/sendMessage`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: target.chatId, text, disable_web_page_preview: true }),
    },
    opts,
  );
  if (r === null) return { ok: true, method: "sendMessage" };
  // The text failure is the one that matters (the photo may fail for a reason of its own).
  return { ok: false, code: photoCode && r === "network" ? photoCode : r };
}

/** Null = Telegram answered ok. Otherwise a short code. */
async function call(
  doFetch: FetchLike,
  url: string,
  init: RequestInit,
  opts: TelegramClientOptions,
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  try {
    const res = await doFetch(url, { ...init, signal: controller.signal });
    if (!res.ok) return `http_${res.status}`;
    const body = (await res.json().catch(() => null)) as { ok?: unknown } | null;
    return body?.ok === true ? null : "bad_response";
  } catch (err) {
    return controller.signal.aborted || (err as Error)?.name === "AbortError"
      ? "timeout"
      : "network";
  } finally {
    clearTimeout(timer);
  }
}
