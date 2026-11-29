import { jsonError } from "@/lib/server/http";
import { staffRoute } from "@/lib/server/staff-route";
import { isUuid } from "@/lib/server/validate";
import { getInquiry } from "@/lib/inquiry/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Staff-only: a visitor's screenshot, read from the private bucket after the staff check. */
export const GET = staffRoute<{ id: string; messageId: string }>(
  "admin_inquiry_attachment",
  async (_request, _ctx, { id, messageId }) => {
    const n = Number(messageId);
    if (!isUuid(id) || !Number.isInteger(n) || n <= 0) return jsonError(404, "not_found");
    const data = await getInquiry().attachment(id, n);
    if (!data) return jsonError(404, "not_found");
    return new Response(data as BodyInit, {
      headers: {
        "content-type": "image/jpeg",
        "content-length": String(data.byteLength),
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "x-robots-tag": "noindex",
      },
    });
  },
);
