import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import sharp from "sharp";
import {
  HAS_INPUTS,
  chooseModels,
  expectNothingStored,
  loadFixture,
  onlyAllowed,
  openLab,
  run,
  settled,
  state,
  watchRequests,
} from "./helpers";

/**
 * /backdrop-lab in a real browser. What needs the input package (backdrops, weights, public
 * photos) is skipped without LAB_INPUT_DIR. Everything here is a desktop Chromium result.
 */
test.describe.configure({ mode: "serial" });
const needInputs = () =>
  test.skip(!HAS_INPUTS, "LAB_INPUT_DIR is not set: no backdrops, weights or photos");

const RED = [220, 30, 30];
const GREEN = [30, 180, 60];
const BLUE = [30, 60, 220];
const YELLOW = [230, 210, 40];
const NAMES = ["R", "G", "B", "Y"];
const name = (rgb: string) => {
  const [r, g, b] = rgb.split(",").map(Number) as [number, number, number];
  const d = [RED, GREEN, BLUE, YELLOW].map(
    (c) => (c[0]! - r) ** 2 + (c[1]! - g) ** 2 + (c[2]! - b) ** 2,
  );
  return NAMES[d.indexOf(Math.min(...d))]!;
};

/** 400 × 300, four quadrants: top-left red, top-right green, bottom-left blue, bottom-right yellow. */
async function quadrants(orientation: number): Promise<Buffer> {
  const w = 400;
  const h = 300;
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = y < h / 2 ? (x < w / 2 ? RED : GREEN) : x < w / 2 ? BLUE : YELLOW;
      raw.set(c, (y * w + x) * 3);
    }
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } })
    .withMetadata({ orientation })
    .jpeg({ quality: 95, chromaSubsampling: "4:4:4" })
    .toBuffer();
}

test("a page that is a research tool: marked provisional, locked down, nothing stored", async ({
  page,
  baseURL,
}) => {
  const response = await page.goto("/backdrop-lab");
  const csp = response!.headers()["content-security-policy"] ?? "";
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("worker-src 'none'");
  expect(csp).not.toMatch(/connect-src[^;]*'self'/);
  expect(response!.headers()["x-robots-tag"]).toContain("noindex");
  expect(response!.headers()["cache-control"]).toContain("no-store");
  await page.waitForSelector('#backdrop-lab[data-ready="1"]');
  await expect(page.locator(".bl-tag")).toHaveText("PROVISIONAL");
  // The booth's own routes cannot be called from this page at all.
  for (const path of [
    "/api/photos",
    "/api/wall/feed",
    "/api/hub/put",
    "/api/photos/qr",
    "/api/photos/review",
    "/api/kiosk/heartbeat",
  ]) {
    const outcome = await page.evaluate(
      async (p) =>
        fetch(p, { method: "POST", body: "x" }).then(
          (r) => `answered ${r.status}`,
          () => "blocked",
        ),
      path,
    );
    expect(outcome, path).toBe("blocked");
  }
  expect(baseURL).toBeTruthy();
  await expectNothingStored(page);
});

test("an imported picture is turned upright once and mirrored once (EXIF 1–8)", async ({
  page,
}) => {
  needInputs();
  await openLab(page);
  await page.getByTestId("bl-profile").selectOption("legacy");
  // [top-left, top-right, bottom-left, bottom-right] as a viewer sees each orientation.
  const upright: Record<number, string> = {
    1: "RGBY",
    2: "GRYB",
    3: "YBGR",
    4: "BYRG",
    5: "RBGY",
    6: "BRYG",
    7: "YGBR",
    8: "GYRB",
  };
  for (const mirror of [false, true]) {
    await page.getByTestId("bl-mirror").setChecked(mirror);
    for (let orientation = 1; orientation <= 8; orientation++) {
      const before = (await state(page)).captureId;
      await page.getByTestId("bl-file").setInputFiles({
        name: "t.jpg",
        mimeType: "image/jpeg",
        buffer: await quadrants(orientation),
      });
      await page.waitForFunction((b) => window.__backdropLab.state().captureId !== b, before);
      const corners = (await page.evaluate(() => window.__backdropLab.corners()))!
        .map(name)
        .join("");
      const u = upright[orientation]!;
      const want = mirror ? `${u[1]}${u[0]}${u[3]}${u[2]}` : u;
      expect(corners, `orientation ${orientation}, mirror ${mirror}`).toBe(want);
      await expect(page.getByTestId("bl-capture")).toContainText("960×720");
    }
  }
  await page.getByTestId("bl-mirror").setChecked(false);
});

test("a file that is not a picture is refused by its bytes, whatever its name says", async ({
  page,
}) => {
  await openLab(page);
  await page.getByTestId("bl-file").setInputFiles({
    name: "photo.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"),
  });
  await expect(page.getByTestId("bl-progress")).toContainText("실패");
  expect((await state(page)).captureId).toBeNull();
});

test("both candidates on the same photograph: two verified JPEGs, shown and hashed as bytes", async ({
  page,
  baseURL,
}) => {
  needInputs();
  const requests = watchRequests(page);
  await openLab(page);
  await loadFixture(page, "photo:p1_astronaut:native");
  const s = await run(page);
  expect(s.panes.map((p) => [p.key, p.state])).toEqual([
    ["modnet|guided", "verified"],
    ["selfie|guided", "verified"],
  ]);
  expect(s.inferenceCalls).toEqual({ modnet: 1, selfie: 1 });
  expect(s.panes[0]!.sha256).not.toBe(s.panes[1]!.sha256);
  // What the page shows as "final" is the file itself.
  for (const key of ["modnet-guided", "selfie-guided"]) {
    const pane = page.getByTestId(`bl-pane-${key}`);
    const shown = await pane
      .getByTestId("bl-final")
      .evaluate(async (img: HTMLImageElement) => {
        const bytes = new Uint8Array(await (await fetch(img.src)).arrayBuffer());
        return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");
      })
      .catch(() => null);
    // fetch(blob:) is outside the page's connect-src: the hash is read through the mock link instead.
    const outputId = await pane.getAttribute("data-output-id");
    const link = await page.evaluate((id) => window.__backdropLab.issue(id!), outputId);
    const got = await page.evaluate((id) => window.__backdropLab.read(id!), link.mockId);
    expect(got.sha256).toBe(await pane.getAttribute("data-output-sha"));
    expect(got.bytesSha256).toBe(got.sha256);
    if (shown) expect(shown).toBe(got.sha256);
    await expect(pane.getByTestId("bl-slotrow").locator("canvas")).toHaveCount(9);
    await expect(pane).toContainText("RELEASE PENDING");
  }
  // The six stages, 100 % zoom and the binary view all draw.
  for (const view of ["source", "raw", "binary", "alpha", "cutout", "all", "final"]) {
    await page.getByTestId(`bl-view-${view}`).click();
    await expect(page.getByTestId("bl-pane-modnet-guided").getByTestId("bl-stage")).toBeVisible();
  }
  await page.getByTestId("bl-zoom-full").check();
  const natural = await page
    .getByTestId("bl-pane-modnet-guided")
    .getByTestId("bl-final")
    .evaluate((img: HTMLImageElement) => [
      img.naturalWidth,
      img.getBoundingClientRect().width * window.devicePixelRatio,
    ]);
  expect(natural[0]).toBe(960);
  expect(Math.round(natural[1]!)).toBe(960);
  // Thumbnails for all six, the full plate only for the one backdrop that was used.
  expect(requests.filter((r) => r.includes("/assets/thumbnails/"))).toHaveLength(6);
  expect(
    requests.filter((r) => r.includes("/assets/kiosk/")).map((r) => r.split("/assets/kiosk/")[1]),
  ).toEqual(["legacy/01-milk.webp"]);
  expect(onlyAllowed(requests, baseURL!)).toEqual([]);
  expect(requests.some((r) => r.includes("/api/"))).toBe(false);
  await expectNothingStored(page);
});

test("another backdrop is another render, never another inference", async ({ page }) => {
  needInputs();
  const requests = watchRequests(page);
  await openLab(page);
  await loadFixture(page, "photo:p1_astronaut:native");
  const first = await run(page);
  const shaBefore = first.panes.map((p) => p.sha256);
  for (const id of ["04", "15"]) {
    await page.getByTestId(`bl-backdrop-${id}`).click();
    await page.waitForFunction((bid) => {
      const s = window.__backdropLab.state();
      return (
        s.panes.every((p) => p.state === "verified") &&
        s.runs.filter((r) => r.backdropId === bid && r.state === "verified").length === 2
      );
    }, id);
  }
  const s = await state(page);
  expect(s.inferenceCalls).toEqual({ modnet: 1, selfie: 1 });
  expect(requests.filter((r) => r.includes("/modnet/segment"))).toHaveLength(1);
  expect(s.runs.filter((r) => r.backdropId !== "01").every((r) => r.matteFromCache === true)).toBe(
    true,
  );
  expect(s.panes.map((p) => p.sha256)).not.toEqual(shaBefore);
  await expect(page.getByTestId("bl-pane-modnet-guided")).toContainText("매트 재사용(추론 없음)");
});

test("loose-piece removal is a switch: off by default, another render, never another inference", async ({
  page,
}) => {
  needInputs();
  const requests = watchRequests(page);
  await openLab(page);
  await chooseModels(page, ["modnet"]);
  await loadFixture(page, "photo:p1_astronaut:native");
  await expect(page.getByTestId("bl-islands")).not.toBeChecked();
  const off = await run(page);
  const pane = page.getByTestId("bl-pane-modnet-guided");
  await expect(pane).toContainText("꺼짐 (모델과 경계 보정이 준 그대로)");
  await expect(pane).toHaveAttribute("data-islands-removed", "");

  await page.getByTestId("bl-islands").check();
  await expect(pane).toHaveAttribute("data-islands-removed", /^\d+$/, { timeout: 120_000 });
  await settled(page);
  await expect(pane).toContainText("켜짐 · 덩어리");

  await page.getByTestId("bl-islands").uncheck();
  await expect(pane).toHaveAttribute("data-islands-removed", "", { timeout: 120_000 });
  await settled(page);
  const again = await state(page);
  // Off again is the first picture, byte for byte, and the model was asked once in all.
  expect(again.panes[0]!.sha256).toBe(off.panes[0]!.sha256);
  expect(again.inferenceCalls).toEqual({ modnet: 1 });
  expect(requests.filter((r) => r.includes("/modnet/segment"))).toHaveLength(1);
});

test("edge work is a switch: off by default, another render, never another inference", async ({
  page,
}) => {
  needInputs();
  await openLab(page);
  await chooseModels(page, ["modnet"]);
  await loadFixture(page, "photo:p1_astronaut:native");
  await expect(page.getByTestId("bl-fringe")).not.toBeChecked();
  const off = await run(page);
  const pane = page.getByTestId("bl-pane-modnet-guided");
  await expect(pane).toHaveAttribute("data-edge-colour", "off");
  await expect(pane).toContainText("꺼짐 (찍힌 색 그대로)");

  await page.getByTestId("bl-fringe").check();
  await expect(pane).toHaveAttribute("data-edge-colour", "estimate", { timeout: 120_000 });
  await settled(page);
  await expect(pane).toContainText("alpha 낮춤");
  const on = await state(page);
  expect(on.panes[0]!.state).toBe("verified");
  expect(on.panes[0]!.sha256).not.toBe(off.panes[0]!.sha256);

  await page.getByTestId("bl-fringe").uncheck();
  await expect(pane).toHaveAttribute("data-edge-colour", "off", { timeout: 120_000 });
  await settled(page);
  const again = await state(page);
  expect(again.panes[0]!.sha256).toBe(off.panes[0]!.sha256);
  expect(again.inferenceCalls).toEqual({ modnet: 1 });
});

test("raw, edge-aware and guided are three separate results of one inference", async ({ page }) => {
  needInputs();
  await openLab(page);
  await chooseModels(page, ["selfie"]);
  await page.getByTestId("bl-refine").selectOption("all");
  await loadFixture(page, "photo:p1_astronaut:native");
  const s = await run(page);
  expect(s.panes.map((p) => p.key)).toEqual(["selfie|raw", "selfie|edge", "selfie|guided"]);
  expect(s.panes.every((p) => p.state === "verified")).toBe(true);
  expect(new Set(s.panes.map((p) => p.sha256)).size).toBe(3);
  expect(s.inferenceCalls).toEqual({ selfie: 1 });
});

test("a marker left in the background is caught on the final JPEG; the same thing in a hand is kept", async ({
  page,
}) => {
  needInputs();
  await openLab(page);
  await chooseModels(page, ["synthetic", "synthetic-residual"]);
  await loadFixture(page, "scene:syn-1p-exit-clear");
  let s = await run(page);
  const clean = s.panes.find((p) => p.key.startsWith("synthetic|"))!;
  const dirty = s.panes.find((p) => p.key.startsWith("synthetic-residual|"))!;
  expect(clean.readings.filter((r) => r.role === "background").map((r) => r.verdict)).toEqual([
    "ok",
  ]);
  expect(dirty.readings.filter((r) => r.role === "background").map((r) => r.verdict)).toEqual([
    "left_behind",
  ]);
  await expect(page.getByTestId("bl-pane-synthetic-residual-guided")).toContainText("남음");
  // The numbers alone would have passed it: the mask report has no failure for a faint leftover.
  expect(dirty.state).toBe("verified");

  await loadFixture(page, "scene:syn-1p-exit-prop");
  s = await run(page);
  const kept = s.panes.find((p) => p.key.startsWith("synthetic|"))!;
  expect(kept.readings.filter((r) => r.role === "prop").map((r) => r.verdict)).toEqual(["ok"]);
});

test("a result that comes back after the session ended reaches nobody (A, then B)", async ({
  page,
}) => {
  needInputs();
  await openLab(page);
  await chooseModels(page, ["synthetic"]);
  // Guest A: the answer is held back while the session ends.
  await loadFixture(page, "scene:syn-1p-exit-clear");
  const sessionA = (await state(page)).sessionId;
  await page.evaluate(() => window.__backdropLab.hold());
  await page.getByTestId("bl-run").click();
  await page.waitForFunction(() => window.__backdropLab.state().inferenceBusy);
  await page.getByTestId("bl-reset").click(); // releases A's answer into a session that is gone
  await page.waitForFunction(() => !window.__backdropLab.state().inferenceBusy);
  let s = await state(page);
  expect(s.sessionId).not.toBe(sessionA);
  // The late answer is on record as what it was: stale, with no output. Nothing was rendered.
  expect(
    s.runs.map((r) => [r.sessionId === sessionA, r.state, r.errorDetail, r.outputId || null]),
  ).toEqual([[true, "stale", "session_reset", null]]);
  expect(s.panes).toEqual([]);
  expect(s.heldBytes).toMatchObject({
    captures: 0,
    mattes: 0,
    alphas: 0,
    outputs: 0,
    mockLinks: 0,
  });

  // Guest A again, finished this time, to have a real output id from an ended session.
  await loadFixture(page, "scene:syn-2p-tripod-occluded");
  s = await run(page);
  const outputA = s.panes[0]!.outputId!;
  const shaA = s.panes[0]!.sha256!;
  const linkA = await page.evaluate((id) => window.__backdropLab.issue(id), outputA);
  expect(linkA.mockId).toBeTruthy();
  await page.getByTestId("bl-reset").click();

  // Guest B.
  await loadFixture(page, "scene:syn-4p-box-dim");
  s = await run(page);
  const outputB = s.panes[0]!.outputId!;
  const shaB = s.panes[0]!.sha256!;
  expect(shaB).not.toBe(shaA);
  // The log keeps earlier sessions' rows (ids and codes); every row of this session is B's capture.
  const mine = s.runs.filter((r) => r.sessionId === s.sessionId);
  expect(mine.map((r) => [r.captureId === s.captureId, r.state])).toEqual([[true, "verified"]]);
  await page.getByTestId("bl-pane-synthetic-guided").getByTestId("bl-mockqr").click();
  const out = page.getByTestId("bl-pane-synthetic-guided").getByTestId("bl-mockqr-out");
  await expect(out).toContainText("이 출력의 바이트와 같음");
  expect(await out.getAttribute("data-sha")).toBe(shaB);
  // Nothing new can be issued for A. The link A already holds still opens A's bytes, never B's.
  expect(await page.evaluate((id) => window.__backdropLab.issue(id), outputA)).toEqual({
    refused: "not_verified",
  });
  const gotA = await page.evaluate((id) => window.__backdropLab.read(id!), linkA.mockId);
  expect(gotA.sha256).toBe(shaA);
  expect(gotA.bytesSha256).toBe(shaA);
  expect(gotA.sessionId).not.toBe(s.sessionId);
  const linkB = await page.evaluate((id) => window.__backdropLab.issue(id), outputB);
  const gotB = await page.evaluate((id) => window.__backdropLab.read(id!), linkB.mockId);
  expect(gotB.sha256).toBe(shaB);
  expect(gotB.bytesSha256).toBe(shaB);
  expect(gotB.sessionId).toBe(s.sessionId);
});

test("every failure ends with no output: never the original instead", async ({ page }) => {
  needInputs();
  test.setTimeout(300_000);
  await openLab(page);
  await chooseModels(page, ["synthetic"]);
  const expected: Record<string, string> = {
    init_fail: "init",
    timeout: "timeout",
    mask_nan: "mask_nonfinite",
    mask_empty: "mask_empty",
    mask_full: "mask_full",
    mask_wrong_size: "mask_shape",
    mask_truncated: "mask_shape",
    oom: "memory",
    composite_fail: "composite",
    encode_fail: "encode",
  };
  for (const [fault, code] of Object.entries(expected)) {
    await page.getByTestId("bl-reset").click();
    await page.getByTestId("bl-fault").selectOption(fault);
    await loadFixture(page, "scene:syn-1p-exit-clear");
    const s = await run(page);
    const pane = s.panes[0]!;
    expect(pane.state, fault).toBe("failed");
    expect(pane.outputId, fault).toBeNull();
    const last = s.runs.at(-1)!;
    expect(`${last.errorCode} ${last.errorDetail}`, fault).toContain(code);
    expect(
      s.runs.some((r) => r.outputId),
      fault,
    ).toBe(false);
    expect(s.heldBytes.outputs, fault).toBe(0);
    const el = page.getByTestId("bl-pane-synthetic-guided");
    await expect(el.locator("img, canvas")).toHaveCount(0);
    await expect(el).toContainText("출력 없음");
    await expect(el.getByTestId("bl-mockqr")).toHaveCount(0);
    expect(await page.evaluate(() => window.__backdropLab.issue(""))).toEqual({
      refused: "not_verified",
    });
    if (fault === "timeout") {
      // The engine that never answered holds the only slot until somebody shuts it down.
      expect(s.inferenceBusy).toBe(true);
      await el.getByTestId("bl-terminate").click();
      await page.waitForFunction(() => !window.__backdropLab.state().inferenceBusy);
    }
  }
  await page.getByTestId("bl-fault").selectOption("none");
});

test("one retry, and only one", async ({ page }) => {
  needInputs();
  await openLab(page);
  await chooseModels(page, ["synthetic"]);
  // A step that fails once is tried once more inside the job, without a second inference.
  for (const fault of ["init_fail_once", "composite_fail_once", "encode_fail_once"]) {
    await page.getByTestId("bl-purge").click();
    await page.getByTestId("bl-fault").selectOption(fault);
    await loadFixture(page, "scene:syn-1p-exit-clear");
    const s = await run(page);
    expect(s.panes[0]!.state, fault).toBe("verified");
    expect(s.runs.at(-1)!.retriesUsed, fault).toBe(1);
    expect(
      s.runs.filter((r) => r.state === "verified"),
      fault,
    ).toHaveLength(1);
  }
  // A step that keeps failing has used its one retry: asking again is refused, with no output.
  await page.getByTestId("bl-purge").click();
  await page.getByTestId("bl-fault").selectOption("encode_fail");
  await loadFixture(page, "scene:syn-1p-exit-clear");
  let s = await run(page);
  expect(s.panes[0]!.state).toBe("failed");
  expect(s.runs.at(-1)!.retriesUsed).toBe(1);
  await page.getByTestId("bl-retry").click();
  await page.waitForFunction(() =>
    window.__backdropLab.state().panes[0]!.error.includes("retry_exhausted"),
  );
  s = await state(page);
  expect(s.panes[0]!.outputId).toBeNull();
  expect(s.runs.filter((r) => r.state === "verified")).toEqual([]);
  await page.getByTestId("bl-fault").selectOption("none");
});

test("a backdrop whose WebP will not decode falls back to its JPEG, and says so", async ({
  page,
}) => {
  needInputs();
  await openLab(page);
  await chooseModels(page, ["synthetic"]);
  await page.getByTestId("bl-nowebp").check();
  await loadFixture(page, "scene:syn-1p-exit-clear");
  const s = await run(page);
  expect(s.panes[0]!.state).toBe("verified");
  const pane = page.getByTestId("bl-pane-synthetic-guided");
  expect(await pane.getAttribute("data-fallback")).toBe("true");
  await expect(pane).toContainText("JPEG (폴백)");
});

test("both MediaPipe runtimes run here, and the page says which one ran", async ({ page }) => {
  needInputs();
  await openLab(page);
  await chooseModels(page, ["selfie"]);
  await loadFixture(page, "photo:p1_astronaut:native");
  await run(page);
  await expect(page.getByTestId("bl-pane-selfie-guided")).toContainText(
    "wasm-nosimd-cpu-main-thread",
  );
  await page.getByTestId("bl-runtime").selectOption("simd");
  await loadFixture(page, "photo:p1_astronaut:native");
  await run(page);
  await expect(page.getByTestId("bl-pane-selfie-guided")).toContainText(
    "wasm-simd-cpu-main-thread",
  );
});

test("ten sessions in a row leave nothing behind", async ({ page, baseURL }) => {
  needInputs();
  test.setTimeout(300_000);
  const requests = watchRequests(page);
  await openLab(page);
  await chooseModels(page, ["synthetic", "selfie"]);
  const thumbs = (await state(page)).blobUrls;
  const sessions = new Set<string>();
  for (let i = 0; i < 10; i++) {
    await loadFixture(page, i % 2 ? "scene:syn-6p-logo-wide" : "photo:p1_astronaut:native");
    const s = await run(page);
    // A photograph has no drawn truth and a drawn scene has no person: each round has one
    // result and, from the other candidate, one refusal. Both must be cleaned up the same.
    const good = s.panes.find((p) => p.key.startsWith(i % 2 ? "synthetic|" : "selfie|"))!;
    expect(good.state, `round ${i}`).toBe("verified");
    sessions.add(s.sessionId);
    await page.getByTestId("bl-reset").click();
    const after = await state(page);
    expect(after.heldBytes, `round ${i}`).toMatchObject({
      captures: 0,
      mattes: 0,
      alphas: 0,
      outputs: 0,
      mockLinks: 0,
    });
    expect(after.liveCanvases, `round ${i}`).toBe(0);
    expect(after.blobUrls, `round ${i}`).toBe(thumbs);
  }
  expect(sessions.size).toBe(10);
  await page.getByTestId("bl-purge").click();
  await page.waitForFunction((n) => window.__backdropLab.state().blobUrls === n, thumbs);
  expect((await state(page)).runs).toEqual([]);
  expect(onlyAllowed(requests, baseURL!)).toEqual([]);
  await expectNothingStored(page);
});

test("the export is numbers and codes: no picture, no mask, no file name", async ({ page }) => {
  needInputs();
  await openLab(page);
  await chooseModels(page, ["synthetic"]);
  await page.getByTestId("bl-device").fill("desktop chromium (test)");
  await loadFixture(page, "scene:syn-1p-exit-clear");
  await run(page);
  const json = JSON.stringify(await page.evaluate(() => window.__backdropLab.exportJson()));
  const csv = await page.evaluate(() => window.__backdropLab.exportCsv());
  expect(json.length).toBeLessThan(20_000);
  expect(json).toContain("desktop chromium (test)");
  expect(json).not.toMatch(/data:image|blob:|base64/);
  expect(json).not.toMatch(/\[(\d+,){200,}/);
  expect(csv.split("\n")[0]).toContain("jobId");
  expect(createHash("sha256").update(csv).digest("hex")).toHaveLength(64);
});

test("placement reuses inference and restores the original JPEG after manual and auto framing", async ({
  page,
}) => {
  needInputs();
  await openLab(page);
  await chooseModels(page, ["modnet"]);
  await loadFixture(page, "photo:p1_astronaut:native");
  await page.getByTestId("bl-backdrop-15").click();
  const control = page.getByTestId("bl-placement");
  await expect(control).toHaveValue("original");
  const first = await run(page);
  const pane = page.getByTestId("bl-pane-modnet-guided");
  await expect(pane).toHaveAttribute("data-placement", "original");
  await control.selectOption("auto");
  await expect(pane).toHaveAttribute("data-placement", "auto");
  await control.selectOption("manual");
  await expect(pane).toHaveAttribute("data-placement", "manual");
  await expect(pane).toContainText("확대 110%");
  const manual = (await state(page)).panes[0]!.sha256;
  expect(manual).not.toBe(first.panes[0]!.sha256);
  await page.locator("#bl-x").press("End");
  await expect(pane).toContainText("좌우 100%");
  expect((await state(page)).panes[0]!.sha256).not.toBe(manual);
  await page.locator("#bl-flip").check();
  await expect(pane).toContainText("배경 좌우 반전");
  const rows = await page.evaluate(
    () => (window.__backdropLab.exportJson() as { runs: unknown[] }).runs,
  );
  expect(rows.at(-1)).toMatchObject({
    placement: "manual",
    backdropZoom: 1.1,
    backdropFlip: true,
    backdropCropX: 1,
    matteFromCache: true,
  });
  await control.selectOption("original");
  await expect(pane).toHaveAttribute("data-placement", "original");
  const last = await state(page);
  expect(last.panes[0]!.sha256).toBe(first.panes[0]!.sha256);
  expect(last.inferenceCalls).toEqual({ modnet: 1 });
});

test("one portrait uses MODNet only, honours the composition and reuses its matte", async ({
  page,
}) => {
  needInputs();
  await openLab(page);
  await loadFixture(page, "photo:p1_astronaut:native");
  await page.getByTestId("bl-backdrop-14").click();
  await page.getByTestId("bl-placement").selectOption("auto");
  await page.getByTestId("bl-refine").selectOption("all");
  await page.getByTestId("bl-portrait").click();
  await settled(page);
  const s = await state(page);
  expect(s.panes).toHaveLength(1);
  expect(s.panes[0]).toMatchObject({ key: "modnet|guided", state: "verified" });
  expect(s.inferenceCalls).toEqual({ modnet: 1 });
  await expect(page.getByTestId("bl-model-selfie")).not.toBeChecked();
  await expect(page.getByTestId("bl-fringe")).toBeChecked();
  await expect(page.getByTestId("bl-islands")).not.toBeChecked();
  await expect(page.getByTestId("bl-pane-modnet-guided")).toHaveAttribute("data-placement", "auto");
  await page.getByTestId("bl-portrait").click();
  await settled(page);
  const last = await state(page);
  expect(last.inferenceCalls).toEqual({ modnet: 1 });
  expect(last.runs.at(-1)).toMatchObject({
    matteFromCache: true,
    outputSha256: s.panes[0]!.sha256,
  });
  const rows = await page.evaluate(
    () => (window.__backdropLab.exportJson() as { runs: { backend: string }[] }).runs,
  );
  expect(rows[0]!.backend).toMatch(/^native-cpu-[1-4]-thread-lab-host$/);
});
