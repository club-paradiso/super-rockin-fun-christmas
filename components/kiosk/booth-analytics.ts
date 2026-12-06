"use client";

import { useEffect, useRef } from "react";
import { ANALYTICS_CONFIG } from "@/config/analytics";
import { DEFAULT_CARD_ID } from "@/config/frames/v2";
import { transitionEvents, type BoothSnap } from "@/lib/analytics/booth-events";
import { BoothAnalyticsQueue } from "@/lib/analytics/booth-queue";
import { MAX_BATCH } from "@/lib/analytics/events";
import { PERF_ANALYTICS_CODES, type EventType } from "@/lib/analytics/taxonomy";
import { boothPerf } from "@/lib/kiosk/perf";
import type { KioskState } from "@/lib/kiosk/machine";

/**
 * PROJECT INSIGHT on the booth: watches the state machine's screens and keeps the journey
 * events in a localStorage outbox; the heartbeat that is sent anyway carries them. Nothing here
 * is awaited by a guest, nothing can throw into the booth, and there is no new request.
 */

let queue: BoothAnalyticsQueue | null = null;

export function boothAnalyticsQueue(): BoothAnalyticsQueue {
  if (!queue) {
    let storage: Storage | null = null;
    try {
      storage = typeof localStorage === "undefined" ? null : localStorage;
    } catch {
      storage = null;
    }
    const uuid =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? () => crypto.randomUUID()
        : fallbackUuid;
    queue = new BoothAnalyticsQueue(
      storage,
      ANALYTICS_CONFIG.boothQueueMax,
      () => Date.now(),
      uuid,
    );
  }
  return queue;
}

/** Safari 15.0–15.3 lack crypto.randomUUID; getRandomValues is there since long before. */
function fallbackUuid(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** What one heartbeat adds to its body. */
export function analyticsBeatFields() {
  const q = boothAnalyticsQueue();
  const events = q.peek(MAX_BATCH);
  const dropped = q.takeDropped();
  return {
    ...(events.length ? { analytics: events, analyticsNow: Date.now() } : {}),
    ...(dropped ? { analyticsDropped: dropped } : {}),
  };
}

/** What the heartbeat's answer says back. */
export function analyticsBeatAnswer(data: { analytics?: unknown; analyticsAck?: unknown }) {
  const q = boothAnalyticsQueue();
  if (Array.isArray(data.analyticsAck))
    q.ack(data.analyticsAck.filter((x): x is string => typeof x === "string"));
  if (data.analytics === false) q.setEnabled(false);
  else if (data.analytics === true) q.setEnabled(true);
}

function snap<Shot>(s: KioskState<Shot>): BoothSnap {
  return {
    phase: s.phase,
    sessionId: s.sessionId,
    cardId: s.cardId,
    frameId: s.frameId,
    lookId: s.lookId,
    retouch: s.retouch,
    lang: s.lang,
    consentAsked: s.consentAsked,
    deliveryStatus: s.delivery.status,
    deliveryReason: s.delivery.status === "queued" ? s.delivery.reason : null,
    cameraError: s.cameraError,
    shotsTaken: s.shots.filter((x) => x !== null).length,
  };
}

/**
 * `resetCause` is read when the booth lands on the cover: set it to "idle" right before an
 * automatic reset; anything else is a person's 처음으로.
 */
export function useBoothAnalytics<Shot>(
  state: KioskState<Shot>,
  resetCauseRef: { current: "idle" | "user" },
  profile: "legacy" | "modern",
) {
  const prev = useRef<BoothSnap | null>(null);
  const seen = useRef(new Set<EventType>());
  const profileRef = useRef(profile);
  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  useEffect(() => {
    const next = snap(state);
    const before = prev.current;
    prev.current = next;
    if (!before) return;
    try {
      const q = boothAnalyticsQueue();
      for (const e of transitionEvents(
        before,
        next,
        seen.current,
        resetCauseRef.current,
        DEFAULT_CARD_ID,
      ))
        q.push(e.type, e.session, e.meta);
      if (next.phase === "attract") resetCauseRef.current = "user";
    } catch {
      // Analytics never stands in a guest's way.
    }
  }, [state, resetCauseRef]);

  useEffect(
    () =>
      boothPerf().onSample((code, ms) => {
        if (PERF_ANALYTICS_CODES.has(code))
          boothAnalyticsQueue().push("perf_sample", null, {
            code,
            ms,
            profile: profileRef.current,
          });
      }),
    [],
  );
}
