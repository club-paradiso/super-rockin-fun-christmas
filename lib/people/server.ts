import "server-only";
import { after } from "next/server";
import { ALL_FRAMES } from "@/config/frames";
import { PEOPLE_CONFIG } from "@/config/people";
import { serverEvent } from "@/lib/analytics/events";
import { analyticsEnabled, getAnalyticsStore } from "@/lib/analytics/server";
import { prepareStoredPhotoShots } from "@/lib/moderation/image";
import { getServerConfig } from "@/lib/server/env";
import { logEvent } from "@/lib/server/log";
import { getBackend } from "@/lib/storage/server";
import { YuNetCounter } from "./detector";
import { PeopleCountService } from "./service";

/**
 * 「촬영 인원」 wiring (D150). One service per process. It runs only in the background and can
 * never fail, delay or change anything a guest or the wall does: every error is a log line and a
 * photo tried again later.
 */

interface Globals {
  __ftlPeople?: PeopleCountService;
  __ftlPeopleSweepAt?: number;
  __ftlPeopleWorker?: ReturnType<typeof setInterval>;
}
const g = globalThis as Globals;

export const peopleCountEnabled = () => PEOPLE_CONFIG.enabled() && analyticsEnabled();

export function getPeopleCount(): PeopleCountService {
  if (g.__ftlPeople) return g.__ftlPeople;
  const backend = getBackend();
  g.__ftlPeople = new PeopleCountService({
    listPhotos: (since, before, limit) => backend.photos.list({ since, before, limit }),
    getObject: (path) => backend.objects.get(path),
    // The same cut as the AI review (D97): the frame's own slots, exact frame ids only.
    prepare: (data, mime, frameId) => prepareStoredPhotoShots(data, mime, frameId, ALL_FRAMES),
    counter: new YuNetCounter(),
    counted: (since) => getAnalyticsStore().photoIdsOfType("photo_people_counted", since),
    record: async ({ photo, people, shots, looked }) => {
      const event = serverEvent({
        id: `people:${photo.id.toLowerCase()}`,
        type: "photo_people_counted",
        // The photo's own time: the count belongs to the day the photo was taken.
        at: new Date(photo.createdAt),
        kioskId: photo.kioskId,
        photoId: photo.id,
        appBuild: getServerConfig().appBuild,
        meta: { people, shots, looked, model: PEOPLE_CONFIG.model.id },
      });
      // Attribute the photo to its capture day, but measure progress at write time.
      event.receivedAt = new Date().toISOString();
      await getAnalyticsStore().insert([event]);
    },
    now: () => Date.now(),
    log: (event, fields, level) => logEvent(event, fields, level),
  });
  return g.__ftlPeople;
}

function background(work: () => Promise<unknown>) {
  const run = () =>
    work().catch((err: unknown) => {
      logEvent("people_count_failed", { message: (err as Error).message.slice(0, 120) }, "warn");
    });
  try {
    after(run);
  } catch {
    void run();
  }
}

/**
 * Rides on requests that happen all the time (a booth heartbeat, the analytics page). At most
 * one sweep per `sweep.everyMs` per instance; a small batch.
 */
export function sweepPeopleCountSoon(limit: number = PEOPLE_CONFIG.sweep.batch) {
  if (!peopleCountEnabled()) return;
  const now = Date.now();
  if (now - (g.__ftlPeopleSweepAt ?? 0) < PEOPLE_CONFIG.sweep.everyMs) return;
  g.__ftlPeopleSweepAt = now;
  background(async () => {
    const { counted, skipped } = await getPeopleCount().processDue(limit);
    if (counted || skipped)
      logEvent("people_count_batch", { countedPhotos: counted, skippedPhotos: skipped });
  });
}

/** Hub: a timer in the one long-lived process (instrumentation.ts). */
export function startPeopleCountWorker() {
  if (g.__ftlPeopleWorker || !peopleCountEnabled()) return;
  g.__ftlPeopleWorker = setInterval(() => {
    void getPeopleCount()
      .processDue(PEOPLE_CONFIG.sweep.hubBatch)
      .catch((err: unknown) =>
        logEvent("people_count_failed", { message: (err as Error).message.slice(0, 120) }, "warn"),
      );
  }, PEOPLE_CONFIG.sweep.hubIntervalMs);
  g.__ftlPeopleWorker.unref?.();
}

/** Tests only. */
export function resetPeopleCountForTests() {
  if (g.__ftlPeopleWorker) clearInterval(g.__ftlPeopleWorker);
  delete g.__ftlPeopleWorker;
  delete g.__ftlPeople;
  delete g.__ftlPeopleSweepAt;
}
