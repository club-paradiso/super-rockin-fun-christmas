import { NextResponse } from "next/server";
import { NO_STORE, jsonError } from "@/lib/server/http";
import { readJson, staffRoute } from "@/lib/server/staff-route";
import { isUuid } from "@/lib/server/validate";
import { toStaffMessage, toStaffThread } from "@/lib/inquiry/admin";
import { getInquiry, sweepInquirySoon } from "@/lib/inquiry/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Staff: one conversation with everything in it, notes included. ?after=<message id>. */
export const GET = staffRoute<{ id: string }>("admin_inquiry", async (request, _ctx, { id }) => {
  if (!isUuid(id)) return jsonError(404, "not_found");
  sweepInquirySoon();
  const after = Number(new URL(request.url).searchParams.get("after")) || 0;
  const found = await getInquiry().consoleThread(id, after > 0 ? after : 0);
  if (!found) return jsonError(404, "not_found");
  return NextResponse.json(
    { thread: toStaffThread(found.thread), messages: found.messages.map(toStaffMessage) },
    { headers: NO_STORE },
  );
});

/**
 * Staff: {"action":"reply","text"} shows the text to the visitor as "STUDIO SHALOM 스태프",
 * {"action":"note","text"} keeps a memo the visitor never sees, {"action":"close"} ends the
 * conversation. The same conversation staff answer from Telegram.
 */
export const POST = staffRoute<{ id: string }>(
  "admin_inquiry_act",
  async (request, { staff }, { id }) => {
    if (!isUuid(id)) return jsonError(404, "not_found");
    const body = await readJson<{ action?: unknown; text?: unknown }>(request);
    const by = { source: "admin" as const, label: staff.displayName };
    const service = getInquiry();
    const result =
      body?.action === "reply"
        ? await service.staffReply(id, body.text, by)
        : body?.action === "note"
          ? await service.staffNote(id, body.text, by)
          : body?.action === "close"
            ? await service.staffClose(id, by)
            : ({ ok: false, error: "invalid" } as const);
    if (!result.ok)
      return jsonError(
        result.error === "not_found" ? 404 : result.error === "closed" ? 409 : 400,
        result.error === "closed" ? "inquiry_closed" : result.error,
      );
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  },
);
