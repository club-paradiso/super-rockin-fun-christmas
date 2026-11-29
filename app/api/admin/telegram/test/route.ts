import { NextResponse } from "next/server";
import { NOTIFY_CONFIG } from "@/config/notify";
import { sendTelegramAlert } from "@/lib/notify/telegram";
import { getServerConfig } from "@/lib/server/env";
import { NO_STORE, jsonError } from "@/lib/server/http";
import { logEvent } from "@/lib/server/log";
import { RateLimiter } from "@/lib/server/rate-limit";
import { staffRoute } from "@/lib/server/staff-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const limiter = new RateLimiter(5, 60_000);

/**
 * POST {} — 「테스트 알림 보내기」: one text message to the review chat, so staff can see alerts
 * arrive before the first real one. No photo, no link to a photo. Answers with a code and how long
 * Telegram took (ms); never the token, the chat id or Telegram's own text.
 */
export const POST = staffRoute("admin_telegram_test", async (_request, { staff }) => {
  const config = getServerConfig();
  if (!config.telegram) return jsonError(409, config.telegramProblem ?? "not_configured");
  if (!limiter.take(staff.userId)) return jsonError(429, "too many requests");
  const started = Date.now();
  const result = await sendTelegramAlert(
    config.telegram,
    {
      text: "[평화의 벽] 테스트 알림이에요. 이 메시지가 보이면 검수 알림이 이 방으로 와요.",
      photo: null,
      buttons: [],
    },
    { timeoutMs: NOTIFY_CONFIG.timeoutMs, apiBase: config.telegram.apiRoot },
  );
  const ms = Date.now() - started;
  logEvent("review_alert_test", {
    staffId: staff.userId,
    ok: result.ok,
    code: result.ok ? null : result.code,
    ms,
  });
  if (!result.ok) return jsonError(502, result.code);
  return NextResponse.json({ ok: true, ms }, { headers: NO_STORE });
});
