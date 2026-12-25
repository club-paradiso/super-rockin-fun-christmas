import { createHash } from "node:crypto";
import { PEOPLE_CONFIG } from "@/config/people";
import type { PhotoMime, PhotoRow } from "@/lib/storage/types";
import { unavailableForCount } from "./availability";
import { peopleOfPhoto } from "./decode";
import type { FaceCounter } from "./detector";

/**
 * 「촬영 인원」 (D150): counts the people in stored photos, a few at a time, in the background.
 *
 * - Reads a stored picture the way the AI review does (the private bucket, through the backend),
 *   checks it is the row's picture (SHA-256, D137), cuts it into its shots with the frame's own
 *   slots (`prepareStoredPhotoShots`) and asks the face counter how many faces each shot shows.
 * - Keeps ONE number per photo: the most faces any shot shows. Never a box, a face, a crop, a
 *   landmark or anything that tells one person from another; nothing is written but the count.
 * - Never changes a photo, its consent, its review or the wall. The result is an analytics event
 *   with a deterministic id, so two instances counting the same photo store it once.
 * - A photo that cannot be looked at (image already deleted, unknown frame, a picture that is
 *   not the row's) is not counted and is shown as such; it is never a 0.
 */

export interface PeopleResult {
  photo: PhotoRow;
  people: number;
  /** Shots the photo has. */
  shots: number;
  /** Shots the counter could look at. */
  looked: number;
}

export interface PeopleDeps {
  listPhotos(
    sinceIso: string,
    beforeIso: string,
    limit: number,
    afterId?: string,
  ): Promise<PhotoRow[]>;
  getObject(path: string): Promise<Uint8Array | null>;
  prepare(
    data: Uint8Array,
    mime: PhotoMime,
    frameId: string,
  ): Promise<{ data: Uint8Array }[] | null>;
  counter: FaceCounter;
  /** Photo ids that already have a count (the analytics store). */
  counted(sinceIso: string): Promise<Set<string>>;
  /** Stores one result. Throws when it was not stored (the photo is tried again later). */
  record(result: PeopleResult): Promise<void>;
  now(): number;
  log(
    event: string,
    fields: Record<string, string | number | boolean | null>,
    level?: "info" | "warn",
  ): void;
}

export interface PeopleProcessStatus {
  /** When this process last looked for photos to count (ISO), null when it never has. */
  lastRunAt: string | null;
  /** The model could not be loaded on the last try: its code (model_missing, …). */
  modelError: string | null;
  /** Photos this process could not count, by reason (tried again after `retryAfterMs`). */
  skipped: Partial<Record<SkipReason, number>>;
}

export type SkipReason = "no_image" | "integrity" | "frame" | "no_shot" | "error" | "timeout";

const PAGE = 500;

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    (t as { unref?: () => void }).unref?.();
    work.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

export class PeopleCountService {
  private counted: Set<string> | null = null;
  private countedAt = 0;
  private readonly skipped = new Map<string, { at: number; reason: SkipReason }>();
  private running: Promise<{ counted: number; skipped: number }> | null = null;
  private modelError: string | null = null;
  private lastRunAt: number | null = null;

  constructor(private readonly deps: PeopleDeps) {}

  /** Photos that could not be counted, by reason (for /admin/analytics, this process only). */
  skippedSummary(): Partial<Record<SkipReason, number>> {
    const out: Partial<Record<SkipReason, number>> = {};
    for (const { reason } of this.skipped.values()) out[reason] = (out[reason] ?? 0) + 1;
    return out;
  }

  /** What this process saw: for /admin/analytics (another instance may have seen other things). */
  processStatus(): PeopleProcessStatus {
    return {
      lastRunAt: this.lastRunAt === null ? null : new Date(this.lastRunAt).toISOString(),
      modelError: this.modelError,
      skipped: this.skippedSummary(),
    };
  }

  /**
   * One run at a time per process; a second caller shares the run in progress. With a
   * `deadline` (ms since the epoch) a photo after the first starts only if its whole time limit
   * fits before it, so a run never outlasts the request that asked for it.
   */
  processDue(limit: number = PEOPLE_CONFIG.sweep.batch, deadline?: number) {
    this.running ??= this.run(limit, deadline).finally(() => (this.running = null));
    return this.running;
  }

  private async countedIds(sinceIso: string) {
    const now = this.deps.now();
    if (!this.counted || now - this.countedAt > PEOPLE_CONFIG.sweep.refreshCountedMs) {
      const fresh = await this.deps.counted(sinceIso);
      // Keep what this process stored since the last read (the store may lag a moment).
      for (const id of this.counted ?? []) fresh.add(id);
      this.counted = fresh;
      this.countedAt = now;
    }
    return this.counted;
  }

  /** Newest first: today's photos are on the page staff look at. */
  private async due(limit: number): Promise<PhotoRow[]> {
    const now = this.deps.now();
    const lookback = now - PEOPLE_CONFIG.sweep.lookbackDays * 86_400_000;
    const done = await this.countedIds(new Date(lookback).toISOString());
    // The whole lookback every time (2026-12-21): runs are scheduled or asked for, and each one
    // drains everything waiting, old photos included (a recent-hours window here left a backlog
    // older than that untouched between two full scans).
    const since = new Date(lookback).toISOString();
    const eligible = (p: PhotoRow) => {
      if (done.has(p.id) || unavailableForCount(p, now)) return false;
      const skip = this.skipped.get(p.id);
      return !skip || now - skip.at >= PEOPLE_CONFIG.sweep.retryAfterMs;
    };
    const before = new Date(now + 60_000).toISOString();
    const newest = await this.deps.listPhotos(since, before, PAGE);
    const recent = newest.filter(eligible);
    if (recent.length >= limit || newest.length < PAGE) return recent.slice(0, limit);

    // An exclusive created_at cursor loses rows when a full page ends in a tie.
    // Once the newest page is drained, walk the UUID index instead. Keep only
    // the newest pending batch in memory, independent of the backend page size.
    const out: PhotoRow[] = [];
    let afterId = "";
    for (;;) {
      const page = await this.deps.listPhotos(since, before, PAGE, afterId);
      if (!page.length) break;
      for (const p of page) {
        if (p.id <= afterId) throw new Error("invalid photo cursor");
        afterId = p.id;
        if (eligible(p)) out.push(p);
      }
      out.sort(
        (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id),
      );
      if (out.length > limit) out.length = limit;
    }
    return out;
  }

  private skip(photo: PhotoRow, reason: SkipReason) {
    this.skipped.set(photo.id, { at: this.deps.now(), reason });
    this.deps.log("people_count_skipped", { photoId: photo.id, reason }, "warn");
  }

  private async run(limit: number, deadline?: number) {
    let counted = 0;
    let skipped = 0;
    this.lastRunAt = this.deps.now();
    const due = await this.due(limit);
    if (!due.length) return { counted, skipped };
    // The model loads outside any photo's time limit: a slow first load (WASM on a busy machine)
    // must not mark a photo as skipped for an hour. A model that cannot load skips nobody: the
    // photos wait for the next sweep, and the reason is logged as a code.
    try {
      await this.deps.counter.ready?.();
    } catch (err) {
      const code = err instanceof Error && /^model_/.test(err.message) ? err.message : "model_load";
      this.modelError = code;
      this.deps.log("people_count_model_failed", { code }, "warn");
      return { counted, skipped };
    }
    this.modelError = null;
    for (const [i, photo] of due.entries()) {
      if (
        i > 0 &&
        deadline !== undefined &&
        this.deps.now() + PEOPLE_CONFIG.sweep.photoTimeoutMs > deadline
      )
        break;
      const r = await this.countOne(photo);
      if (r) counted++;
      else skipped++;
    }
    return { counted, skipped };
  }

  /** One photo. Null when it was not counted (the reason is kept and logged as a code). */
  async countOne(photo: PhotoRow): Promise<PeopleResult | null> {
    let result: PeopleResult | null | SkipReason;
    try {
      result = await withTimeout(this.look(photo), PEOPLE_CONFIG.sweep.photoTimeoutMs);
    } catch (err) {
      result = (err as Error).message === "timeout" ? "timeout" : "error";
    }
    if (typeof result === "string" || result === null) {
      this.skip(photo, result ?? "error");
      return null;
    }
    try {
      await this.deps.record(result);
    } catch {
      this.skip(photo, "error");
      return null;
    }
    this.counted?.add(photo.id);
    this.skipped.delete(photo.id);
    return result;
  }

  private async look(photo: PhotoRow): Promise<PeopleResult | SkipReason> {
    if (unavailableForCount(photo, this.deps.now())) return "no_image";
    const data = await this.deps.getObject(photo.objectPath);
    if (!data) return "no_image";
    if (
      photo.contentSha256 &&
      createHash("sha256").update(data).digest("hex") !== photo.contentSha256
    )
      return "integrity";
    const shots = await this.deps.prepare(data, photo.mime, photo.frameId);
    if (!shots) return "frame";
    if (!shots.length) return "no_shot";
    const counts: (number | null)[] = [];
    for (const shot of shots) {
      try {
        counts.push(await this.deps.counter.countShot(shot.data));
      } catch {
        counts.push(null);
      }
    }
    const people = peopleOfPhoto(counts);
    if (people === null) return "error";
    return {
      photo,
      people,
      shots: shots.length,
      looked: counts.filter((n) => n !== null).length,
    };
  }
}
