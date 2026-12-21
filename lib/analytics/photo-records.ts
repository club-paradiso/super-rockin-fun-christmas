import type { PhotoRepository, PhotoRow } from "@/lib/storage/types";
import type { Range } from "./time";

/** Timestamp-only paging skips the tail when a whole page shares one time.
 * Walk the unique storage key and restore the report's chronological order. */
export async function photoRecords(
  photos: Pick<PhotoRepository, "list">,
  range: Range,
  cap: number,
) {
  const rows: PhotoRow[] = [];
  const since = range.from.toISOString(),
    before = range.to.toISOString();
  let afterId = "";
  while (rows.length <= cap) {
    const page = await photos.list({
      since,
      before,
      afterId,
      limit: Math.min(1000, cap + 1 - rows.length),
    });
    if (!page.length) break;
    for (const row of page) {
      if (row.id <= afterId) throw new Error("invalid photo cursor");
      afterId = row.id;
      rows.push(row);
    }
  }
  const truncated = rows.length > cap;
  if (truncated) rows.length = cap;
  rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return { rows, truncated };
}
