import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { OFFERED_CARDS, defaultOptions } from "../config/frames/v2";
import { PORT } from "./env";
import {
  confirmFrame,
  enrollKiosk,
  openPicker,
  selectDefaultPhotos,
  SHOOT_TIMEOUT,
  startSession,
  toConsent,
  type CardOptions,
} from "./helpers";
import { expectSoundLayout } from "./layout-check";
import { startSideServer } from "./side-server";

/**
 * The booth without a server (/booth, D155). It is served here by a `next start` that has NO
 * setting: no secret, no store, no address. Everything the page sends is recorded twice, by the
 * browser (requests, sockets) and inside the page (each API that could send), because "the button
 * is hidden" is not the claim: nothing leaves the device.
 */

const LEGACY_UA =
  "Mozilla/5.0 (iPad; CPU OS 15_8_8 like Mac OS X) AppleWebKit/605.1.15 " +
  "(KHTML, like Gecko) Version/15.8 Mobile/15E148 Safari/604.1";
const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 " +
  "(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const KAKAO_UA =
  "Mozilla/5.0 (Linux; Android 15; SM-S921N; wv) AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36 KAKAOTALK 11.2.0";

let server: Awaited<ReturnType<typeof startSideServer>>;
test.beforeAll(async () => {
  server = await startSideServer(PORT + 5);
});
test.afterAll(async () => {
  await server?.stop();
});

interface Sent {
  kind: string;
  url: string;
}

/** Records every way out of the page. Call before `goto`. */
async function watch(context: BrowserContext) {
  const requests: { method: string; url: string }[] = [];
  const sockets: string[] = [];
  const inPage: Sent[] = [];
  context.on("request", (r) => {
    if (/^https?:/.test(r.url())) requests.push({ method: r.method(), url: r.url() });
  });
  context.on("page", (p) => p.on("websocket", (ws) => sockets.push(ws.url())));
  await context.exposeBinding("__sent", (_source, kind: string, url: string) => {
    inPage.push({ kind, url });
  });
  await context.addInitScript(() => {
    const w = window as unknown as Record<string, unknown> & {
      __sent: (kind: string, url: string) => void;
    };
    const tell = (kind: string, url: unknown) =>
      w.__sent(kind, String(url instanceof Request ? url.url : url));
    const realFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      tell(`fetch ${method}`, input);
      return realFetch(input, init);
    };
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
      tell("xhr", args[1]);
      return (open as (...a: unknown[]) => void).apply(this, args);
    } as typeof open;
    const beacon = navigator.sendBeacon?.bind(navigator);
    if (beacon)
      navigator.sendBeacon = (url, data) => {
        tell("beacon", url);
        return beacon(url, data);
      };
    for (const name of [
      "WebSocket",
      "EventSource",
      "RTCPeerConnection",
      "webkitRTCPeerConnection",
    ]) {
      const Real = w[name] as (new (...a: unknown[]) => object) | undefined;
      if (!Real) continue;
      w[name] = new Proxy(Real, {
        construct(target, args) {
          tell(name, args[0] ?? "");
          return new target(...args);
        },
      });
    }
  });
  return {
    /** Fails on anything but a same-origin GET of a static file or of the page itself. */
    expectNothingSent() {
      const bad = requests.filter(({ method, url }) => {
        const u = new URL(url);
        return method !== "GET" || u.origin !== server.origin || u.pathname.startsWith("/api");
      });
      expect(bad, "requests that are not same-origin static GETs").toEqual([]);
      expect(sockets, "WebSockets").toEqual([]);
      const badCalls = inPage.filter(
        ({ kind, url }) =>
          kind !== "fetch GET" ||
          !/^\/(?:looks|frames)\//.test(new URL(url, server.origin).pathname) ||
          new URL(url, server.origin).origin !== server.origin,
      );
      expect(badCalls, "calls to an API that can send").toEqual([]);
      return { requests: requests.length, fetches: inPage.length };
    },
  };
}

/** Everything this origin keeps in the browser. */
async function storage(page: Page) {
  const inPage = await page.evaluate(async () => {
    const databases: Record<string, Record<string, unknown[]>> = {};
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(name!);
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      databases[name!] = {};
      for (const store of db.objectStoreNames)
        databases[name!]![store] = await new Promise((resolve, reject) => {
          const all = db.transaction(store).objectStore(store).getAll();
          all.onsuccess = () => resolve(all.result);
          all.onerror = () => reject(all.error);
        });
      db.close();
    }
    return {
      local: { ...localStorage },
      session: { ...sessionStorage },
      databases,
      caches: "caches" in window ? await caches.keys() : [],
      workers: (await navigator.serviceWorker?.getRegistrations())?.length ?? 0,
    };
  });
  return { ...inPage, cookies: (await page.context().cookies()).map((c) => c.name) };
}

/** Not a person's: which handwriting was drawn last, and whether the sound is off. */
const ALLOWED_KEYS = ["ftl.lastHandFont", "ftl.boothMuted"];
/** Which renderer a "desktop site" iPad needs (/booth/probe): "modern" or "legacy", no more. */
const ALLOWED_COOKIES = ["ftl_kiosk_probe"];

async function openBooth(page: Page, query = "?camera=mock") {
  // The booth says on the console what it could not load or draw.
  page.on("console", (m) => {
    if (/^\[(?:frame-kit|looks|kiosk)/.test(m.text())) console.log(m.text());
  });
  await page.goto(`${server.origin}/booth${query}`);
  await expect(page.locator(".kiosk-root")).toHaveAttribute("data-mode", "local");
  await expect(page.getByTestId("screen-attract")).toBeVisible();
}

async function shoot(page: Page, card?: string, options?: CardOptions) {
  await startSession(page, card, options);
  await expect(page.getByTestId("screen-select")).toBeVisible({ timeout: SHOOT_TIMEOUT });
  await selectDefaultPhotos(page);
  await expect(page.getByTestId("screen-save")).toBeVisible();
  await expect(page.getByTestId("final-image")).toBeVisible();
  await expect(page.getByTestId("final-image")).toHaveAttribute("data-art", "complete");
  await expect(page.getByTestId("save-photo")).toBeEnabled();
}

async function saveFile(page: Page, button: "save-photo" | "save-video") {
  const waiting = page.waitForEvent("download");
  await page.getByTestId(button).click();
  const download = await waiting;
  return { name: download.suggestedFilename(), bytes: await readFile((await download.path())!) };
}

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const hasVideo = (page: Page) => page.evaluate(() => typeof MediaRecorder === "function");

test("start to 「다음 사람」: nothing is sent and nothing is stored", async ({ page, context }) => {
  test.setTimeout(120_000);
  const sent = await watch(context);
  // `context.on("page")` misses a page made before it: this one's sockets.
  const sockets: string[] = [];
  page.on("websocket", (ws) => sockets.push(ws.url()));
  await openBooth(page);
  const before = await storage(page);
  expect({ ...before, cookies: [] }).toEqual({
    local: {},
    session: {},
    databases: {},
    caches: [],
    workers: 0,
    cookies: [],
  });
  expect(before.cookies.filter((name) => !ALLOWED_COOKIES.includes(name))).toEqual([]);
  // What needs a server is not there.
  await expect(page.getByTestId("start-mobile")).toHaveCount(0);
  await shoot(page);
  await expect(page.getByTestId("screen-consent")).toHaveCount(0);
  await expect(page.getByTestId("qr-code")).toHaveCount(0);
  await expect(page.getByTestId("save-privacy")).toContainText(
    "사진은 이 기기 안에서만 만들어져요. 서버로 보내지 않아요.",
  );
  await expect(page.getByTestId("save-privacy")).toContainText("저장한 파일은 이 기기에 남아요");

  const photo = await saveFile(page, "save-photo");
  expect(photo.name).toMatch(/^studio-shalom-\d{8}-\d{6}\.jpg$/);
  const meta = await sharp(photo.bytes).metadata();
  expect([meta.format, meta.width, meta.height]).toEqual(["jpeg", 1200, 3600]);
  // No location or device data either.
  expect(meta.exif).toBeUndefined();

  if (await hasVideo(page)) {
    await expect(page.getByTestId("save-video")).toBeVisible({ timeout: 20_000 });
    const video = await saveFile(page, "save-video");
    expect(video.name).toMatch(/\.(?:mp4|webm)$/);
    expect(video.bytes.length).toBeGreaterThan(10_000);
    const webm = video.bytes.subarray(0, 4).toString("hex") === "1a45dfa3";
    const mp4 = video.bytes.subarray(4, 8).toString("latin1") === "ftyp";
    expect(webm || mp4).toBe(true);
  }
  const during = await storage(page);
  // Saved: the next guest needs no question.
  await page.getByTestId("save-next").click();
  await expect(page.getByTestId("confirm-unsaved")).toHaveCount(0);
  await expect(page.getByTestId("screen-attract")).toBeVisible();
  await expect(page.getByTestId("final-image")).toHaveCount(0);
  const after = await storage(page);
  // Leaving the page is the last moment something could be sent (beacons).
  await page.goto("about:blank");
  await page.waitForTimeout(500);

  for (const kept of [during, after]) {
    expect(Object.keys(kept.local).filter((k) => !ALLOWED_KEYS.includes(k))).toEqual([]);
    expect({ ...kept, local: {} }).toEqual(before);
  }
  expect(sockets).toEqual([]);
  const counts = sent.expectNothingSent();
  console.log(
    `[local-booth] ${counts.requests} requests, all same-origin static GETs; ` +
      `${counts.fetches} fetch calls, all looks/frames; /api 0; stored keys: ` +
      JSON.stringify(Object.keys(after.local)),
  );
  // The server's side of it: no route of the app was called, and the page asked it for no setting.
  expect(server.log()).not.toContain('"/api');
});

test("the browser itself refuses to send: the page's policy", async ({ page }) => {
  const response = await page.goto(`${server.origin}/booth?camera=mock`);
  const policy = response!.headers()["content-security-policy"]!;
  expect(policy).toContain("default-src 'none'");
  expect(policy).toContain("form-action 'none'");
  await expect(page.getByTestId("screen-attract")).toBeVisible();
  const reached: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" || r.url().includes("/api/")) reached.push(r.url());
  });
  const outcome = await page.evaluate(async () => {
    const blocked: string[] = [];
    document.addEventListener("securitypolicyviolation", (e) => blocked.push(e.blockedURI));
    const tried = await Promise.all(
      ["/api/photos", "https://example.com/collect"].map((url) =>
        fetch(url, { method: "POST", body: "x" }).then(
          () => "sent",
          () => "refused",
        ),
      ),
    );
    navigator.sendBeacon?.("/api/photos", "x");
    await new Promise((r) => setTimeout(r, 300));
    return { tried, blocked: blocked.length };
  });
  expect(outcome.tried).toEqual(["refused", "refused"]);
  expect(outcome.blocked).toBeGreaterThanOrEqual(2);
  expect(reached).toEqual([]);
  // Only this page: the others are served as before.
  for (const path of ["/kiosk", "/wall", "/admin/login"]) {
    const other = await page.request.get(`http://127.0.0.1:${PORT}${path}`);
    expect(other.headers()["content-security-policy"], path).toBeUndefined();
  }
});

test("with the network gone after loading, a guest still shoots and saves", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await openBooth(page);
  await expect(page.locator(".kiosk-root")).toHaveAttribute("data-offline-ready", "true", {
    timeout: 30_000,
  });
  const failed: string[] = [];
  page.on("requestfailed", (r) => failed.push(r.url()));
  await context.setOffline(true);
  // Another card than the marked one: its art must be there already.
  await shoot(page, "meme4");
  const photo = await saveFile(page, "save-photo");
  expect((await sharp(photo.bytes).metadata()).format).toBe("jpeg");
  // And the next guest, with another frame, in the same dead network.
  await page.getByTestId("save-next").click();
  await shoot(page, "check2");
  await saveFile(page, "save-photo");
  expect(failed.filter((url) => !url.startsWith("blob:"))).toEqual([]);
});

test("the saved file is the event booth's print, byte for byte", async ({ browser }) => {
  test.setTimeout(240_000);
  // One still picture as the camera, one handwriting, one day: what is left is the booth itself.
  const still = () => {
    Math.random = () => 0.5;
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 1280;
      canvas.height = 720;
      const ctx = canvas.getContext("2d")!;
      const draw = () => {
        for (let x = 0; x < 16; x++)
          for (let y = 0; y < 9; y++) {
            ctx.fillStyle = `rgb(${x * 16}, ${y * 28}, ${(x * y) % 255})`;
            ctx.fillRect(x * 80, y * 80, 80, 80);
          }
      };
      draw();
      setInterval(draw, 60);
      return canvas.captureStream(15);
    };
  };
  const run = async (mode: "event" | "local", card: string, options: CardOptions) => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      baseURL: `http://127.0.0.1:${PORT}`,
    });
    try {
      const page = await context.newPage();
      if (mode === "event") {
        await enrollKiosk(page);
        await page.addInitScript(still);
        await page.goto("/kiosk");
        await startSession(page, card, options);
        await expect(page.getByTestId("screen-select")).toBeVisible({ timeout: SHOOT_TIMEOUT });
        await toConsent(page);
        const bytes = await page
          .getByTestId("final-image")
          .evaluate(async (img: HTMLImageElement) =>
            Array.from(new Uint8Array(await (await fetch(img.src)).arrayBuffer())),
          );
        return Buffer.from(bytes);
      }
      await page.addInitScript(still);
      await openBooth(page, "");
      await shoot(page, card, options);
      return (await saveFile(page, "save-photo")).bytes;
    } finally {
      await context.close();
    }
  };
  for (const [card, options] of [
    ["film", { color: "sepia" }],
    ["polaroid1", { caption: "circle" }],
  ] as [string, CardOptions][]) {
    const [event, local] = [await run("event", card, options), await run("local", card, options)];
    const size = async (b: Buffer) => {
      const m = await sharp(b).metadata();
      return [m.format, m.width, m.height];
    };
    expect(await size(local), card).toEqual(await size(event));
    expect(sha(local), `${card}: same picture`).toBe(sha(event));
  }
});

/**
 * Follows the camera's picture through the page: a canvas that a <video>, or a canvas that already
 * holds the guest, was drawn into (2D, pixels or WebGL) holds the guest too. The sample pictures of
 * the picker and the options screen are cached on purpose and are nobody's.
 */
function followThePicture() {
  const w = window as unknown as { __urls: Set<string>; __guest: Set<HTMLCanvasElement> };
  w.__urls = new Set();
  w.__guest = new Set();
  const pixels = new WeakSet<object>();
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (obj: Blob | MediaSource) => {
    const url = create(obj);
    w.__urls.add(url);
    return url;
  };
  URL.revokeObjectURL = (url: string) => {
    w.__urls.delete(url);
    revoke(url);
  };
  const guests = (source: unknown) =>
    source instanceof HTMLVideoElement ||
    (source instanceof HTMLCanvasElement && w.__guest.has(source)) ||
    (source instanceof HTMLImageElement && source.src.startsWith("blob:")) ||
    (typeof source === "object" && source !== null && pixels.has(source));
  type Draw = (this: { canvas: HTMLCanvasElement }, ...args: unknown[]) => unknown;
  const into = (proto: object, method: string) => {
    const methods = proto as Record<string, Draw>;
    const real = methods[method]!;
    methods[method] = function (...args) {
      if (args.some(guests)) w.__guest.add(this.canvas);
      return real.apply(this, args);
    };
  };
  into(CanvasRenderingContext2D.prototype, "drawImage");
  into(CanvasRenderingContext2D.prototype, "putImageData");
  into(WebGLRenderingContext.prototype, "texImage2D");
  const read = CanvasRenderingContext2D.prototype.getImageData;
  CanvasRenderingContext2D.prototype.getImageData = function (...args) {
    const data = read.apply(this, args);
    if (w.__guest.has(this.canvas)) {
      pixels.add(data);
      pixels.add(data.data);
    }
    return data;
  };
}

/** Each kind of in-page address, opened as the booth opens its art ("hangs": over 3 s). */
async function openablePictures() {
  const soon = <T>(work: Promise<T>) =>
    Promise.race([work, new Promise<string>((r) => setTimeout(() => r("hangs"), 3000))]);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 8;
  canvas.getContext("2d")!.fillRect(0, 0, 8, 8);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"></svg>';
  const png = canvas.toDataURL("image/png");
  const bytes = Uint8Array.from(atob(png.split(",")[1]!), (c) => c.charCodeAt(0));
  const kinds = {
    svg: [new Blob([svg], { type: "image/svg+xml" }), `data:image/svg+xml,${encodeURI(svg)}`],
    png: [new Blob([bytes], { type: "image/png" }), png],
  } as const;
  const out: string[] = [];
  for (const [kind, [blob, data]] of Object.entries(kinds)) {
    const read = await soon(
      new Promise<string>((r) => {
        const reader = new FileReader();
        reader.onload = () => r("load");
        reader.onerror = () => r(String(reader.error?.name));
        reader.readAsDataURL(blob);
      }),
    );
    out.push(`${kind} FileReader: ${read}`);
    for (const [scheme, src] of [
      ["blob", URL.createObjectURL(blob)],
      ["data", data],
    ] as const) {
      const img = new Image();
      img.src = src;
      const decoded = img.decode().then(
        () => "decodes",
        (e: Error) => e.name,
      );
      out.push(`${kind} ${scheme}: ${await soon(decoded)}`);
    }
  }
  return out.join(", ");
}

/** A webcam whose picture never repeats, through the booth's real camera code. */
function movingCamera() {
  // Counts on from one guest's camera to the next: a repeated print is then a real repeat.
  let tick = 0;
  navigator.mediaDevices.getUserMedia = async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext("2d")!;
    const timer = setInterval(() => {
      ctx.fillStyle = `hsl(${(tick * 7) % 360} 60% 50%)`;
      ctx.fillRect(0, 0, 1280, 720);
      ctx.fillStyle = "#fff";
      ctx.font = "200px sans-serif";
      ctx.fillText(String(tick++), 300, 420);
    }, 60);
    const stream = canvas.captureStream(15);
    const track = stream.getTracks()[0]!;
    const stop = track.stop.bind(track);
    track.stop = () => {
      clearInterval(timer);
      stop();
    };
    return stream;
  };
}

test("every offered frame can be shot and saved, one guest after another (10 in a row)", async ({
  page,
}) => {
  test.setTimeout(420_000);
  await page.addInitScript(followThePicture);
  await page.addInitScript(movingCamera);
  /** Object URLs, and the canvases that still hold the guest (an emptied one is 0 × 0 or 1 × 1). */
  const held = () =>
    page.evaluate(() => {
      const w = window as unknown as { __urls: Set<string>; __guest: Set<HTMLCanvasElement> };
      return {
        urls: w.__urls.size,
        canvases: [...w.__guest]
          .filter((c) => c.width * c.height > 1)
          .map((c) => `${c.width}x${c.height}`),
      };
    });
  await openBooth(page, "");
  const seen = new Set<string>();
  for (let guest = 0; guest < 10; guest++) {
    const card = OFFERED_CARDS[guest % OFFERED_CARDS.length]!;
    await shoot(page, card.id);
    const photo = await saveFile(page, "save-photo");
    const frame = card.frame(defaultOptions(card));
    const meta = await sharp(photo.bytes).metadata();
    expect(meta.width! / meta.height!, card.id).toBeCloseTo(
      frame.outputWidth / frame.outputHeight,
      2,
    );
    seen.add(sha(photo.bytes));
    // The measure works: the four shots are there while the guest is.
    const during = await held();
    expect(during.canvases.length).toBeGreaterThanOrEqual(4);
    expect(during.urls).toBeGreaterThan(0);
    await page.getByTestId("save-next").click();
    await expect(page.getByTestId("screen-attract")).toBeVisible();
    expect(await held(), `after guest ${guest + 1}`).toEqual({ urls: 0, canvases: [] });
  }
  // Ten different pictures: nobody got the guest before.
  expect(seen.size).toBe(10);
});

test("「다음 사람」 without saving asks once", async ({ page }) => {
  await openBooth(page);
  await shoot(page);
  await page.getByTestId("save-next").click();
  await expect(page.getByTestId("confirm-unsaved")).toBeVisible();
  await page.getByTestId("confirm-unsaved-stay").click();
  await expect(page.getByTestId("final-image")).toBeVisible();
  await page.getByTestId("save-next").click();
  await page.getByTestId("confirm-unsaved-leave").click();
  await expect(page.getByTestId("screen-attract")).toBeVisible();
});

test("an abandoned photo is cleared by itself, camera off", async ({ page }) => {
  await page.clock.install();
  await openBooth(page);
  // A step at a time: the shutter waits for real pictures between the timers.
  await startSession(page);
  for (let i = 0; i < 60 && !(await page.getByTestId("screen-select").isVisible()); i++)
    await page.clock.runFor(500);
  await selectDefaultPhotos(page);
  await expect(page.getByTestId("final-image")).toBeVisible();
  await page.clock.fastForward(95_000);
  await expect(page.getByTestId("screen-attract")).toBeVisible();
  await expect(page.getByTestId("final-image")).toHaveCount(0);
  await expect(page.locator("video")).toHaveCount(0);
});

test("what an event booth left on this device is not read, sent or removed", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  const sent = await watch(context);
  await page.goto(`${server.origin}/booth.webmanifest`);
  // The event booth's own database, with a photo and an answer waiting in it.
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("follow-the-lights", 2);
      open.onupgradeneeded = () => {
        open.result.createObjectStore("uploads", { keyPath: "sessionId" });
        open.result.createObjectStore("consents", { keyPath: "sessionId" });
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const tx = db.transaction(["uploads", "consents"], "readwrite");
    tx.objectStore("uploads").put({
      sessionId: "waiting",
      mime: "image/jpeg",
      attempts: 0,
      nextAttemptAt: 0,
    });
    tx.objectStore("consents").put({
      sessionId: "waiting",
      consent: true,
      attempts: 0,
      nextAttemptAt: 0,
    });
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  });
  const before = (await storage(page)).databases;
  expect(before["follow-the-lights"]!.uploads).toHaveLength(1);
  // Says so if the booth so much as opens it.
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args) {
      (window as unknown as { __opened: string[] }).__opened ??= [];
      (window as unknown as { __opened: string[] }).__opened.push(args[0]);
      return open.apply(this, args);
    };
  });
  await openBooth(page);
  await shoot(page);
  await saveFile(page, "save-photo");
  await page.getByTestId("save-next").click();
  await expect(page.getByTestId("screen-attract")).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as { __opened?: string[] }).__opened ?? []),
  ).toEqual([]);
  expect((await storage(page)).databases).toEqual(before);
  sent.expectNothingSent();
});

test.describe("camera", () => {
  for (const [name, error, text] of [
    ["denied", "NotAllowedError", "카메라 사용이 허용되지 않았어요"],
    ["missing", "NotFoundError", /카메라/],
  ] as const)
    test(`${name}: says so, offers a retry, and works once it is there`, async ({ page }) => {
      await page.addInitScript((errorName) => {
        let tries = 0;
        navigator.mediaDevices.getUserMedia = async (constraints) => {
          if (constraints?.audio) throw new Error("the microphone was asked for");
          if (!tries++) throw new DOMException("test", errorName);
          const canvas = document.createElement("canvas");
          canvas.width = 640;
          canvas.height = 480;
          const ctx = canvas.getContext("2d")!;
          setInterval(() => ctx.fillRect(0, 0, 640, 480), 70);
          return canvas.captureStream(12);
        };
      }, error);
      await openBooth(page, "");
      await openPicker(page);
      await confirmFrame(page);
      await expect(page.getByTestId("screen-camera-error")).toBeVisible();
      await expect(page.getByTestId("screen-camera-error")).toContainText(text);
      // Nobody is there to call: no word about staff.
      await expect(page.getByTestId("screen-camera-error")).not.toContainText("운영자");
      await page.getByRole("button", { name: "다시 시도" }).click();
      await expect(page.getByTestId("screen-shooting")).toBeVisible();
      await page.goto("about:blank");
    });
});

test("no video on this browser: the photo is saved as usual, with no video button", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: undefined });
  });
  await openBooth(page);
  await shoot(page);
  await page.waitForTimeout(1_000);
  await expect(page.getByTestId("save-video")).toHaveCount(0);
  await saveFile(page, "save-photo");
});

test.describe("iPhone", () => {
  test.use({ userAgent: IPHONE_UA, viewport: { width: 390, height: 844 }, hasTouch: true });

  test("the share sheet gets a ready file inside the tap; closing it is not a fault", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __shares: unknown[]; __answer: string; __tap: boolean };
      w.__shares = [];
      w.__answer = "AbortError";
      // True only while the tap itself is being handled: an awaited step before share() loses it.
      window.addEventListener(
        "click",
        () => {
          w.__tap = true;
          queueMicrotask(() => queueMicrotask(() => setTimeout(() => (w.__tap = false), 0)));
        },
        true,
      );
      Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
      Object.defineProperty(navigator, "share", {
        configurable: true,
        value: async ({ files }: { files: File[] }) => {
          w.__shares.push({
            name: files[0]!.name,
            type: files[0]!.type,
            size: files[0]!.size,
            tap: w.__tap,
          });
          if (w.__answer) throw new DOMException("test", w.__answer);
        },
      });
    });
    await openBooth(page);
    await shoot(page);
    const notice = page.getByTestId("save-notice");
    const hint = await notice.textContent();
    await page.getByTestId("save-photo").click();
    // Closed without saving: nothing is said, and the photo still counts as not saved.
    await expect(notice).toHaveText(hint!);
    const share = await page.evaluate(
      () => (window as unknown as { __shares: Record<string, unknown>[] }).__shares[0]!,
    );
    expect(share).toMatchObject({ type: "image/jpeg", tap: true });
    expect(share.size as number).toBeGreaterThan(10_000);
    await page.getByTestId("save-next").click();
    await expect(page.getByTestId("confirm-unsaved")).toBeVisible();
    await page.getByTestId("confirm-unsaved-stay").click();
    // Shared for real this time.
    await page.evaluate(() => ((window as unknown as { __answer: string }).__answer = ""));
    await page.getByTestId("save-photo").click();
    await expect(notice).not.toHaveText(hint!);
    await page.getByTestId("save-next").click();
    await expect(page.getByTestId("screen-attract")).toBeVisible();
  });

  test("a sheet that fails falls back to a download", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
      Object.defineProperty(navigator, "share", {
        configurable: true,
        value: async () => {
          throw new DOMException("test", "NotAllowedError");
        },
      });
    });
    await openBooth(page);
    await shoot(page);
    await page.getByTestId("save-photo").click();
    await expect(page.getByTestId("save-notice")).toContainText("저장이 안 됐어요");
    await saveFile(page, "save-photo");
  });
});

test.describe("inside KakaoTalk", () => {
  test.use({ userAgent: KAKAO_UA, viewport: { width: 390, height: 844 }, hasTouch: true });

  test("the cover sends the guest to the real browser before anyone shoots", async ({ page }) => {
    await openBooth(page);
    await expect(page.getByTestId("open-elsewhere")).toBeVisible();
    const link = page.getByTestId("open-external");
    await expect(link).toHaveAttribute(
      "href",
      `kakaotalk://web/openExternal?url=${encodeURIComponent(page.url())}`,
    );
  });
});

test.describe("iPadOS 15", () => {
  test.use({ userAgent: LEGACY_UA, viewport: { width: 768, height: 1024 }, hasTouch: true });

  test("its own renderer, without enrolling: shoots, saves, sends and keeps nothing, offline too", async ({
    page,
    context,
  }) => {
    test.setTimeout(180_000);
    const sent = await watch(context);
    const scripts: string[] = [];
    page.on("request", (r) => {
      if (r.resourceType() === "script") scripts.push(new URL(r.url()).pathname);
    });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    // Safari 15.0-15.3 lack these.
    await page.addInitScript(() => {
      Object.defineProperty(Blob.prototype, "arrayBuffer", {
        configurable: true,
        value: undefined,
      });
      Object.defineProperty(crypto, "randomUUID", { configurable: true, value: undefined });
    });
    await openBooth(page);
    const root = page.locator(".kiosk-root");
    await expect(root).toHaveAttribute("data-kiosk-frontend", "legacy");
    await expect(root).toHaveAttribute("data-legacy-ios15", "true");
    expect(scripts).toEqual(["/booth-legacy-assets/entry.js"]);
    await expect(root).toHaveAttribute("data-offline-ready", "true", { timeout: 30_000 });
    const failed: string[] = [];
    page.on("requestfailed", (r) => failed.push(r.url()));
    await context.setOffline(true);
    // Which kinds of picture this engine opens with the network gone (WebKit runs in CI only).
    console.log(`[offline] ${await page.evaluate(openablePictures)}`);
    // A frame whose art is a photograph, then one that has only drawings.
    await shoot(page, "check2");
    await page.getByTestId("save-next").click();
    await page.getByTestId("confirm-unsaved-leave").click();
    await shoot(page, "film", { color: "sepia" });
    const photo = await saveFile(page, "save-photo");
    const meta = await sharp(photo.bytes).metadata();
    expect([meta.width, meta.height]).toEqual([1200, 3600]);
    await page.getByTestId("save-next").click();
    await expect(page.getByTestId("screen-attract")).toBeVisible();
    const kept = await storage(page);
    expect(Object.keys(kept.local).filter((k) => !ALLOWED_KEYS.includes(k))).toEqual([]);
    expect({ ...kept, local: {} }).toEqual({
      local: {},
      session: {},
      databases: {},
      caches: [],
      workers: 0,
      cookies: [],
    });
    expect(failed.filter((url) => !url.startsWith("blob:"))).toEqual([]);
    expect(errors).toEqual([]);
    sent.expectNothingSent();
  });
});

for (const [name, lang, viewport] of [
  ["portrait tablet", "ko", { width: 768, height: 1024 }],
  ["landscape tablet", "en", { width: 1024, height: 768 }],
  ["phone", "ko", { width: 390, height: 844 }],
  ["small phone", "zh", { width: 360, height: 640 }],
] as const)
  test(`the save screen on a ${name} (${lang}): every button on screen, nothing cut off`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await openBooth(page);
    if (lang !== "ko") await page.getByTestId(`lang-${lang}`).click();
    await shoot(page);
    if (await hasVideo(page))
      await expect(page.getByTestId("save-video")).toBeVisible({ timeout: 20_000 });
    for (const id of ["save-photo", "save-next"]) {
      const button = page.getByTestId(id);
      await button.scrollIntoViewIfNeeded();
      const box = (await button.boundingBox())!;
      expect(box.height, id).toBeGreaterThanOrEqual(52);
      expect(box.x, id).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, id).toBeLessThanOrEqual(viewport.width);
      expect(
        await button.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        `${id}: its words fit`,
      ).toBe(true);
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });

/** Text that lies on other text, or runs onto a second line where it is made for one. */
const textFaults = (page: Page) =>
  page.evaluate(() => {
    const faults: string[] = [];
    // Pieces beside each other (an arrow and its word) overlap in height; a new line starts lower.
    const lines = (el: Element) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = [...range.getClientRects()].sort((p, q) => p.top - q.top);
      let count = 0;
      let bottom = -Infinity;
      for (const r of rects) {
        if (r.top > bottom - 3) count += 1;
        bottom = Math.max(bottom, r.bottom);
      }
      return count;
    };
    const box = (el: Element) => el.getBoundingClientRect();
    for (const el of document.querySelectorAll(
      ".journal-cover-edition, .booth-chrome-btn, .booth-screen-v2 .booth-btn-primary, .look-name",
    ))
      if (box(el).height && el.textContent && !el.querySelector("svg") && lines(el) > 1)
        faults.push(`"${el.textContent}" on ${lines(el)} lines`);
    const texts = [
      ...document.querySelectorAll(
        ".booth-title, .booth-lead, .pick-lead, .options-locked, .journal-cover-edition, .attract-options",
      ),
    ].filter((el) => box(el).height);
    for (const [i, a] of texts.entries())
      for (const b of texts.slice(i + 1)) {
        const [p, q] = [box(a), box(b)];
        const w = Math.min(p.right, q.right) - Math.max(p.left, q.left);
        const h = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
        if (w > 1 && h > 1) faults.push(`"${a.textContent}" on "${b.textContent}"`);
      }
    return faults;
  });

/**
 * D156: guests open /booth on their own phone, with the browser's bars taking a good part of the
 * height. The same rules as the tablets (e2e/tablet-matrix.spec.ts), and everything fits without
 * scrolling, cover to save. D157: wide screens too, and no fullscreen switch at any size.
 */
for (const [name, lang, viewport, card] of [
  ["iPhone, Safari's bars shown", "ko", { width: 393, height: 640 }, "film"],
  ["small iPhone, Safari's bars shown", "zh", { width: 375, height: 548 }, "meme4"],
  ["small Android", "en", { width: 360, height: 640 }, "polaroid1"],
  ["tall phone", "en", { width: 430, height: 840 }, "check2"],
  ["phone on its side", "ko", { width: 750, height: 342 }, "film"],
  ["phone on its side, seven captions", "ko", { width: 750, height: 342 }, "polaroid1"],
  ["tablet on its side", "en", { width: 1024, height: 768 }, "polaroid1"],
  ["computer window", "zh", { width: 1280, height: 720 }, "meme4"],
] as const)
  test(`the phone layout, and wide screens, fit: ${name} (${lang})`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(viewport);
    await openBooth(page);
    const at = async (screen: string) => {
      await expectSoundLayout(page, screen);
      await expect(page.getByTestId("fullscreen-toggle"), screen).toHaveCount(0);
      expect(await textFaults(page), screen).toEqual([]);
    };
    for (const each of ["ko", "en", "zh", lang] as const) {
      await page.getByTestId(`lang-${each}`).click();
      await at(`cover (${each})`);
    }
    await openPicker(page);
    await expect(page.getByTestId("frame-option-film").locator("img")).toBeVisible();
    await at("frame choice");
    await page.getByTestId(`frame-option-${card}`).click();
    await expect(page.getByTestId("frame-preview-image")).toBeVisible();
    await at("options");
    await page.getByTestId("confirm-options").click();
    await expect(page.getByTestId("screen-select")).toBeVisible({ timeout: SHOOT_TIMEOUT });
    const chips = page.locator(".look-chip");
    if (await chips.count()) {
      await chips.nth(1).click();
      await expect(chips.nth(1)).toHaveAttribute("aria-checked", "true");
    }
    await at("photo choice");
    await selectDefaultPhotos(page);
    await expect(page.getByTestId("final-image")).toBeVisible();
    if (await hasVideo(page))
      await expect(page.getByTestId("save-video")).toBeVisible({ timeout: 20_000 });
    await at("save");
    await page.getByTestId("save-next").click();
    await expect(page.getByTestId("confirm-unsaved")).toBeVisible();
    await expectSoundLayout(page, "leave without saving?");
  });
