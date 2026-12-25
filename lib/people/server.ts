import "server-only";
import { ALL_FRAMES } from "@/config/frames";
import { PEOPLE_CONFIG } from "@/config/people";
import { serverEvent } from "@/lib/analytics/events";
import { analyticsEnabled, getAnalyticsStore } from "@/lib/analytics/server";
import { prepareStoredPhotoShots } from "@/lib/moderation/image";
import { getServerConfig } from "@/lib/server/env";
import { logEvent } from "@/lib/server/log";
import { getBackend } from "@/lib/storage/server";
import { YuNetCounter } from "./detector";
import { lastSlot } from "./schedule";
import { PeopleCountService } from "./service";

/**
 * 「촬영 인원」 wiring (D150). One service per process. It runs at the scheduled hours and when
 * staff ask (`runPeopleCount`), never inside a guest's or the wall's request, and can never
 * fail, delay or change anything they do: every error is a log line and a photo tried again.
 */

interface Globals {
  __ftlPeople?: PeopleCountService;
  __ftlPeopleWorker?: ReturnType<typeof setInterval>;
}
const g = globalThis as Globals;

export const peopleCountEnabled = () => PEOPLE_CONFIG.enabled() && analyticsEnabled();

export function getPeopleCount(): PeopleCountService {
  if (g.__ftlPeople) return g.__ftlPeople;
  const backend = getBackend();
  g.__ftlPeople = new PeopleCountService({
    listPhotos: (since, before, limit, afterId) =>
      backend.photos.list({ since, before, limit, afterId }),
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

export interface PeopleRunResult {
  counted: number;
  skipped: number;
  /** The model could not load (model_missing, …): nothing was counted, nothing will be. */
  modelError: string | null;
  /** Photos were still being counted when the time ran out: call again. */
  more: boolean;
}

/**
 * Counts for up to `budgetMs`, batch after batch, and says whether photos are left. What the
 * scheduled run (cron, hub timer) and 「지금 분석」 both call; nothing else starts a count.
 */
export async function runPeopleCount(
  budgetMs: number = PEOPLE_CONFIG.run.budgetMs,
): Promise<PeopleRunResult> {
  const service = getPeopleCount();
  // No photo starts unless its whole time limit fits before this, so the request (maxDuration
  // 60 s) ends in time to answer, and the cron in time to chain the next hop.
  const deadline = Date.now() + budgetMs;
  let counted = 0;
  let skipped = 0;
  let more = false;
  for (;;) {
    if (Date.now() + PEOPLE_CONFIG.sweep.photoTimeoutMs > deadline) {
      more = true;
      break;
    }
    const r = await service.processDue(PEOPLE_CONFIG.run.batch, deadline);
    counted += r.counted;
    skipped += r.skipped;
    // Nothing left, or the model could not load (another batch now would change nothing).
    if (r.counted + r.skipped === 0) break;
  }
  return { counted, skipped, modelError: service.processStatus().modelError, more };
}

/**
 * Hub: a timer in the one long-lived process (instrumentation.ts). It counts only from a
 * scheduled time (12:00, 22:00) until nothing is left, then waits for the next one. A hub that
 * starts after a scheduled time does not count for it (it waits for the next; 「지금 분석」 is
 * there for the rest).
 */
export function startPeopleCountWorker() {
  if (g.__ftlPeopleWorker || !peopleCountEnabled() || !PEOPLE_CONFIG.timerEnabled()) return;
  let done = lastSlot(Date.now());
  let busy = false;
  g.__ftlPeopleWorker = setInterval(() => {
    const slot = lastSlot(Date.now());
    if (busy || slot <= done) return;
    busy = true;
    void getPeopleCount()
      .processDue(PEOPLE_CONFIG.sweep.hubBatch)
      .then((r) => {
        if (r.counted + r.skipped === 0) {
          done = slot;
          logEvent("people_count_scheduled_done", { slot: new Date(slot).toISOString() });
        }
      })
      .catch((err: unknown) =>
        logEvent("people_count_failed", { message: (err as Error).message.slice(0, 120) }, "warn"),
      )
      .finally(() => (busy = false));
  }, PEOPLE_CONFIG.sweep.hubIntervalMs);
  g.__ftlPeopleWorker.unref?.();
}

/** Tests only. */
export function resetPeopleCountForTests() {
  if (g.__ftlPeopleWorker) clearInterval(g.__ftlPeopleWorker);
  delete g.__ftlPeopleWorker;
  delete g.__ftlPeople;
}
