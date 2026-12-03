import { NextResponse } from "next/server";
import { NO_STORE, jsonError } from "@/lib/server/http";
import { logEvent } from "@/lib/server/log";
import { staffRoute } from "@/lib/server/staff-route";
import { isUuid } from "@/lib/server/validate";
import { getBackend, getPhotoService } from "@/lib/storage/server";
import { DEFAULT_WALL_THEME, WALL_THEMES } from "@/config/wall-themes";
import { withinMaxAge } from "@/lib/wall/max-age";
import { normalizeLook } from "@/lib/wall/themes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST {} — "지금 띄우기": the wall makes room for this photo on its next poll (≤ 10 s, F1).
 * Only approved photos with wall consent. Audited as `wall_show_now`. A photo past
 * 「오래된 사진 내리기」 (D132) is refused with `too_old_for_wall` instead of being queued for a wall
 * that would never show it: staff are told, never left waiting.
 */
export const POST = staffRoute<{ id: string }>(
  "admin_show_now",
  async (_request, { staff }, { id }) => {
    if (!isUuid(id)) return jsonError(404, "not found");
    const backend = getBackend();
    const [row, settings] = await Promise.all([backend.photos.getById(id), backend.settings.get()]);
    const look = normalizeLook(settings.wallLook, WALL_THEMES, DEFAULT_WALL_THEME);
    if (row && !withinMaxAge(row.createdAt, look.maxAgeDays, Date.now()))
      return jsonError(409, "too_old_for_wall");
    const result = await getPhotoService().requestShowNow(id, staff.userId);
    if (!result.ok) return jsonError(result.reason === "not_found" ? 404 : 409, result.reason);
    logEvent("wall_show_now", { photoId: id, staffId: staff.userId });
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  },
);
