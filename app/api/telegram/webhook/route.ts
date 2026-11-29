import { NextResponse } from "next/server";
import { NO_STORE, jsonError, route } from "@/lib/server/http";
import { logEvent } from "@/lib/server/log";
import { BodyTooLargeError, readBodyLimited, safeEqual } from "@/lib/server/request";
import { getInquiry, getInquiryEnv, sweepInquirySoon } from "@/lib/inquiry/server";
import { parseUpdate } from "@/lib/telegram/updates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Telegram calls this for every message in the staff chat. The only thing that proves a call is
 * Telegram's is the secret we gave it with setWebhook, which it sends back in
 * `X-Telegram-Bot-Api-Secret-Token`: a call without it, or with another value, is refused before
 * its body is read. With no Telegram configured the route does not exist (404).
 *
 * A handled update always answers 200, also when delivering to the visitor failed (staff were
 * told in the chat): a non-2xx would make Telegram send the same message again and again.
 */
export const POST = route("telegram_webhook", async (request: Request) => {
  const telegram = getInquiryEnv().telegram;
  if (!telegram) return jsonError(404, "not found");
  const given = request.headers.get("x-telegram-bot-api-secret-token");
  if (!given || !safeEqual(given, telegram.webhookSecret)) {
    logEvent("telegram_webhook_refused", {}, "warn");
    return jsonError(401, "unauthorized");
  }
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(await readBodyLimited(request, 256 * 1024)));
  } catch (err) {
    if (err instanceof BodyTooLargeError) return jsonError(413, "too large");
    return jsonError(400, "invalid");
  }
  const outcome = await getInquiry().handleTelegram(parseUpdate(body));
  sweepInquirySoon();
  return NextResponse.json({ ok: true, outcome }, { headers: NO_STORE });
});
