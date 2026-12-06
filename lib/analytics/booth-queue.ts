import type { EventType } from "./taxonomy";

/**
 * The booth's analytics outbox: events wait here (in localStorage, so a reload or a crash keeps
 * them) until a heartbeat carries them and the server acknowledges their ids. Bounded: past
 * `max`, the oldest speed samples go first, then the oldest of anything; the drops are counted
 * and reported, never silent. Every storage error falls back to memory. Nothing here can throw
 * into the booth.
 */

export interface QueuedEvent {
  id: string;
  type: EventType;
  /** The booth's Date.now() when it happened. */
  at: number;
  seq: number;
  session: string | null;
  meta: Record<string, string | number | boolean>;
}

export interface KeyValue {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const QUEUE_KEY = "ftl.analytics.v1";

export class BoothAnalyticsQueue {
  private items: QueuedEvent[] = [];
  private seq = 0;
  private dropped = 0;
  private enabled = true;

  constructor(
    private readonly storage: KeyValue | null,
    private readonly max: number,
    private readonly now: () => number = () => Date.now(),
    private readonly uuid: () => string = () => crypto.randomUUID(),
  ) {
    try {
      const raw = storage?.getItem(QUEUE_KEY);
      const parsed = raw ? (JSON.parse(raw) as { items?: QueuedEvent[]; dropped?: number }) : null;
      if (parsed && Array.isArray(parsed.items)) this.items = parsed.items.slice(-max);
      if (parsed && typeof parsed.dropped === "number") this.dropped = parsed.dropped;
    } catch {
      this.items = [];
    }
  }

  /** The server said analytics is off: stop recording and forget what is queued. */
  setEnabled(on: boolean) {
    this.enabled = on;
    if (!on && this.items.length) {
      this.items = [];
      this.save();
    }
  }

  push(type: EventType, session: string | null, meta: QueuedEvent["meta"] = {}) {
    if (!this.enabled) return;
    try {
      this.items.push({ id: this.uuid(), type, at: this.now(), seq: this.seq++, session, meta });
      while (this.items.length > this.max) {
        const perf = this.items.findIndex((e) => e.type === "perf_sample");
        this.items.splice(perf >= 0 ? perf : 0, 1);
        this.dropped++;
      }
      this.save();
    } catch {
      // A broken uuid source or storage: the guest goes on, the event is simply not kept.
    }
  }

  /** What the next heartbeat carries (oldest first). */
  peek(limit: number): QueuedEvent[] {
    return this.items.slice(0, limit);
  }

  /** The server stored (or refused for good) these ids: forget them. */
  ack(ids: readonly string[]) {
    if (!ids.length) return;
    const done = new Set(ids.map((id) => id.toLowerCase()));
    const before = this.items.length;
    this.items = this.items.filter((e) => !done.has(e.id.toLowerCase()));
    if (this.items.length !== before) this.save();
  }

  /** Drops since the last report, then counted from zero. */
  takeDropped(): number {
    const n = this.dropped;
    if (n) {
      this.dropped = 0;
      this.save();
    }
    return n;
  }

  get size() {
    return this.items.length;
  }

  private save() {
    try {
      this.storage?.setItem(
        QUEUE_KEY,
        JSON.stringify({ items: this.items, dropped: this.dropped }),
      );
    } catch {
      // Full or private mode: the queue lives in memory until the page closes.
    }
  }
}
