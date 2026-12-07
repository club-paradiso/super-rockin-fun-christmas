import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_WALL_THEME, WALL_THEMES, defaultWallLook } from "@/config/wall-themes";
import { normalizeLook } from "@/lib/wall/themes";
import { normalizeCameraEngine } from "@/lib/camera-engine/settings";
import { parseCameraEngineStatus } from "@/lib/camera-engine/status";
import { readReviewAlertMinutes } from "@/config/notify";
import { createMemoryBackend, type MemoryBackend } from "./memory-backend";
import type {
  AiUsage,
  AuditEvent,
  EnrollmentCodeRow,
  EventSettings,
  KioskRow,
  ObjectStorage,
  PhotoRow,
  RetentionRun,
  ReviewAlertRow,
  StaffMember,
  StaffPin,
  StorageBackend,
  WallExposure,
  WallShowNow,
} from "./types";

/**
 * Files on disk, for development and a single self-hosted kiosk PC (PATH A on a LAN).
 *
 *   <root>/db.json            all rows (written atomically after every write)
 *   <root>/objects/<path>     image bytes, private (served only through the server)
 *
 * Wraps the memory backend: one serialized operation = one audited mutation + one save, so a
 * change and its audit event are persisted together. Single-process only; not for serverless.
 */
interface DbFile {
  version: 3;
  photos: PhotoRow[];
  kiosks: KioskRow[];
  enrollmentCodes: EnrollmentCodeRow[];
  settings: EventSettings | null;
  staff: StaffMember[];
  /** Hub PIN hashes by staff userId (absent in files written before the hub existed). */
  staffPins?: Record<string, StaffPin>;
  audit: AuditEvent[];
  retentionRuns: RetentionRun[];
  /** Wall rotation (absent in files written before Phase 2-3). */
  wallExposures?: WallExposure[];
  wallShowNow?: WallShowNow[];
  /** AI review usage by day (absent in files written before D95). */
  aiUsage?: AiUsage[];
  /** Review alerts by photo (absent in files written before 2026-11-29). */
  reviewAlerts?: ReviewAlertRow[];
}

/**
 * Wall exposure reports arrive every few seconds. Rewriting the whole file each time is wasteful,
 * so they are saved at most this often; a crash loses at most this much exposure history, which
 * only nudges the rotation order. Every other write is saved immediately.
 */
const LAZY_SAVE_MS = 30_000;

class FileDb {
  private loaded: Promise<void> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private lazyTimer: ReturnType<typeof setTimeout> | null = null;
  readonly mem: MemoryBackend = createMemoryBackend();

  constructor(private readonly file: string) {}

  private async load() {
    let db: Partial<Omit<DbFile, "version">> & { version?: number };
    try {
      db = JSON.parse(await readFile(this.file, "utf8"));
    } catch {
      return; // missing file: start empty
    }
    if (db.version !== 2 && db.version !== 3) return;
    // Phase 2 files (version 2) lack the Phase 3 fields; fill safe defaults.
    for (const p of db.photos ?? []) {
      this.mem.photos.rows.set(p.id, {
        ...p,
        thumbPath: p.thumbPath ?? null,
        // Files written before D137 have no picture hash: those photos are handled as before.
        contentSha256: p.contentSha256 ?? null,
        objectDeletedAt: p.objectDeletedAt ?? null,
        // Files written before D72 have no session video.
        videoMime: p.videoMime ?? null,
        videoBytes: p.videoBytes ?? null,
        // Files written before D86: consent then meant the venue wall only.
        wallPublic: p.wallPublic ?? false,
      });
    }
    for (const k of db.kiosks ?? []) {
      this.mem.kiosks.rows.set(k.id, {
        ...k,
        heartbeatAt: k.heartbeatAt ?? null,
        queueDepth: k.queueDepth ?? null,
        cameraState: k.cameraState ?? null,
        appBuild: k.appBuild ?? null,
        enrolledVia: k.enrolledVia ?? "secret",
        frameRate: k.frameRate ?? null,
        memoryMb: k.memoryMb ?? null,
        // Files written before the camera engine, or a status this build cannot read: none.
        cameraEngine: parseCameraEngineStatus(k.cameraEngine),
      });
    }
    for (const c of db.enrollmentCodes ?? []) this.mem.enrollmentCodes.rows.set(c.id, c);
    // Files written before Phase 2-4b have no opening hours.
    if (db.settings)
      this.mem.settings.value = {
        ...db.settings,
        wallHours: db.settings.wallHours ?? null,
        wallForce: db.settings.wallForce ?? "auto",
        // Files written before D85/D86: the default background, and a wall that is not public.
        wallPublic: db.settings.wallPublic ?? false,
        // Read through the same rule as the database's (a look from before D125 gets the default
        // priority; an unreadable field is reported to /admin, lib/wall/themes.ts).
        wallLook: normalizeLook(
          db.settings.wallLook ?? defaultWallLook(),
          WALL_THEMES,
          DEFAULT_WALL_THEME,
        ),
        // Files written before D95: the default since 2026-11-25 (auto). A stored answer stays.
        moderationMode: db.settings.moderationMode ?? "auto",
        // Files written before looks: on, the default since 2026-11-25. A stored answer stays.
        photoLooks: db.settings.photoLooks ?? true,
        // Files written before 2026-11-27: off, the default. A stored answer stays.
        mobileUpload: db.settings.mobileUpload ?? false,
        // Files written before 2026-12-07: off, the default. A stored answer stays.
        virtualBackdrop: db.settings.virtualBackdrop ?? false,
        // Files written before the camera engine: off. A damaged field reads as its default.
        cameraEngine: normalizeCameraEngine(db.settings.cameraEngine),
        // Files written before 2026-11-29: the default.
        reviewAlertMinutes: readReviewAlertMinutes(db.settings.reviewAlertMinutes),
      };
    for (const m of db.staff ?? []) this.mem.staff.rows.set(m.userId, m);
    for (const [id, pin] of Object.entries(db.staffPins ?? {})) this.mem.staff.pins.set(id, pin);
    this.mem.audit.load(db.audit ?? []);
    this.mem.retentionRuns.runs.push(...(db.retentionRuns ?? []));
    for (const e of db.wallExposures ?? []) this.mem.wall.exposureRows.set(e.photoId, e);
    // A queue saved before D133 has no `askedAt` or `effect`.
    for (const r of db.wallShowNow ?? [])
      this.mem.wall.showNow.set(r.photoId, {
        ...r,
        askedAt: r.askedAt ?? r.requestedAt,
        effect: r.effect ?? null,
        doneAt: r.doneAt ?? null,
      });
    for (const u of db.aiUsage ?? []) this.mem.aiReviews.usage.set(u.day, u);
    for (const a of db.reviewAlerts ?? []) this.mem.reviewAlerts.rows.set(a.photoId, a);
  }

  private serialize(): string {
    const m = this.mem;
    const db: DbFile = {
      version: 3,
      photos: [...m.photos.rows.values()],
      kiosks: [...m.kiosks.rows.values()],
      enrollmentCodes: [...m.enrollmentCodes.rows.values()],
      settings: m.settings.value,
      staff: [...m.staff.rows.values()],
      staffPins: Object.fromEntries(m.staff.pins),
      audit: m.audit.events,
      retentionRuns: m.retentionRuns.runs,
      wallExposures: [...m.wall.exposureRows.values()],
      wallShowNow: [...m.wall.showNow.values()],
      // A month of days is plenty for the overview; older days are dropped on save.
      aiUsage: [...m.aiReviews.usage.values()].sort((a, b) => (a.day < b.day ? -1 : 1)).slice(-31),
      // A photo's alerts are of no use once it was handled; the last few hundred are plenty.
      reviewAlerts: [...m.reviewAlerts.rows.values()]
        .sort((a, b) => (a.lastAttemptAt < b.lastAttemptAt ? -1 : 1))
        .slice(-500),
    };
    return JSON.stringify(db);
  }

  private async save() {
    const json = this.serialize();
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, json);
    await rename(tmp, this.file);
  }

  /** The whole database as it is between two operations (for backups); saves nothing. */
  snapshot(): Promise<string> {
    return this.run(async () => this.serialize(), false);
  }

  /** Serialize every operation; persist after writes (lazy writes: within LAZY_SAVE_MS). */
  run<T>(fn: () => Promise<T>, write: boolean | "lazy"): Promise<T> {
    this.loaded ??= this.load();
    const next = this.queue.then(async () => {
      await this.loaded;
      const result = await fn();
      if (write === true) {
        this.cancelLazy();
        await this.save();
      } else if (write === "lazy" && !this.lazyTimer) {
        this.lazyTimer = setTimeout(() => void this.flush(), LAZY_SAVE_MS);
        this.lazyTimer.unref?.();
      }
      return result;
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Save now if a lazy write is pending. */
  flush(): Promise<void> {
    if (!this.lazyTimer) return this.queue.then(() => undefined);
    return this.run(async () => undefined, true);
  }

  private cancelLazy() {
    if (this.lazyTimer) clearTimeout(this.lazyTimer);
    this.lazyTimer = null;
  }
}

class FileObjectStorage implements ObjectStorage {
  constructor(private readonly root: string) {}
  private resolve(p: string) {
    const full = path.resolve(this.root, p);
    if (!full.startsWith(path.resolve(this.root) + path.sep))
      throw new Error("path escapes storage root");
    return full;
  }
  async put(p: string, data: Uint8Array) {
    const full = this.resolve(p);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, data, { flag: "wx" });
  }
  async get(p: string) {
    try {
      return new Uint8Array(await readFile(this.resolve(p)));
    } catch {
      return null;
    }
  }
  async remove(p: string) {
    await rm(this.resolve(p), { force: true });
  }
}

/**
 * Next.js bundles each route separately, so module-level singletons are duplicated per route.
 * Two FileDb instances on one file would each hold a stale copy and overwrite each other's
 * writes; keep exactly one per file for the whole process.
 */
const registry = ((globalThis as { __ftlFileDbs?: Map<string, FileDb> }).__ftlFileDbs ??=
  new Map());

/**
 * Wrap every method of a repository so it runs serialized; listed methods also persist
 * (`lazy` ones within LAZY_SAVE_MS).
 */
function wrap<T extends object>(
  db: FileDb,
  repo: T,
  writes: (keyof T)[],
  lazy: (keyof T)[] = [],
): T {
  const out = {} as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(Object.getPrototypeOf(repo)) as (keyof T &
    string)[]) {
    const fn = repo[key];
    if (key === "constructor" || typeof fn !== "function") continue;
    out[key] = (...args: unknown[]) =>
      db.run(
        () => (fn as (...a: unknown[]) => Promise<unknown>).apply(repo, args),
        writes.includes(key) ? true : lazy.includes(key) ? "lazy" : false,
      );
  }
  return out as T;
}

export function createLocalBackend(rootDir: string): StorageBackend {
  const file = path.resolve(rootDir, "db.json");
  let db = registry.get(file);
  if (!db) {
    db = new FileDb(file);
    registry.set(file, db);
  }
  const m = db.mem;
  return {
    name: "local",
    photos: wrap(db, m.photos, [
      "insert",
      "update",
      "transition",
      "rotateToken",
      "setThumbPath",
      "setVideo",
      "markObjectsDeleted",
      "setCloud",
    ]),
    objects: new FileObjectStorage(path.join(rootDir, "objects")),
    kiosks: wrap(db, m.kiosks, ["insert", "revoke", "touch", "heartbeat", "update"]),
    enrollmentCodes: wrap(db, m.enrollmentCodes, ["create", "consume"]),
    settings: wrap(db, m.settings, ["update"]),
    staff: wrap(db, m.staff, ["upsert", "setPin"]),
    audit: wrap(db, m.audit, []),
    retentionRuns: wrap(db, m.retentionRuns, ["record"]),
    wall: wrap(db, m.wall, ["requestShowNow"], ["report"]),
    aiReviews: wrap(db, m.aiReviews, ["enqueue", "claim", "complete", "takeBudget"]),
    reviewAlerts: wrap(db, m.reviewAlerts, ["claim", "record"]),
  };
}

/** A consistent copy of `<rootDir>/db.json` as it is right now (lib/ops/backup.ts). */
export function snapshotLocalBackend(rootDir: string): Promise<string> {
  const file = path.resolve(rootDir, "db.json");
  let db = registry.get(file);
  if (!db) {
    db = new FileDb(file);
    registry.set(file, db);
  }
  return db.snapshot();
}

/** Save every pending lazy write (tests, and the hub's shutdown hook). */
export async function flushLocalBackends() {
  await Promise.all([...registry.values()].map((db) => db.flush()));
}

/** Tests only: simulate a process restart (drop in-memory copies; disk stays). */
export function forgetLocalBackendsForTests() {
  registry.clear();
}
