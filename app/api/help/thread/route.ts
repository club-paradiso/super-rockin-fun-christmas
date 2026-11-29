import { NextResponse } from "next/server";
import { NO_STORE, jsonError, route } from "@/lib/server/http";
import { clientIp } from "@/lib/server/request";
import { afterOf, refuseVisitor, tokenOf, visitorResponse } from "@/lib/inquiry/http";
import { getInquiry, inquiryLimits, sweepInquirySoon } from "@/lib/inquiry/server";
import type { InquiryLang } from "@/lib/inquiry/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A typed question waits for the model (HELP_AI_TIMEOUT_MS, at most 20 s, twice with a fallback).
export const maxDuration = 60;

/**
 * 문의 채팅, the visitor's side. No cookie and no account: the conversation is reached with the
 * token in `x-help-token` (kept by the page, never in a URL this server sees or logs).
 *
 * GET  ?after=<message id>   where things stand: FAQ, staffed or not, the conversation's new messages
 * POST {"action":"message","lang","text"}            a typed question (starts a conversation)
 *      {"action":"staff","lang"}                     the 상담사 연결 button
 *      {"action":"deletion","date","slot","note"}    which photo (day, hour, a note)
 * A POST that starts a conversation answers with its `token`, once.
 */
export const GET = route("help_thread", async (request: Request) => {
  const refused = refuseVisitor(request, { write: false });
  if (refused) return refused;
  sweepInquirySoon();
  const after = afterOf(new URL(request.url).searchParams.get("after"));
  return NextResponse.json(await getInquiry().poll(tokenOf(request), after), { headers: NO_STORE });
});

export const POST = route("help_thread_post", async (request: Request) => {
  const refused = refuseVisitor(request, { write: true });
  if (refused) return refused;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonError(400, "invalid");
  }
  if (!body || typeof body !== "object") return jsonError(400, "invalid");
  const token = tokenOf(request);
  // A new conversation is the one thing a stranger can make us store without a token.
  if (!token && body.action !== "deletion" && !inquiryLimits().startsPerIp.take(clientIp(request)))
    return jsonError(429, "rate");
  const lang = (body.lang === "en" ? "en" : "ko") as InquiryLang;
  const afterId = afterOf(body.after);
  const service = getInquiry();
  sweepInquirySoon();
  switch (body.action) {
    case "message":
      return visitorResponse(await service.post({ token, lang, text: body.text, afterId }));
    case "staff":
      return visitorResponse(await service.requestStaff({ token, lang, afterId }));
    case "deletion":
      return visitorResponse(
        await service.submitDeletion({
          token,
          date: body.date,
          slot: body.slot,
          note: body.note,
          afterId,
        }),
      );
    default:
      return jsonError(400, "invalid");
  }
});
