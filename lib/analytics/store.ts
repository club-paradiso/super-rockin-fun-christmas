import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AnalyticsEvent } from "./events";
import type { EventType } from "./taxonomy";

/**
 * Where analytics events are kept. Append-only, keyed by event id: inserting an id that is
 * already there changes nothing (that is the deduplication). One store per deployment:
 *  - Supabase (`analytics_events`) on the cloud;
 *  - a JSON file next to db.json on the hub / a local install (written lazily);
 *  - memory in tests.
 * A store never decides anything about a photo: it only keeps rows.
 */
export interface AnalyticsStore {
  readonly name: "memory" | "local" | "supabase";
  /** Stores what is new. `duplicates` = ids that were already stored. */
  insert(events: AnalyticsEvent[]): Promise<{ inserted: number; duplicates: number }>;
  /** Events whose `occurredAt` is in [from, to), oldest first, at most `limit`. */
  list(fromIso: string, toIso: string, limit: number): Promise<AnalyticsEvent[]>;
  /** Removes events that occurred before `beforeIso` (raw-event retention). Returns how many. */
  purgeBefore(beforeIso: string): Promise<number>;
  /** Photo ids of the events of one type that occurred from `sinceIso` on (「촬영 인원」, D150). */
  photoIdsOfType(type: EventType, sinceIso: string): Promise<Set<string>>;
  /** For Data Quality: rows kept, the newest `receivedAt`, the oldest `occurredAt`. */
  summary(): Promise<{
    rows: number;
    lastReceivedAt: string | null;
    firstOccurredAt: string | null;
  }>;
}

export class MemoryAnalyticsStore implements AnalyticsStore {
  readonly name: "memory" | "local" = "memory";
  protected readonly rows = new Map<string, AnalyticsEvent>();

  async insert(events: AnalyticsEvent[]) {
    let inserted = 0;
    let duplicates = 0;
    for (const e of events) {
      if (this.rows.has(e.id)) duplicates++;
      else {
        this.rows.set(e.id, e);
        inserted++;
      }
    }
    if (inserted) this.changed();
    return { inserted, duplicates };
  }

  async list(fromIso: string, toIso: string, limit: number) {
    const from = Date.parse(fromIso);
    const to = Date.parse(toIso);
    const out: AnalyticsEvent[] = [];
    for (const e of this.rows.values()) {
      const t = Date.parse(e.occurredAt);
      if (t >= from && t < to) out.push(e);
    }
    out.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id));
    return out.slice(0, limit);
  }

  async purgeBefore(beforeIso: string) {
    const before = Date.parse(beforeIso);
    let n = 0;
    for (const [id, e] of this.rows) {
      if (Date.parse(e.occurredAt) < before) {
        this.rows.delete(id);
        n++;
      }
    }
    if (n) this.changed();
    return n;
  }

  async photoIdsOfType(type: EventType, sinceIso: string) {
    const since = Date.parse(sinceIso);
    const out = new Set<string>();
    for (const e of this.rows.values())
      if (e.type === type && e.photoId && Date.parse(e.occurredAt) >= since) out.add(e.photoId);
    return out;
  }

  async summary() {
    let last: string | null = null;
    let first: string | null = null;
    for (const e of this.rows.values()) {
      if (!last || e.receivedAt > last) last = e.receivedAt;
      if (!first || e.occurredAt < first) first = e.occurredAt;
    }
    return { rows: this.rows.size, lastReceivedAt: last, firstOccurredAt: first };
  }

  /** Hook for the file store. */
  protected changed() {}
}

/**
 * The hub's store: memory, saved to `<dataDir>/analytics.json` at most every few seconds and
 * loaded at start. A crash loses at most those seconds of events, and the booth resends what was
 * not acknowledged, so the loss is bounded to server-side events. Never blocks a request.
 */
export class FileAnalyticsStore extends MemoryAnalyticsStore {
  override readonly name = "local" as const;
  private loaded: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private saving: Promise<void> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly saveEveryMs = 5_000,
  ) {
    super();
  }

  private load() {
    this.loaded ??= (async () => {
      try {
        const data = JSON.parse(await readFile(this.file, "utf8")) as {
          version?: number;
          events?: AnalyticsEvent[];
        };
        if (data.version === 1 && Array.isArray(data.events))
          for (const e of data.events) if (e && typeof e.id === "string") this.rows.set(e.id, e);
      } catch {
        // Missing or unreadable: start empty (the photos themselves are unaffected).
      }
    })();
    return this.loaded;
  }

  override async insert(events: AnalyticsEvent[]) {
    await this.load();
    return super.insert(events);
  }
  override async list(fromIso: string, toIso: string, limit: number) {
    await this.load();
    return super.list(fromIso, toIso, limit);
  }
  override async purgeBefore(beforeIso: string) {
    await this.load();
    return super.purgeBefore(beforeIso);
  }
  override async summary() {
    await this.load();
    return super.summary();
  }
  override async photoIdsOfType(type: EventType, sinceIso: string) {
    await this.load();
    return super.photoIdsOfType(type, sinceIso);
  }

  protected override changed() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.saving = this.saving.then(() => this.save()).catch(() => undefined);
    }, this.saveEveryMs);
    this.timer.unref?.();
  }

  /** Writes now (tests, shutdown). */
  async flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.saving;
    await this.save();
  }

  private async save() {
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ version: 1, events: [...this.rows.values()] }));
    await rename(tmp, this.file);
  }
}
