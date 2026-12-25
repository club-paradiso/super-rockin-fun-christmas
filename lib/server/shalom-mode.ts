import { EVENT_CLOSED_HEADER, shalomMode } from "@/lib/booth/mode";
import { jsonError } from "./http";

/** The refusal while SHALOM_MODE is "public", else null. Asked before a request's body is read. */
export function refuseWhenClosed(): Response | null {
  return shalomMode() === "public"
    ? jsonError(410, "event_closed", { [EVENT_CLOSED_HEADER]: "1" })
    : null;
}
