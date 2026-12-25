import type { PhotoRow } from "@/lib/storage/types";

/** Rows outlive images. The on-demand scan, the background queue and its pending
 * indicator must all agree on which images the counter can still read. */
export function unavailableForCount(p: PhotoRow, now: number): boolean {
  return (
    p.moderationStatus === "DELETED" ||
    !!p.deletedAt ||
    !!p.objectDeletedAt ||
    Date.parse(p.retentionExpiresAt) <= now
  );
}
