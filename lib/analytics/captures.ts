import type { PhotoSource } from "@/config/mobile";

export const CAPTURE_SOURCES = ["all", "booth", "mobile"] as const;
export type CaptureSource = (typeof CAPTURE_SOURCES)[number];
export const CAPTURE_LABEL = { all: "전체", booth: "부스만", mobile: "휴대폰만" };

export interface FileCounts {
  records: number;
  copies: number;
  files: number;
  unverified: number;
}

export type CaptureReport = Record<CaptureSource, FileCounts>;

export function storedDigest(value: string | null) {
  return value && /^[a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : null;
}

/** Storage enforces a unique session. Different sessions can still save identical bytes.
 * Count each source independently: the union can be smaller than the sum of the two.
 * Only these aggregates enter the read model, never hashes or a list of duplicates. */
export function captureReport(
  rows: readonly { source: PhotoSource; contentSha256: string | null }[],
): CaptureReport {
  function count(source: CaptureSource): FileCounts {
    const seen = new Set<string>();
    let records = 0,
      unverified = 0;
    for (const row of rows) {
      if (source !== "all" && row.source !== source) continue;
      records++;
      const digest = storedDigest(row.contentSha256);
      if (digest) seen.add(digest);
      else unverified++;
    }
    const files = seen.size + unverified;
    return { records, files, copies: records - files, unverified };
  }
  return { all: count("all"), booth: count("booth"), mobile: count("mobile") };
}
