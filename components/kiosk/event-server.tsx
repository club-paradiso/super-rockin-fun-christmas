"use client";

import { KIOSK_CONFIG } from "@/config/kiosk";
import { MOBILE_UPLOAD_CONFIG } from "@/config/mobile";
import { MODERATION_CONFIG } from "@/config/moderation";
import { createCamera } from "@/lib/camera";
import { blobToArrayBuffer } from "@/lib/canvas";
import {
  deliverVideo,
  fetchReviewStatus,
  requestQr,
  reviewLine,
  sendWallConsent,
  uploadOnce,
} from "@/lib/kiosk/delivery";
import { ConsentQueue } from "@/lib/offline/consent-queue";
import { openQueueStore } from "@/lib/offline/queue-store";
import { UploadQueue } from "@/lib/offline/upload-queue";
import { HEARTBEAT_INTERVAL_MS } from "@/lib/ops/kiosks";
import { makeQrSvg } from "@/lib/qr";
import { analyticsBeatAnswer, analyticsBeatFields, useBoothAnalytics } from "./booth-analytics";
import type {
  BoothAnalyticsProps,
  BoothDelivery,
  BoothServer,
  DeliveryEvents,
  HeartbeatAnswer,
} from "./booth-server";
import { HelpPanel } from "./help-panel";

/**
 * The event booth's side of the conversation with its server (/kiosk): the one implementation of
 * `BoothServer`. Only `event-kiosk.tsx` and the legacy event entry import this file; the local
 * booth never does.
 */
export const eventServer: BoothServer = {
  createCamera,
  openDelivery,
  drawQr: makeQrSvg,

  sendVideo(sessionId, video) {
    void video.then((v) => (v ? deliverVideo(sessionId, v) : false)).catch(() => false);
  },

  // Hub + cloud: the photo is on the hub, its QR copy is on the way.
  pollQr(sessionId, onLink) {
    let stopped = false;
    const ask = async () => {
      const link = await requestQr(sessionId);
      if (link && !stopped) await onLink({ ...link, duplicate: true, wallSubmissions: undefined });
    };
    void ask();
    const id = setInterval(() => void ask(), KIOSK_CONFIG.qrPollSeconds * 1000);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  },

  followReview(sessionId, onLine) {
    const started = Date.now();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      const status = await fetchReviewStatus(sessionId);
      if (stopped) return;
      const waited = Date.now() - started;
      onLine(reviewLine(status, waited, MODERATION_CONFIG.kioskStatusDelayedMs));
      // Settled, or long enough: stop asking. The line stays as it is.
      if (status === "approved" || status === "staff") return;
      if (waited >= MODERATION_CONFIG.kioskStatusGiveUpMs) return;
      timer = setTimeout(ask, MODERATION_CONFIG.kioskStatusPollMs);
    };
    timer = setTimeout(ask, MODERATION_CONFIG.kioskStatusPollMs);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  },

  requestMobile({ onReady, onFailed }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    void (async () => {
      try {
        const res = await fetch("/api/mobile/sessions", {
          method: "POST",
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (res.status === 409) return onFailed("paused");
        if (res.status === 503) return onFailed("offline");
        if (!res.ok) return onFailed("error");
        const body = (await res.json()) as {
          sessionId: string;
          url: string;
          expiresAt: string;
          via: "cloud" | "lan";
        };
        onReady({ ...body, svg: await makeQrSvg(body.url) });
      } catch {
        onFailed(navigator.onLine ? "error" : "offline");
      } finally {
        clearTimeout(timer);
      }
    })();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  },

  watchMobile(sessionId, onReceived) {
    let stopped = false;
    let inFlight = false;
    const ask = async () => {
      if (inFlight || stopped) return;
      inFlight = true;
      try {
        const res = await fetch("/api/mobile/sessions/status", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sessionId }),
        });
        if (!res.ok || stopped) return;
        const { status } = (await res.json()) as { status: string };
        if (status === "received") onReceived();
      } catch {
        // Offline for a moment: ask again on the next tick.
      } finally {
        inFlight = false;
      }
    };
    const poll = setInterval(() => void ask(), MOBILE_UPLOAD_CONFIG.statusPollSeconds * 1000);
    return () => {
      stopped = true;
      clearInterval(poll);
    };
  },

  startHeartbeat(status, onAnswer) {
    let stopped = false;
    const beat = async () => {
      try {
        const sentAt = Date.now();
        const res = await fetch("/api/kiosk/heartbeat", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          // PROJECT INSIGHT rides along: queued journey events (codes, a session id, times).
          body: JSON.stringify({ ...status(), ...analyticsBeatFields() }),
        });
        if (!stopped && res.ok) {
          const data = (await res.json()) as HeartbeatAnswer & {
            analytics?: unknown;
            analyticsAck?: unknown;
          };
          analyticsBeatAnswer(data);
          onAnswer(data, sentAt, Date.now());
        }
      } catch {
        // Offline: the queue badge already tells staff; the next beat will retry.
      }
    };
    void beat();
    const timer = setInterval(beat, HEARTBEAT_INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  },

  Analytics: BoothAnalytics,
  Help: HelpPanel,
};

function BoothAnalytics({ state, resetCause, profile }: BoothAnalyticsProps) {
  useBoothAnalytics(state, resetCause, profile);
  return null;
}

/**
 * Phone delivery via the durable offline queue. Every delivery is persisted to IndexedDB first, so
 * a dropped network or a reload never loses a finished photo; the guest's media-wall answer is
 * kept the same way until the server has it.
 */
function openDelivery(events: DeliveryEvents): BoothDelivery {
  let timer: ReturnType<typeof setInterval> | undefined;
  let unsubscribe = () => {};
  const opened = openQueueStore();
  const consents = opened.then(
    ({ store, consents }) => new ConsentQueue(consents, store, sendWallConsent),
  );
  const ready = opened.then(({ store, durable }) => {
    const queue = new UploadQueue(store, uploadOnce);
    unsubscribe = queue.subscribe((event) => {
      if (event.type === "status") {
        events.onStatus({ depth: event.depth, authBlocked: event.authBlocked, durable });
      } else if (event.type === "uploaded") {
        events.onUploaded(event.sessionId, event.result);
        // A wall answer given while this photo was still queued can go now.
        void consents.then((c) => c.processDue(true));
      } else if (event.type === "dropped") {
        events.onDropped(event.sessionId);
      }
    });
    void queue.emitStatus();
    // Entries left over from before a reload / restart.
    void queue.processDue().then(() => consents.then((c) => c.processDue()));
    timer = setInterval(() => {
      void queue.processDue().then(() => consents.then((c) => c.processDue()));
    }, 5_000);
    return queue;
  });
  const sendNow = async () => {
    await (await ready).processDue(true);
    await (await consents).processDue(true);
  };
  const onOnline = () => void sendNow();
  window.addEventListener("online", onOnline);

  // The guest may answer the wall question while the strip is still being composed, before the
  // photo is in the upload queue. The consent queue sends an answer as soon as its session has no
  // queued upload, so storing it that early would send it for a session the server does not know
  // yet, and the 404 would drop it. The answer is therefore stored once the photo is queued.
  const queued = new Map<string, { done: Promise<void>; resolve: () => void }>();
  const photoQueued = (sessionId: string) => {
    let entry = queued.get(sessionId);
    if (!entry) {
      let resolve = () => {};
      const done = new Promise<void>((r) => (resolve = r));
      entry = { done, resolve };
      queued.set(sessionId, entry);
      // A session that never answers the wall question (paused, abandoned) leaves its entry:
      // keep the last few only, so a long day does not pile them up.
      while (queued.size > 8) queued.delete(queued.keys().next().value!);
    }
    return entry;
  };

  return {
    async deliver({ sessionId, frameId, blob }) {
      const queue = await ready;
      await queue.enqueue({
        sessionId,
        frameId,
        mime: blob.type === "image/png" ? "image/png" : "image/jpeg",
        data: await blobToArrayBuffer(blob),
      });
      photoQueued(sessionId).resolve();
      return queue.deliverNow(sessionId);
    },
    // Stored once the photo is queued, sent when it is on the server, retried until it lands.
    answer(sessionId, consent, scope) {
      void photoQueued(sessionId)
        .done.then(() => consents)
        .then(async (c) => {
          await c.enqueue(sessionId, consent, scope);
          await c.processDue(true);
          queued.delete(sessionId);
        });
    },
    async view() {
      const [uploads, waiting] = await Promise.all([ready, consents]);
      return { uploads: await uploads.entries(), consents: await waiting.pending() };
    },
    sendNow,
    close() {
      clearInterval(timer);
      unsubscribe();
      window.removeEventListener("online", onOnline);
    },
  };
}
