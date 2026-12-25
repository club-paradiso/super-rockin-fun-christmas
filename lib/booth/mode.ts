/**
 * SHALOM_MODE (D155): "event" (the default) is the booth with its server, as always. "public"
 * closes the event's intake: "/" and /kiosk go to the local booth (/booth, proxy.ts), and every
 * route that would take in a new photo, video, wall yes or phone photo answers 410
 * (lib/server/shalom-mode.ts). What guests already have (their /p links, deletion, a "no" to the
 * wall), the staff pages and the clean-up jobs go on. Anything but "public" is "event": a typo
 * never closes a running event.
 */
export type ShalomMode = "event" | "public";

export function shalomMode(env: Record<string, string | undefined> = process.env): ShalomMode {
  return env.SHALOM_MODE?.trim().toLowerCase() === "public" ? "public" : "event";
}

/** Tells a hub that a 410 means "closed for now", not "this photo's copy was deleted". */
export const EVENT_CLOSED_HEADER = "x-shalom-event-closed";
