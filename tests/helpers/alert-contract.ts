import { describe, expect, it } from "vitest";
import { REVIEW_ALERT_MINUTES } from "@/config/notify";
import { PhotoService } from "@/lib/storage/photo-service";
import type { StorageBackend } from "@/lib/storage/types";
import { JPEG, uuid } from "./images";

/**
 * The 2026-11-29 storage on every backend: the review-alert wait (audited, kept) and the
 * review-alert record (one sender per photo, success and failure, status). Memory and local files
 * in the unit run; the real Supabase adapter (PostgREST + the SQL functions) in the CI run.
 */
export function alertContract(
  name: string,
  make: () => Promise<{ backend: StorageBackend; staffId: string }>,
) {
  describe(`review alerts (${name})`, () => {
    it("the alert wait defaults to 5 minutes, is stored, audited and read back", async () => {
      const { backend, staffId } = await make();
      expect((await backend.settings.get()).reviewAlertMinutes).toBe(REVIEW_ALERT_MINUTES.default);
      expect(
        (await backend.settings.update({ reviewAlertMinutes: 12 }, staffId)).reviewAlertMinutes,
      ).toBe(12);
      expect((await backend.settings.get()).reviewAlertMinutes).toBe(12);
      const [last] = await backend.audit.list({ subjectType: "settings", limit: 1 });
      expect(last).toMatchObject({ action: "update_settings", actorId: staffId });
      // Another setting leaves it alone.
      expect(
        (await backend.settings.update({ pauseWall: false }, staffId)).reviewAlertMinutes,
      ).toBe(12);
      await backend.settings.update({ reviewAlertMinutes: REVIEW_ALERT_MINUTES.default }, staffId);
    });

    it("one sender per photo; sends and failures are recorded; status reports the latest", async () => {
      const { backend } = await make();
      const photos = new PhotoService(backend, { linkTtlHours: 72, retentionDays: 30 });
      const put = await photos.put({
        sessionId: uuid(),
        kioskId: null,
        frameId: "film4-cream",
        mime: "image/jpeg",
        data: JPEG,
      });
      const id = put.photo.id;
      const t1 = new Date(Date.now() - 60_000).toISOString();
      const t2 = new Date().toISOString();
      const first = await Promise.all([
        backend.reviewAlerts.claim(id, null, t1),
        backend.reviewAlerts.claim(id, null, t1),
      ]);
      expect(first.filter(Boolean)).toHaveLength(1);
      await backend.reviewAlerts.record(id, { ok: true, atIso: t1 });
      expect(await backend.reviewAlerts.claim(id, t2, t2)).toBe(false);
      expect(await backend.reviewAlerts.claim(id, t1, t2)).toBe(true);
      await backend.reviewAlerts.record(id, { ok: false, code: "http_429", atIso: t2 });
      const [row] = await backend.reviewAlerts.get([id]);
      expect(row).toMatchObject({ photoId: id, sends: 1, lastErrorCode: "http_429" });
      expect(new Date(row!.firstSentAt!).toISOString()).toBe(t1);
      expect(new Date(row!.lastAttemptAt).toISOString()).toBe(t2);
      const status = await backend.reviewAlerts.status();
      expect(status.lastFailureCode).toBe("http_429");
      expect(status.lastSuccessAt).not.toBeNull();
      expect(await backend.reviewAlerts.get([uuid()])).toEqual([]);
    });
  });
}
