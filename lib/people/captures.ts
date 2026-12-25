import { PEOPLE_CONFIG } from "@/config/people";

/** Within a single scan, keys refer to complete files, never people. A null id means
 * that the row still counts, but we must not request its image. */
export type ScanRow = { id: string | null; key: string | null; day: string };
export type FileState = "unavailable" | "failed" | "partial" | "empty" | "read";
type FileResult = { day: string; state: FileState };

/** Rows are consumed earliest KST day first. A later readable copy can stand in for
 * a deleted or unreadable original. Legacy rows can acquire a key at read time. */
export class ScanFiles {
  private readonly files = new Map<string, FileResult>();
  private unknown = 0;
  private records = 0;

  firstDay(key: string | null, day: string) {
    return key ? (this.files.get(key)?.day ?? day) : day;
  }

  alreadyRead(key: string | null) {
    const state = key && this.files.get(key)?.state;
    return state === "read" || state === "empty" || state === "partial";
  }

  record(day: string, key: string | null, state: FileState) {
    this.records++;
    const group = key ?? "missing:" + ++this.unknown;
    const prev = this.files.get(group);
    if (!prev) this.files.set(group, { day, state });
    else if (!this.alreadyRead(key) && state !== "unavailable") prev.state = state;
  }

  totals() {
    const days = new Map<string, number>();
    let unavailable = 0,
      failed = 0,
      partial = 0,
      empty = 0;
    for (const { day, state } of this.files.values()) {
      days.set(day, (days.get(day) ?? 0) + 1);
      if (state === "unavailable") unavailable++;
      if (state === "failed" || state === "partial") failed++;
      if (state === "partial") partial++;
      if (state === "empty") empty++;
    }
    const total = this.files.size - unavailable;
    return {
      days,
      counts: {
        total,
        unavailable,
        checked: total - failed,
        failed,
        partial,
        empty,
        copies: this.records - this.files.size,
        unverified: this.unknown,
      },
    };
  }
}

export type DailyCensus = {
  day: string;
  files: number;
  identified: number;
  attendances: number;
  unique: number | null;
  firstPeople: number | null;
  comparable: number;
  groups: number | null;
  firstGroups: number | null;
};

export type Participation = {
  overlapGroups: number | null;
  comparable: number;
  groups: number | null;
  retakes: number | null;
  returningPeople: number | null;
  repeatAttendances: number | null;
  identified: number;
  ambiguous: number;
  days: DailyCensus[];
};

/** Sensitivity check for a missing or split face. Connected components can join
 * different parties through a third photo. Never use this to subtract retakes
 * from the headline count or change which people are treated as distinct. */
export function distinctCaptures(photos: readonly (readonly number[])[]) {
  const seen = photos.filter((p) => p.length > 0);
  const parent = seen.map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const byPerson = new Map<number, number[]>();
  let left = seen.length;
  seen.forEach((people, i) => {
    const shared = new Map<number, number>();
    for (const person of people) {
      const earlier = byPerson.get(person) ?? [];
      for (const k of earlier) shared.set(k, (shared.get(k) ?? 0) + 1);
      earlier.push(i);
      byPerson.set(person, earlier);
    }
    for (const [k, both] of shared) {
      const either = people.length + seen[k]!.length - both;
      if (both / either <= PEOPLE_CONFIG.matching.sameGroupShare) continue;
      const a = root(i),
        b = root(k);
      if (a === b) continue;
      parent[a] = b;
      left--;
    }
  });
  return left;
}

/** Only pooled numbers leave the worker. Numeric memberships live for this reduction.
 * A group repeats only if the complete unordered set matches. Firsts add to the
 * period total; daily distinct counts deliberately do not. */
export function participation(
  fileDays: ReadonlyMap<string, number>,
  photos: readonly { day: string; members: number[]; comparable: boolean; ambiguous: boolean }[],
) {
  const days = new Map(
    [...fileDays]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, files]) => {
        const value = {
          files,
          people: new Set<number>(),
          groups: new Set<string>(),
          identified: 0,
          attendances: 0,
          comparable: 0,
        };
        return [day, value] as const;
      }),
  );
  const visits = new Map<number, number>();
  let comparable = 0,
    attendances = 0,
    ambiguous = 0;
  for (const photo of photos) {
    const row = days.get(photo.day)!;
    row.identified++;
    if (photo.ambiguous) ambiguous++;
    for (const person of photo.members) {
      row.people.add(person);
      row.attendances++;
      visits.set(person, (visits.get(person) ?? 0) + 1);
      attendances++;
    }
    if (!photo.comparable) continue;
    comparable++;
    row.comparable++;
    row.groups.add(
      photo.members
        .slice()
        .sort((a, b) => a - b)
        .join(","),
    );
  }
  const people = new Set<number>(),
    groups = new Set<string>();
  const daily: DailyCensus[] = [];
  for (const [day, row] of days) {
    const before = people.size,
      previousGroups = groups.size;
    for (const person of row.people) people.add(person);
    for (const group of row.groups) groups.add(group);
    daily.push({
      day,
      files: row.files,
      identified: row.identified,
      attendances: row.attendances,
      unique: row.people.size || null,
      firstPeople: row.identified ? people.size - before : null,
      comparable: row.comparable,
      groups: row.groups.size || null,
      firstGroups: row.comparable ? groups.size - previousGroups : null,
    });
  }
  const hasPeople = photos.length > 0 || days.size === 0;
  const hasGroups = comparable > 0 || days.size === 0;
  const breakdown: Participation = {
    comparable,
    identified: photos.length,
    ambiguous,
    groups: hasGroups ? groups.size : null,
    // Compare unique sets only; repeating the same picture cannot add links.
    overlapGroups: hasGroups
      ? distinctCaptures([...groups].map((g) => g.split(",").map(Number)))
      : null,
    retakes: hasGroups ? comparable - groups.size : null,
    returningPeople: hasPeople ? [...visits.values()].filter((n) => n > 1).length : null,
    repeatAttendances: hasPeople ? attendances - people.size : null,
    days: daily,
  };
  return { unique: people.size, breakdown };
}
