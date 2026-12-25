// @vitest-environment node
import { describe, expect, it } from "vitest";
import { captureReport } from "@/lib/analytics/captures";
import { ScanFiles } from "@/lib/people/captures";
import { UniqueCounter, censusTotals } from "@/lib/people/unique";

const d1 = "2026-12-24",
  d2 = "2026-12-25";
function face(n: number) {
  const f = new Float32Array(128);
  f[0] = n;
  f[1] = 1;
  return f;
}

describe("file deduplication", () => {
  it("deduplicates identical saves across sessions and sources without merging unverified rows", () => {
    const contentSha256 = "a".repeat(64);
    const report = captureReport([
      { source: "mobile", contentSha256 },
      { source: "booth", contentSha256 },
      { source: "booth", contentSha256: contentSha256.toUpperCase() },
      { source: "booth", contentSha256: "b".repeat(64) },
      { source: "booth", contentSha256: null },
      { source: "mobile", contentSha256: null },
      { source: "mobile", contentSha256: "invalid" },
    ]);
    expect(report).toEqual({
      all: { records: 7, files: 5, copies: 2, unverified: 3 },
      booth: { records: 4, files: 3, copies: 1, unverified: 1 },
      mobile: { records: 3, files: 3, copies: 0, unverified: 2 },
    });
    expect(JSON.stringify(report)).not.toContain(contentSha256);
  });

  it("recovers missing and unreadable originals once, assigning the first KST day", () => {
    const files = new ScanFiles();
    files.record(d1, "a", "unavailable");
    files.record(d1, "b", "failed");
    files.record(d1, "c", "empty");
    files.record(d1, null, "unavailable");
    files.record(d2, null, "failed");
    expect(files.alreadyRead("a")).toBe(false);
    expect(files.firstDay("a", d2)).toBe(d1);
    files.record(d2, "a", "read");
    files.record(d2, "b", "partial");
    files.record(d2, "a", "unavailable");
    for (const key of ["a", "b", "c"]) expect(files.alreadyRead(key)).toBe(true);
    const { days, counts } = files.totals();
    expect([...days]).toEqual([
      [d1, 4],
      [d2, 1],
    ]);
    expect(counts).toEqual({
      total: 4,
      unavailable: 1,
      checked: 2,
      empty: 1,
      failed: 2,
      partial: 1,
      copies: 3,
      unverified: 2,
    });
    expect(
      censusTotals({ ...counts, snapshot: 1, attendances: 3, unique: 2, shots: 5, appearances: 6 }),
    ).toEqual({
      records: 8,
      attendances: 3,
      unique: 2,
      incomplete: true,
    });
  });
});

describe("distinct parties", () => {
  it("tracks the same party once independent of face order, cut order and UUID order", () => {
    const photos: [string, number[][]][] = [
      [
        d1,
        [
          [0, 1],
          [1, 0],
        ],
      ],
      [d1, [[1], [0]]],
      [d2, [[1, 0]]],
      [d2, [[0, 2]]],
      [d2, [[2]]],
      [d2, [[2]]],
    ];
    for (const order of [photos, [...photos].reverse()]) {
      const c = new UniqueCounter();
      for (const [day, shots] of order) {
        for (const shot of shots) c.addShot(shot.map(face));
        c.finishPhoto(day);
      }
      expect(c.attendances).toBe(10);
      const result = c.summarize(
        new Map([
          [d2, 4],
          [d1, 2],
        ]),
      );
      expect(result).toEqual({
        unique: 3,
        breakdown: {
          identified: 6,
          comparable: 6,
          groups: 3,
          overlapGroups: 3,
          retakes: 3,
          ambiguous: 0,
          returningPeople: 3,
          repeatAttendances: 7,
          days: [
            {
              day: d1,
              files: 2,
              identified: 2,
              attendances: 4,
              unique: 2,
              firstPeople: 2,
              comparable: 2,
              groups: 1,
              firstGroups: 1,
            },
            {
              day: d2,
              files: 4,
              identified: 4,
              attendances: 6,
              unique: 3,
              firstPeople: 1,
              comparable: 4,
              groups: 3,
              firstGroups: 2,
            },
          ],
        },
      });
      expect(JSON.stringify(result)).not.toMatch(/members|faces|samples|key|descriptor/i);
      c.clear();
      expect(c.summarize(new Map()).breakdown.groups).toBe(0);
    }
  });

  it("does not mistake a subset, a regrouping or a partial failure for a retake", () => {
    const c = new UniqueCounter();
    for (const members of [[0, 1], [1, 2], [2, 0], [0]]) {
      c.addShot(members.map(face));
      c.finishPhoto(d1);
    }
    c.addShot([face(0)]);
    c.finishPhoto(d2, false);
    const { unique, breakdown } = c.summarize(
      new Map([
        [d1, 4],
        [d2, 1],
      ]),
    );
    expect(unique).toBe(3);
    expect(breakdown).toMatchObject({ identified: 5, comparable: 4, groups: 4, retakes: 0 });
    expect(breakdown.days[1]).toMatchObject({
      groups: null,
      unique: 1,
      firstPeople: 0,
      firstGroups: null,
    });
  });

  it("counts competing candidates apart and discloses the unresolved party", () => {
    const c = new UniqueCounter();
    c.addShot([face(0), face(0.6)]);
    c.finishPhoto(d1);
    c.addShot([face(0.3)]);
    c.finishPhoto(d2);
    const { unique, breakdown } = c.summarize(
      new Map([
        [d1, 1],
        [d2, 1],
      ]),
    );
    expect(unique).toBe(3);
    expect(breakdown).toMatchObject({ ambiguous: 1, comparable: 1, groups: 1, retakes: 0 });
  });

  it("distinguishes no records, no evidence and no fully comparable party", () => {
    const c = new UniqueCounter();
    expect(c.summarize(new Map()).breakdown).toMatchObject({
      groups: 0,
      retakes: 0,
      returningPeople: 0,
    });
    const days = new Map([[d1, 2]]);
    expect(c.summarize(days).breakdown).toMatchObject({
      groups: null,
      retakes: null,
      returningPeople: null,
    });
    c.addShot([face(1)]);
    c.finishPhoto(d1, false);
    expect(c.summarize(days).breakdown).toMatchObject({
      groups: null,
      retakes: null,
      returningPeople: 0,
    });
  });
});
