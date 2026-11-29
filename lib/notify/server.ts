import "server-only";
import { after } from "next/server";
import { NOTIFY_CONFIG } from "@/config/notify";
import { WALL_CONFIG } from "@/config/wall";
import { getServerConfig } from "@/lib/server/env";
import { logEvent } from "@/lib/server/log";
import { getBackend, getPhotoService } from "@/lib/storage/server";
import { ReviewAlertService, type ReviewAlertOverview } from "./review-alerts";
import { sendTelegramAlert } from "./telegram";

interface Globals {
  __ftlReviewAlerts?: ReviewAlertService;
  __ftlReviewAlertSweepAt?: number;
  __ftlReviewAlertBackground?: Set<Promise<unknown>>;
}
const g = globalThis as Globals;

/** One service per process (Next bundles routes separately; the throttle must be shared). */
export function getReviewAlerts(): ReviewAlertService {
  if (g.__ftlReviewAlerts) return g.__ftlReviewAlerts;
  const config = getServerConfig();
  g.__ftlReviewAlerts = new ReviewAlertService(getBackend(), {
    target: config.telegram,
    problem: config.telegramProblem,
    send: (target, message) =>
      sendTelegramAlert(target, message, {
        timeoutMs: NOTIFY_CONFIG.timeoutMs,
        apiBase: config.telegram?.apiRoot,
      }),
    baseUrl: config.publicBaseUrl,
    preview: async (photoId) =>
      (await getPhotoService().staffImage(photoId, "thumb"))?.data ?? null,
    timeZone: WALL_CONFIG.timeZone,
    log: logEvent,
  });
  return g.__ftlReviewAlerts;
}

/** After the response (Vercel `waitUntil`); on the hub, the same process. */
function background(work: () => Promise<unknown>) {
  const run = () => {
    const p = work().catch(() => undefined);
    const set = (g.__ftlReviewAlertBackground ??= new Set());
    set.add(p);
    void p.finally(() => set.delete(p));
    return p;
  };
  try {
    after(run);
  } catch {
    void run();
  }
}

/** A photo was just handed to a person (the AI's answer, or a YES no AI will look at). */
export function notifyReviewSoon(photoId: string) {
  if (!getServerConfig().telegram) return;
  background(() => getReviewAlerts().notify(photoId));
}

/**
 * Called from requests that happen all the time during an event (a booth heartbeat, a wall feed
 * poll, the staff overview, the cron endpoint): missed first alerts and due reminders. At most
 * once per `sweepEveryMs` per instance.
 */
export function sweepReviewAlertsSoon() {
  if (!getServerConfig().telegram) return;
  const now = Date.now();
  if (now - (g.__ftlReviewAlertSweepAt ?? 0) < NOTIFY_CONFIG.sweepEveryMs) return;
  g.__ftlReviewAlertSweepAt = now;
  background(() => getReviewAlerts().sweep());
}

export async function reviewAlertOverview(): Promise<ReviewAlertOverview> {
  return getReviewAlerts().overview();
}

/** Tests only. */
export async function settleReviewAlertsForTests() {
  while (g.__ftlReviewAlertBackground?.size) await Promise.all([...g.__ftlReviewAlertBackground]);
}
export function resetReviewAlertsForTests() {
  delete g.__ftlReviewAlerts;
  delete g.__ftlReviewAlertSweepAt;
  delete g.__ftlReviewAlertBackground;
}
