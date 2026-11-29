import { NextResponse } from "next/server";
import { NO_STORE, jsonError } from "@/lib/server/http";
import { logEvent } from "@/lib/server/log";
import { readJson, staffRoute } from "@/lib/server/staff-route";
import { getInquiryTelegram, telegramWebhookUrl } from "@/lib/inquiry/server";
import { TelegramError } from "@/lib/telegram/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Staff: the Telegram connection, from the server that holds the token (nobody types a token
 * into a terminal). {"action":"status"} asks Telegram where it sends updates;
 * {"action":"register"} tells it to send them here, with our secret; {"action":"test"} posts a
 * line into the staff chat. Errors come back as Telegram's own short description.
 */
export const POST = staffRoute("admin_inquiry_telegram", async (request, { staff }) => {
  const telegram = getInquiryTelegram();
  if (!telegram) return jsonError(409, "telegram_not_configured");
  const body = await readJson<{ action?: unknown }>(request);
  const expected = telegramWebhookUrl();
  try {
    if (body?.action === "register") {
      if (!expected) return jsonError(409, "no_public_url");
      await telegram.setWebhook(expected);
      logEvent("telegram_webhook_registered", { staffId: staff.userId });
    } else if (body?.action === "test") {
      await telegram.sendMessage(
        "✅ STUDIO SHALOM 문의 알림 테스트예요. 이 채팅방으로 상담 알림이 와요.\n알림에 ‘답장’으로 쓰면 방문자에게 보여요. /note 메모 · /close 종료",
      );
      return NextResponse.json({ ok: true, sent: true }, { headers: NO_STORE });
    } else if (body?.action !== "status") return jsonError(400, "invalid");
    const info = await telegram.getWebhookInfo();
    return NextResponse.json(
      {
        ok: true,
        expected,
        registered: !!expected && info.url === expected,
        url: info.url,
        pending: info.pendingUpdateCount,
        lastErrorAt: info.lastErrorDate ? new Date(info.lastErrorDate * 1000).toISOString() : null,
        lastError: info.lastErrorMessage,
      },
      { headers: NO_STORE },
    );
  } catch (err) {
    if (err instanceof TelegramError)
      return NextResponse.json(
        { error: "telegram_failed", detail: err.code },
        { status: 502, headers: NO_STORE },
      );
    throw err;
  }
});
