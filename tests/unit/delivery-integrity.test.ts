// @vitest-environment node
import { describe, expect, it } from "vitest";
import { KIOSK_CONFIG } from "@/config/kiosk";
import { createInitialState, kioskReducer, type KioskState } from "@/lib/kiosk/machine";
import { MemoryQueueStore } from "@/lib/offline/queue-store";
import { UploadQueue, type UploadOutcome, type Uploader } from "@/lib/offline/upload-queue";
import { createMemoryBackend } from "@/lib/storage/memory-backend";
import { DuplicateSessionError, PhotoService } from "@/lib/storage/photo-service";
import { hashToken } from "@/lib/storage/token";
import { uuid } from "../helpers/images";

/**
 * 「다른 사람 사진이 나왔다」 (2026-12-05, a report from the venue): the whole delivery chain under
 * faults, with the real pieces — the booth's reducer, the real upload queue, the real
 * PhotoService on the memory backend — and a network between them that the test controls
 * (answers held back, lost, repeated, out of order). No sleeps: every race is forced with a gate.
 *
 * The one question every test asks at the end: does the link on the screen open the picture of
 * the session on the screen, and does every stored session still hold its own picture?
 */

const KIOSK = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const ORIGIN = "https://booth.example";

/** A "JPEG" whose bytes name the guest: any mix-up shows in the bytes that come back. */
function picture(guest: string): Uint8Array {
  const name = new TextEncoder().encode(`guest:${guest}`);
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...name, 0xff, 0xd9]);
}
const guestOf = (bytes: Uint8Array) => new TextDecoder().decode(bytes.slice(4, -2)).slice(6);

type Fault =
  /** The request never reaches the server. */
  | "lost-before"
  /** The server stores the photo; its answer never arrives. */
  | "lost-after"
  /** The server answers 503 without storing. */
  | "503"
  /** The server answers 429 without storing. */
  | "429"
  /** The server stores the photo; the answer waits until the test lets it go. */
  | "hold";

function world() {
  const backend = createMemoryBackend();
  const now = new Date("2026-12-05T10:00:00Z");
  const svc = new PhotoService(backend, { linkTtlHours: 72, retentionDays: 30, now: () => now });
  /** What goes wrong with the next uploads of a session, in order; then nothing. */
  const faults = new Map<string, Fault[]>();
  const held = new Map<string, () => void>();
  const serverCalls = new Map<string, number>();

  async function server(
    sessionId: string,
    data: Uint8Array,
    kioskId = KIOSK,
  ): Promise<UploadOutcome> {
    serverCalls.set(sessionId, (serverCalls.get(sessionId) ?? 0) + 1);
    try {
      const r = await svc.put({
        sessionId,
        kioskId,
        frameId: "film4-cream",
        mime: "image/jpeg",
        data,
      });
      return {
        ok: true,
        result: {
          token: r.token,
          url: `${ORIGIN}/p/${r.token}`,
          expiresAt: r.photo.tokenExpiresAt,
          duplicate: r.duplicate,
        },
      };
    } catch (err) {
      if (err instanceof DuplicateSessionError)
        return { ok: false, kind: "conflict", status: 409, message: "upload failed (409)" };
      throw err;
    }
  }

  const uploader: Uploader = async (entry) => {
    const fault = faults.get(entry.sessionId)?.shift();
    const data = new Uint8Array(entry.data);
    if (fault === "lost-before") return { ok: false, kind: "network", message: "Failed to fetch" };
    if (fault === "503") return { ok: false, kind: "server", status: 503, message: "503" };
    if (fault === "429") return { ok: false, kind: "server", status: 429, message: "429" };
    const outcome = await server(entry.sessionId, data);
    if (fault === "lost-after") return { ok: false, kind: "network", message: "Failed to fetch" };
    if (fault === "hold") await new Promise<void>((release) => held.set(entry.sessionId, release));
    return outcome;
  };

  const queue = new UploadQueue(new MemoryQueueStore(), uploader, { backoffMs: [0] });

  // ── the booth: the real reducer, driven the way components/kiosk/kiosk-app.tsx drives it ──
  let state: KioskState<string> = createInitialState<string>({
    shotCount: KIOSK_CONFIG.shotsPerSession,
    countdownSeconds: 1,
    restSeconds: 0,
  });
  const dispatch = (action: Parameters<typeof kioskReducer<string>>[1]) => {
    state = kioskReducer(state, action);
  };
  /** Every answer the queue ever reported, for counting what was refused as not this session's. */
  const answers: { sessionId: string; shown: boolean }[] = [];
  queue.subscribe((event) => {
    if (event.type === "uploaded" && !event.result.qrPending) {
      const before = state;
      dispatch({
        type: "DELIVERY_SUCCEEDED",
        sessionId: event.sessionId,
        token: event.result.token,
        url: event.result.url,
        expiresAt: event.result.expiresAt,
      });
      answers.push({ sessionId: event.sessionId, shown: state !== before });
    } else if (event.type === "dropped") {
      dispatch({ type: "DELIVERY_FAILED", sessionId: event.sessionId, message: "upload refused" });
    }
  });

  /** A guest walks up, shoots and confirms: the print exists and the upload may start. */
  function guestArrives(): string {
    const sessionId = uuid();
    dispatch({ type: "RESET" });
    dispatch({ type: "OPEN", sessionId });
    dispatch({ type: "CONFIRM_PICK", random: 0 });
    if (state.phase === "options") dispatch({ type: "CONFIRM_OPTIONS", random: 0 });
    dispatch({ type: "CAMERA_READY" });
    for (let i = 0; i < KIOSK_CONFIG.shotsPerSession; i++) {
      while (state.phase === "countdown" || state.phase === "rest") dispatch({ type: "TICK" });
      dispatch({ type: "SHOT_CAPTURED", shot: `${sessionId}:${i}` });
    }
    dispatch({ type: "CONFIRM_SELECTION", askConsent: false });
    expect(state.phase).toBe("delivery");
    return sessionId;
  }

  /** The booth's `deliver()`: persist, then try once. */
  async function deliver(sessionId: string, guest: string) {
    dispatch({ type: "DELIVERY_STARTED", sessionId });
    await queue.enqueue({
      sessionId,
      frameId: "film4-cream",
      mime: "image/jpeg",
      data: picture(guest).slice().buffer,
    });
    const outcome = await queue.deliverNow(sessionId);
    if (!outcome.ok && (outcome.kind === "network" || outcome.kind === "server"))
      dispatch({ type: "DELIVERY_QUEUED", sessionId, reason: "network" });
    return outcome;
  }

  /** The guest a link opens: the bytes the server gives for that token. */
  async function guestBehind(url: string): Promise<string | null> {
    const read = await svc.read(new URL(url).pathname.slice(3));
    return "data" in read ? guestOf(read.data) : null;
  }

  /** What the guest at the booth would get by scanning the screen now (null: no QR up). */
  async function onScreen(): Promise<string | null> {
    return state.delivery.status === "ready" ? guestBehind(state.delivery.url) : null;
  }

  /** Every stored session holds the picture of the guest it was made for. */
  async function everySessionHoldsItsOwn(guests: Map<string, string>) {
    for (const [sessionId, guest] of guests) {
      const row = await backend.photos.findBySessionId(sessionId);
      expect(row, `session of ${guest} is stored`).not.toBeNull();
      const bytes = await backend.objects.get(row!.objectPath);
      expect(guestOf(bytes!)).toBe(guest);
    }
    expect((await backend.photos.list({ limit: 1000 })).length).toBe(guests.size);
  }

  return {
    backend,
    svc,
    queue,
    faults,
    held,
    serverCalls,
    server,
    answers,
    guestArrives,
    deliver,
    guestBehind,
    onScreen,
    everySessionHoldsItsOwn,
    dispatch,
    get state() {
      return state;
    },
  };
}

/** Let queued microtasks and the memory store's promises run. */
const settle = () => new Promise<void>((r) => setTimeout(r, 0));

describe("the link on the screen opens the picture of the session on the screen", () => {
  it("A's upload answers late, during B's session: B's screen never takes A's link", async () => {
    const w = world();
    const a = w.guestArrives();
    w.faults.set(a, ["hold"]);
    const aUpload = w.deliver(a, "A"); // stored on the server; the answer is held back
    await settle();
    expect(w.held.has(a)).toBe(true);

    const b = w.guestArrives(); // A walked away, B started
    expect(w.state.sessionId).toBe(b);
    w.held.get(a)!(); // A's answer arrives now, in the middle of B's session
    await aUpload;
    expect(w.answers).toEqual([{ sessionId: a, shown: false }]);
    expect(w.state.delivery.status).not.toBe("ready");
    expect(await w.onScreen()).toBeNull();

    await w.deliver(b, "B");
    expect(await w.onScreen()).toBe("B");
    await w.everySessionHoldsItsOwn(
      new Map([
        [a, "A"],
        [b, "B"],
      ]),
    );
  });

  it("A and B answer in the wrong order: the screen shows B's own link either way", async () => {
    for (const first of ["a", "b"] as const) {
      const w = world();
      const a = w.guestArrives();
      w.faults.set(a, ["hold"]);
      const aUpload = w.deliver(a, "A");
      await settle();
      const b = w.guestArrives();
      w.faults.set(b, ["hold"]);
      const bUpload = w.deliver(b, "B");
      await settle();
      const order = first === "a" ? [a, b] : [b, a];
      for (const id of order) {
        w.held.get(id)!();
        await settle();
      }
      await Promise.all([aUpload, bUpload]);
      expect(await w.onScreen()).toBe("B");
      expect(w.answers.filter((x) => x.shown)).toEqual([{ sessionId: b, shown: true }]);
    }
  });

  it("A's retry runs after B has shot: A's photo is stored as A's, B's QR is B's", async () => {
    const w = world();
    const a = w.guestArrives();
    w.faults.set(a, ["lost-before", "503"]);
    expect((await w.deliver(a, "A")).ok).toBe(false);
    expect(w.state.delivery.status).toBe("queued");

    const b = w.guestArrives();
    await w.deliver(b, "B");
    expect(await w.onScreen()).toBe("B");

    await w.queue.processDue(true); // 503
    await w.queue.processDue(true); // lands
    expect(await w.onScreen()).toBe("B"); // A's success did not touch B's screen
    expect(w.answers.at(-1)).toEqual({ sessionId: a, shown: false });
    await w.everySessionHoldsItsOwn(
      new Map([
        [a, "A"],
        [b, "B"],
      ]),
    );
  });

  it("stored but the answer is lost: the retry links the same photo, once", async () => {
    const w = world();
    const a = w.guestArrives();
    w.faults.set(a, ["lost-after"]);
    expect((await w.deliver(a, "A")).ok).toBe(false);
    expect(await w.onScreen()).toBeNull(); // no QR was ever made from the lost answer
    const outcome = await w.queue.deliverNow(a);
    expect(outcome.ok && outcome.result.duplicate).toBe(true);
    expect(await w.onScreen()).toBe("A");
    expect((await w.backend.photos.list({ limit: 10 })).length).toBe(1);
    expect(w.serverCalls.get(a)).toBe(2);
  });

  it("429, 503 and a dropped connection in a row: slower, never somebody else's", async () => {
    const w = world();
    const a = w.guestArrives();
    w.faults.set(a, ["429", "503", "lost-before", "lost-after"]);
    await w.deliver(a, "A");
    for (let i = 0; i < 4 && (await w.onScreen()) === null; i++) await w.queue.processDue(true);
    expect(await w.onScreen()).toBe("A");
    expect((await w.backend.photos.list({ limit: 10 })).length).toBe(1);
  });

  it("the same upload sent twice at once is one photo with one working link", async () => {
    const w = world();
    const a = uuid();
    const [x, y] = await Promise.all([w.server(a, picture("A")), w.server(a, picture("A"))]);
    expect(x.ok && y.ok).toBe(true);
    expect((await w.backend.photos.list({ limit: 10 })).length).toBe(1);
    const links = [x, y].flatMap((o) => (o.ok && !o.result.qrPending ? [o.result.url] : []));
    const guests = await Promise.all(links.map((url) => w.guestBehind(url)));
    // The later link replaced the earlier one; whichever still works is A's photo.
    expect(guests.filter((g) => g !== null)).toEqual(["A"]);
  });

  it("another picture under a session that is already stored is refused; the first stays", async () => {
    const w = world();
    const a = w.guestArrives();
    await w.deliver(a, "A");
    const link = w.state.delivery.status === "ready" ? w.state.delivery.url : "";
    // B's picture arrives claiming A's session (what a mixed-up booth would send).
    const clash = await w.server(a, picture("B"));
    expect(clash).toMatchObject({ ok: false, kind: "conflict" });
    expect(await w.guestBehind(link)).toBe("A"); // A's link was not replaced, and still A
    await w.everySessionHoldsItsOwn(new Map([[a, "A"]]));
  });

  it("another kiosk cannot answer for, or take over, a session", async () => {
    const w = world();
    const a = w.guestArrives();
    await w.deliver(a, "A");
    const other = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    expect(await w.server(a, picture("A"), other)).toMatchObject({ ok: false, kind: "conflict" });
    expect(await w.server(a, picture("X"), other)).toMatchObject({ ok: false, kind: "conflict" });
    expect(await w.onScreen()).toBe("A");
  });

  it("a wrong or expired link gives no picture at all, never a neighbour's", async () => {
    const backend = createMemoryBackend();
    let now = new Date("2026-12-05T10:00:00Z");
    const svc = new PhotoService(backend, { linkTtlHours: 72, retentionDays: 30, now: () => now });
    const stored = await Promise.all(
      ["A", "B", "C"].map((g) =>
        svc.put({
          sessionId: uuid(),
          kioskId: KIOSK,
          frameId: "film4-cream",
          mime: "image/jpeg",
          data: picture(g),
        }),
      ),
    );
    // One character off, the hash of a real token, an empty string, a path.
    const real = stored[0]!.token;
    const flipped = (real[0] === "A" ? "B" : "A") + real.slice(1);
    for (const guess of [flipped, hashToken(real).slice(0, 32), "", "../" + real, real + "x"])
      expect(await svc.read(guess)).toMatchObject({ ok: false });
    now = new Date("2026-12-08T10:00:01Z");
    for (const s of stored)
      expect(await svc.read(s.token)).toEqual({ ok: false, reason: "expired" });
  });
});

describe("an outage with a line of guests (the pattern of 2026-12-04 21:10 KST)", () => {
  it("six photos wait, then all go at once: six photos, each its own, one QR — the last guest's", async () => {
    const w = world();
    const guests = new Map<string, string>();
    let last = "";
    for (const g of ["G1", "G2", "G3", "G4", "G5", "G6"]) {
      const id = w.guestArrives();
      guests.set(id, g);
      w.faults.set(id, ["lost-before"]);
      expect((await w.deliver(id, g)).ok).toBe(false);
      expect(await w.onScreen()).toBeNull(); // nobody is shown a QR during the outage
      last = id;
    }
    await w.queue.processDue(true); // the network is back
    expect(w.state.sessionId).toBe(last);
    expect(await w.onScreen()).toBe("G6");
    // Five answers were about guests no longer at the booth: none of them reached the screen.
    expect(w.answers.filter((x) => !x.shown)).toHaveLength(5);
    expect(w.answers.filter((x) => x.shown)).toEqual([{ sessionId: last, shown: true }]);
    await w.everySessionHoldsItsOwn(guests);
  });

  it("the booth is back on the cover when the photos go: no QR appears for anyone", async () => {
    const w = world();
    const guests = new Map<string, string>();
    for (const g of ["G1", "G2", "G3"]) {
      const id = w.guestArrives();
      guests.set(id, g);
      w.faults.set(id, ["lost-before"]);
      await w.deliver(id, g);
    }
    w.dispatch({ type: "RESET" });
    await w.queue.processDue(true);
    expect(w.state.phase).toBe("attract");
    expect(w.state.delivery).toEqual({ status: "idle" });
    expect(w.answers.every((x) => !x.shown)).toBe(true);
    await w.everySessionHoldsItsOwn(guests);
  });
});

describe("a long day", () => {
  it("300 guests one after another, every fifth with a fault: 300 own links, 0 mix-ups", async () => {
    const w = world();
    const guests = new Map<string, string>();
    let wrong = 0;
    const kinds: Fault[][] = [["lost-before"], ["lost-after"], ["503"], ["429", "lost-after"]];
    for (let n = 0; n < 300; n++) {
      const id = w.guestArrives();
      const guest = `guest-${n}`;
      guests.set(id, guest);
      if (n % 5 === 0) w.faults.set(id, [...kinds[(n / 5) % kinds.length]!]);
      await w.deliver(id, guest);
      for (let i = 0; i < 4 && (await w.onScreen()) === null; i++) await w.queue.processDue(true);
      if ((await w.onScreen()) !== guest) wrong++;
    }
    expect(wrong).toBe(0);
    expect(w.answers.filter((x) => x.shown)).toHaveLength(300);
    await w.everySessionHoldsItsOwn(guests);
  });

  it("40 kiosk uploads at the same moment: 40 photos, each link its own picture", async () => {
    const w = world();
    const sessions = Array.from({ length: 40 }, (_, n) => ({ id: uuid(), guest: `k${n}` }));
    const outcomes = await Promise.all(sessions.map((s) => w.server(s.id, picture(s.guest))));
    const seen = await Promise.all(
      outcomes.map((o) => (o.ok && !o.result.qrPending ? w.guestBehind(o.result.url) : null)),
    );
    expect(seen).toEqual(sessions.map((s) => s.guest));
    // The same forty links scanned at once, in another order.
    const again = await Promise.all(
      [...outcomes]
        .reverse()
        .map((o) => (o.ok && !o.result.qrPending ? w.guestBehind(o.result.url) : null)),
    );
    expect(again).toEqual(sessions.map((s) => s.guest).reverse());
  });
});
