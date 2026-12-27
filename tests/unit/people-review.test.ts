// @vitest-environment node
import { describe, expect, it } from "vitest";
import { calibrate, prepareReview, ReviewSamples, type Trial } from "@/lib/people/review";
import { UniqueCounter } from "@/lib/people/unique";
import { PEOPLE_CONFIG } from "@/config/people";

function review(photos: number[][], manual = true) {
  const counter = new UniqueCounter();
  const samples = manual ? new ReviewSamples() : undefined;
  const days = new Map<string, number>();
  photos.forEach((photo, i) => {
    const day = "day" + i;
    days.set(day, 1);
    const copies = counter.addShot(
      photo.map((n) => {
        const v = new Float32Array(128);
        v[0] = n;
        v[1] = 1;
        return v;
      }),
    );
    copies.forEach((v, x) =>
      samples?.mark(v, { id: "photo" + i, key: "private", cut: 0, x, y: 0, w: 1, h: 1 }),
    );
    counter.finishPhoto(day, true, samples?.represent);
  });
  return prepareReview(counter, days, samples);
}

describe("review a photo-disjoint sample inside one worker", () => {
  it("reports sensitivity without changing the default or requiring marks", () => {
    const run = review([[0], [0.4], [1], [1.44]], false);
    expect(run.pairs).toHaveLength(0);
    const result = run.finish();
    expect(result.audit).toEqual({
      applied: "standard",
      before: 3,
      counts: { standard: 3, strict: 4, loose: 2 },
    });
    expect(result.unique).toBe(3);
  });
  it("fixes a false merge and recomputes repeated people, parties and firsts", () => {
    const run = review([[0], [0.4]]);
    expect(run.pairs).toHaveLength(1);
    run.pairs[0]!.answer = "different";
    const result = run.finish();
    expect(result).toMatchObject({
      unique: 2,
      breakdown: { returningPeople: 0, repeatAttendances: 0, retakes: 0, groups: 2 },
      audit: {
        before: 1,
        applied: "standard",
        review: {
          scores: { standard: { merged: 1, different: 1, same: 0, split: 0 } },
          eligible: false,
        },
      },
    });
    expect(result.breakdown.days[1]).toMatchObject({ firstPeople: 1, firstGroups: 1 });
    expect(JSON.stringify(result)).not.toMatch(
      /photo\d|private|earlier|later|predicted|answer|members|descriptor/,
    );
  });
  it("fixes a false split without confusing repeated cuts and people", () => {
    const run = review([[0], [0.44]]);
    run.pairs[0]!.answer = "same";
    const r = run.finish();
    expect(r).toMatchObject({
      unique: 1,
      audit: { before: 2, review: { scores: { standard: { split: 1, same: 1 } } } },
      breakdown: { returningPeople: 1, repeatAttendances: 1, groups: 1, retakes: 1 },
    });
    expect(r.breakdown.days[1]).toMatchObject({ firstPeople: 0, firstGroups: 0 });
  });
  it("preserves a tie when skipped and allows a person to resolve it", () => {
    const run = review([[0, 0.6], [0.3]]);
    expect(run.pairs[0]?.uncertain).toBe(true);
    run.pairs[0]!.answer = "skip";
    expect(run.finish()).toMatchObject({
      unique: 3,
      breakdown: { ambiguous: 1, comparable: 1 },
      audit: {
        counts: { standard: 3, loose: 2 },
        review: { skipped: 1, scores: { standard: { same: 0, different: 0 } } },
      },
    });
    run.pairs[0]!.answer = "same";
    expect(run.finish()).toMatchObject({
      unique: 2,
      breakdown: { ambiguous: 0, comparable: 2, groups: 2, retakes: 0 },
    });
  });
  it("reserves a reviewed match only once within a group", () => {
    const run = review([
      [0, 1],
      [0.44, 1.02],
    ]);
    expect(run.pairs).toHaveLength(1);
    run.pairs[0]!.answer = "same";
    expect(run.finish()).toMatchObject({
      unique: 2,
      breakdown: { retakes: 1, returningPeople: 2 },
    });
    const split = review([
      [0, 1],
      [0.01, 1.02],
    ]);
    split.pairs[0]!.answer = "different";
    expect(split.finish()).toMatchObject({
      unique: 3,
      breakdown: { retakes: 0, returningPeople: 1 },
    });
  });
  it("bounds the review and uses no photo twice, even across holdout and fit", () => {
    const photos = Array.from({ length: 100 }, (_, i) => [[2 * i], [2 * i + 0.4]]).flat();
    const run = review(photos);
    expect(run.pairs.length).toBe(PEOPLE_CONFIG.review.maxPairs);
    const ids = run.pairs.flatMap((p) => [p.left.id, p.right.id]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(run.pairs.filter((p) => p.check)).toHaveLength(run.pairs.length / 2);
    expect(run.finish(1, true).audit.review).toMatchObject({
      expired: true,
      unavailable: 1,
      eligible: false,
    });
  });
  it("keeps a single-photo group intact and excludes unidentifiable pictures", () => {
    const run = review([[], [1, 1.01]]);
    expect(run.pairs).toHaveLength(0);
    expect(run.finish().unique).toBe(2);
  });
});

function trials(): Trial[] {
  const data: Trial[] = [];
  for (const check of [false, true])
    for (let i = 0; i < PEOPLE_CONFIG.review.minPerClassPerSplit; i++) {
      data.push({
        check,
        answer: "different",
        predicted: { standard: true, strict: false, loose: true },
      });
      data.push({
        check,
        answer: "same",
        predicted: { standard: true, strict: true, loose: true },
      });
    }
  return data;
}
describe("guarded calibration from staff labels, before any correction", () => {
  it("only switches on two independent improvements", () => {
    expect(calibrate(trials()).applied).toBe("strict");
    const data = trials();
    for (const t of data) if (t.check) t.predicted.strict = t.predicted.standard;
    expect(calibrate(data).applied).toBe("standard");
  });
  it("vetoes a reduction in merges at the cost of more splits", () => {
    const data = trials();
    data.find((t) => t.check && t.answer === "same")!.predicted.strict = false;
    expect(calibrate(data).applied).toBe("standard");
  });
  it("does not count skipped or unreviewed pairs as correct or tune on tiny sets", () => {
    const data = trials();
    data[0]!.answer = "skip";
    data[1]!.answer = undefined;
    const result = calibrate(data);
    expect(result).toMatchObject({
      eligible: false,
      applied: "standard",
      scores: { standard: { same: 9, different: 9, merged: 9, split: 0 } },
    });
  });
  it("allows a looser threshold if splits decline without an increase in merges", () => {
    const data = trials();
    for (const t of data) {
      t.predicted = { standard: false, strict: false, loose: t.answer === "same" };
    }
    expect(calibrate(data).applied).toBe("loose");
  });
});
