import { NextResponse } from "next/server";
import { NO_STORE, jsonError } from "@/lib/server/http";
import { staffRoute } from "@/lib/server/staff-route";
import { isUuid } from "@/lib/server/validate";
import { deletionCandidates } from "@/lib/inquiry/admin";
import { getInquiry } from "@/lib/inquiry/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Staff: photos taken in the day and hour block the visitor named (?date=YYYY-MM-DD&slot=18,
 * both optional: the conversation's own values are used when absent). A list to look through;
 * hiding or deleting is the ordinary photo action, done by a person.
 */
export const GET = staffRoute<{ id: string }>(
  "admin_inquiry_candidates",
  async (request, _ctx, { id }) => {
    if (!isUuid(id)) return jsonError(404, "not_found");
    const found = await getInquiry().consoleThread(id, Number.MAX_SAFE_INTEGER);
    if (!found) return jsonError(404, "not_found");
    const q = new URL(request.url).searchParams;
    const date = q.get("date") ?? found.thread.deletion?.date ?? null;
    const slot = q.get("slot") ?? found.thread.deletion?.slot ?? null;
    return NextResponse.json(
      { date, slot, photos: await deletionCandidates(date, slot) },
      { headers: NO_STORE },
    );
  },
);
