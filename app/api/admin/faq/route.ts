import { NextResponse } from "next/server";
import { NO_STORE, jsonError } from "@/lib/server/http";
import { readJson, staffRoute } from "@/lib/server/staff-route";
import { getInquiry } from "@/lib/inquiry/server";
import { FAQ_ID } from "@/lib/inquiry/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Staff: every FAQ entry, hidden ones too. */
export const GET = staffRoute("admin_faq", async () =>
  NextResponse.json({ faqs: await getInquiry().faqs() }, { headers: NO_STORE }),
);

/**
 * Staff: {"action":"save","faq":{id?,question:{ko,en},answer:{ko,en},hidden?}} adds or changes
 * an entry (an empty answer means "ask staff"), {"action":"delete","id"}, {"action":"order",
 * "ids":[...]}. The help page and the automatic answers read the store on every request, so a
 * change shows at the visitor's next question.
 */
export const POST = staffRoute("admin_faq_update", async (request, { staff }) => {
  const body = await readJson<Record<string, unknown>>(request);
  const service = getInquiry();
  if (body?.action === "save") {
    const saved = await service.saveFaq(body.faq, staff.userId);
    if ("error" in saved) return jsonError(400, saved.error);
  } else if (body?.action === "delete") {
    if (typeof body.id !== "string" || !FAQ_ID.test(body.id)) return jsonError(400, "bad_id");
    if (!(await service.deleteFaq(body.id, staff.userId))) return jsonError(404, "not_found");
  } else if (body?.action === "order") {
    if (!(await service.reorderFaqs(body.ids, staff.userId))) return jsonError(400, "invalid");
  } else return jsonError(400, "invalid");
  return NextResponse.json({ faqs: await service.faqs() }, { headers: NO_STORE });
});
