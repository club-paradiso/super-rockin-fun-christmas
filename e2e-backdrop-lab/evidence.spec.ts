import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  HAS_INPUTS,
  chooseModels,
  loadFixture,
  openLab,
  run,
  state,
  type LabState,
} from "./helpers";

/**
 * Not a check: the run that produces the comparison material (final JPEGs of the public test
 * photographs, pane screenshots, marker readings, timings) into backdrop-lab-evidence/, which
 * is not committed. `BACKDROP_LAB_EVIDENCE=1 npm run test:backdrop-lab -- -g evidence`.
 * Every number it writes is a desktop Chromium number on this machine.
 */
const ON = HAS_INPUTS && process.env.BACKDROP_LAB_EVIDENCE === "1";
const OUT = path.resolve(process.env.BACKDROP_LAB_EVIDENCE_DIR ?? "backdrop-lab-evidence");
const BACKDROPS = ["01", "02", "04", "12", "14", "15"];
const write = (name: string, data: unknown) => {
  mkdirSync(path.dirname(path.join(OUT, name)), { recursive: true });
  writeFileSync(
    path.join(OUT, name),
    typeof data === "string" ? data : `${JSON.stringify(data, null, 2)}\n`,
  );
};

async function saveFinals(page: Page, dir: string): Promise<void> {
  mkdirSync(path.join(OUT, dir), { recursive: true });
  for (const pane of await page.locator(".bl-pane[data-state='verified']").all()) {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      pane.getByTestId("bl-save").click(),
    ]);
    await download.saveAs(path.join(OUT, dir, download.suggestedFilename()));
  }
}

async function chooseBackdrop(page: Page, id: string, panes: number): Promise<LabState> {
  await page.getByTestId(`bl-backdrop-${id}`).click();
  await page.waitForFunction(
    ([bid, n]) => {
      const s = window.__backdropLab.state();
      const done = s.runs.filter(
        (r) =>
          r.backdropId === bid &&
          r.captureId === s.captureId &&
          (r.state === "verified" || r.state === "failed"),
      );
      return (
        done.length >= (n as number) &&
        s.panes.every((p) => p.state === "verified" || p.state === "failed")
      );
    },
    [id, panes] as const,
    { timeout: 120_000 },
  );
  return state(page);
}

test.describe("evidence", () => {
  test.skip(!ON, "set LAB_INPUT_DIR and BACKDROP_LAB_EVIDENCE=1");
  test.setTimeout(1_800_000);
  // "Save this public fixture's result on this computer?": yes, that is what this run is for.
  test.beforeEach(({ page }) => void page.on("dialog", (d) => void d.accept()));

  test("matrix: public photographs × six backdrops × two candidates", async ({ page }) => {
    await openLab(page);
    const automatic = process.env.BACKDROP_LAB_AUTO === "1";
    if (automatic) await page.getByTestId("bl-placement").selectOption("auto");
    const fixtures = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLOptionElement>("#bl-fixture option")]
        .map((o) => o.value)
        .filter((v) => v.startsWith("photo:") && v.endsWith(":native")),
    );
    const rows: unknown[] = [];
    for (const fixture of fixtures) {
      const id = fixture.split(":")[1]!;
      await page.getByTestId("bl-reset").click();
      await page.getByTestId("bl-backdrop-01").click(); // the choice of backdrop outlives a session
      await loadFixture(page, fixture);
      let s = await run(page);
      for (const backdrop of BACKDROPS) {
        if (backdrop !== "01") s = await chooseBackdrop(page, backdrop, s.panes.length);
        await saveFinals(page, `matrix/${id}`);
        for (const p of s.panes)
          rows.push({
            fixture: id,
            backdrop,
            pane: p.key,
            state: p.state,
            error: p.error,
            sha256: p.sha256,
            readings: p.readings,
          });
        if (backdrop === "01" || backdrop === "15") {
          await page.getByTestId("bl-panes").screenshot({
            path: path.join(OUT, `screens/${id}-${backdrop}-final-and-slots.jpg`),
            type: "jpeg",
            quality: 82,
          });
        }
      }
      await page.getByTestId("bl-view-all").click();
      await page.getByTestId("bl-slots").uncheck();
      await page.getByTestId("bl-panes").screenshot({
        path: path.join(OUT, `screens/${id}-15-six-stages.jpg`),
        type: "jpeg",
        quality: 82,
      });
      await page.getByTestId("bl-slots").check();
      await page.getByTestId("bl-view-final").click();
      expect((await state(page)).inferenceCalls).toBeTruthy();
    }
    const s = await state(page);
    write("matrix.json", {
      automatic,
      fixtures,
      backdrops: BACKDROPS,
      rows,
      inferenceCalls: s.inferenceCalls,
    });
    write("matrix-export.json", await page.evaluate(() => window.__backdropLab.exportJson()));
  });

  test("contamination: markers in the background and the same shapes in a hand", async ({
    page,
  }) => {
    await openLab(page);
    const rows: unknown[] = [];
    const options = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLOptionElement>("#bl-fixture option")].map((o) => o.value),
    );
    // The photographs with the real candidates.
    for (const fixture of options.filter((v) => v.startsWith("photo:") && !v.endsWith(":native"))) {
      await page.getByTestId("bl-reset").click();
      await page.getByTestId("bl-backdrop-01").click(); // the choice of backdrop outlives a session
      await loadFixture(page, fixture);
      let s = await run(page);
      for (const backdrop of ["01", "15"]) {
        if (backdrop !== "01") s = await chooseBackdrop(page, backdrop, s.panes.length);
        const name = fixture.replace(/:/g, "-");
        await page.getByTestId("bl-panes").screenshot({
          path: path.join(OUT, `screens/contamination-${name}-${backdrop}.jpg`),
          type: "jpeg",
          quality: 82,
        });
        for (const p of s.panes)
          rows.push({
            fixture,
            backdrop,
            pane: p.key,
            state: p.state,
            error: p.error,
            readings: p.readings,
          });
      }
    }
    // The drawn scenes with the drawn truth and the deliberately wrong one: the check of the check.
    await chooseModels(page, ["synthetic", "synthetic-residual"]);
    for (const fixture of options.filter((v) => v.startsWith("scene:"))) {
      await page.getByTestId("bl-reset").click();
      await page.getByTestId("bl-backdrop-01").click(); // the choice of backdrop outlives a session
      await loadFixture(page, fixture);
      const s = await run(page);
      for (const p of s.panes)
        rows.push({
          fixture,
          backdrop: "01",
          pane: p.key,
          state: p.state,
          error: p.error,
          readings: p.readings,
        });
      await page.getByTestId("bl-panes").screenshot({
        path: path.join(OUT, `screens/contamination-${fixture.replace(/:/g, "-")}-01.jpg`),
        type: "jpeg",
        quality: 82,
      });
    }
    write("contamination.json", rows);
  });

  test("timings: desktop Chromium, both profiles, both MediaPipe runtimes", async ({ page }) => {
    await openLab(page);
    const out: unknown[] = [];
    for (const profile of ["legacy", "standard"]) {
      for (const runtime of ["nosimd", "simd"]) {
        await page.getByTestId("bl-purge").click(); // cold: engines shut down
        await page.getByTestId("bl-profile").selectOption(profile);
        await page.getByTestId("bl-runtime").selectOption(runtime);
        for (let i = 0; i < 6; i++) {
          await loadFixture(page, "photo:p6_sts132:native");
          await run(page);
          await page.getByTestId("bl-reset").click();
        }
        const data = (await page.evaluate(() => window.__backdropLab.exportJson())) as {
          runs: Record<string, unknown>[];
          responsiveness: unknown;
          heldBytes: unknown;
        };
        out.push({
          profile,
          mediaPipeRuntime: runtime,
          runs: data.runs,
          responsiveness: data.responsiveness,
        });
      }
    }
    const capabilities = (
      (await page.evaluate(() => window.__backdropLab.exportJson())) as { environment: unknown }
    ).environment;
    write("timings.json", {
      environment: capabilities,
      note: "desktop Chromium on the machine that ran this; not a tablet number",
      sets: out,
    });
  });
});

test("evidence: repeated edge colour on public portraits", async ({ page }) => {
  test.skip(!ON, "set LAB_INPUT_DIR and BACKDROP_LAB_EVIDENCE=1");
  test.setTimeout(600_000);
  page.on("dialog", (dialog) => void dialog.accept());
  await openLab(page);
  await chooseModels(page, ["modnet"]);
  await page.getByTestId("bl-backdrop-15").click();
  await page.getByTestId("bl-fringe").check();
  for (const profile of ["legacy", "standard"]) {
    await page.getByTestId("bl-profile").selectOption(profile);
    for (const id of ["p1_astronaut", "p4_artemis"]) {
      for (let i = 0; i < 6; i++) {
        await page.getByTestId("bl-reset").click();
        await loadFixture(page, `photo:${id}:native`);
        const s = await run(page);
        expect(s.panes[0]?.state).toBe("verified");
        if (i === 0) await saveFinals(page, `edge/${profile}/${id}`);
      }
    }
  }
  write("edge-timings.json", await page.evaluate(() => window.__backdropLab.exportJson()));
});
