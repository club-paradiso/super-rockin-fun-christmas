import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { ENROLL_SECRET } from "./env";

// Exercise the real worker and both WASM models. Serve only public lab samples for this test.
test("the staff census keeps seven people across two captures and filters a saved copy", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const calls: string[] = [];
  await page.context().route("**/api/admin/analytics/unique", async (route) => {
    const request = route.request();
    const body = request.postDataJSON();
    expect(request.method()).toBe("POST");
    expect(body.all).toBe(true);
    expect(body.source).toBe("all");
    expect(
      Object.keys(body).every((k) => ["all", "afterId", "snapshot", "id", "source"].includes(k)),
    ).toBe(true);
    const entry = (id: string | null, key: string, day = "2026-12-23") => ({ id, key, day });
    if (body.id === undefined) {
      calls.push("list");
      await route.fulfill({
        json:
          body.afterId === ""
            ? { entries: [entry("a", "one"), entry(null, "missing1")], next: "a", snapshot: 1234 }
            : {
                entries: [
                  entry("b", "bad"),
                  entry("c", "two", "2026-12-24"),
                  entry(null, "missing2"),
                  entry("d", "one"),
                ],
                next: null,
                snapshot: 1234,
              },
      });
      return;
    }
    expect(body.snapshot).toBe(1234);
    calls.push(body.id);
    if (body.id === "b") {
      await route.fulfill({ status: 422, body: "" });
      return;
    }
    const form = new FormData();
    const bytes = await readFile("public/retouch/samples/group-7.jpg");
    form.append("shot", new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }), "shot.jpg");
    const data = new Response(form);
    await route.fulfill({
      contentType: data.headers.get("content-type")!,
      body: Buffer.from(await data.arrayBuffer()),
    });
  });
  await page.goto("/admin/login");
  await page.getByLabel("비밀번호", { exact: true }).fill(ENROLL_SECRET);
  await page.getByRole("button", { name: "관리자 화면 열기" }).click();
  await expect(page.getByTestId("staff-name")).toBeVisible();
  await page.goto("/admin/analytics?view=usage&range=today");
  const panel = page.getByTestId("unique-people");
  await expect(panel.getByRole("button")).toBeEnabled();
  await panel.getByRole("radio", { name: "보관 사진 전체" }).check();
  await expect(panel.getByRole("button")).toBeEnabled();
  expect(calls).toEqual([]);
  await panel.getByRole("button").click();
  await expect(panel.getByTestId("unique-result")).toHaveText("7명", { timeout: 60_000 });
  await expect(panel.getByTestId("census-records")).toHaveText("6건");
  await expect(panel.getByTestId("census-files")).toHaveText("5건");
  await expect(panel.getByTestId("census-groups")).toHaveText("1건");
  await expect(panel.getByTestId("census-retakes")).toHaveText("1건");
  await expect(panel.getByTestId("census-captures")).toHaveText("1건");
  await expect(panel.getByTestId("census-returning")).toHaveText("7명");
  await panel.locator("summary").filter({ hasText: "날짜별" }).click();
  await expect(
    panel.getByTestId("census-days").locator("tbody tr").last().locator("td"),
  ).toHaveText(["1", "7", "7", "0", "1", "1", "0"]);
  await expect(panel.getByTestId("census-attendances")).toHaveText("14명");
  await expect(panel.getByTestId("census-summary")).toContainText("일부 집계");
  expect(calls).toEqual(["list", "list", "a", "b", "c"]);
  await expect(panel).toContainText("얼굴 검출 14회");
  await expect(panel).toContainText("삭제·만료 2장");
  await expect(panel).toContainText("분석 실패 1장");
  await expect(panel.getByRole("button")).toBeEnabled();
  await panel.getByRole("radio", { name: "선택 기간" }).check();
  await expect(panel.getByTestId("unique-result")).toHaveCount(0);
  await expect(panel.getByTestId("census-attendances")).toHaveText("—");
});

// Public samples only. The two lighting variants repeat light-woman and east-asian-man.
async function scanPortraits(page: Page, photos: string[][]) {
  const ids = photos.map((_, i) => String(i));
  await page.context().route("**/api/admin/analytics/unique", async (route) => {
    const { id } = route.request().postDataJSON();
    if (id === undefined) {
      await route.fulfill({
        json: {
          entries: ids.map((id) => ({ id, day: "2026-12-25", key: "k" + id })),
          next: null,
          snapshot: 1234,
        },
      });
      return;
    }
    expect(ids).toContain(id);
    const form = new FormData();
    for (const sample of photos[Number(id)]!) {
      const bytes = await readFile(`public/retouch/samples/${sample}.jpg`);
      form.append("shot", new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }), "shot.jpg");
    }
    const data = new Response(form);
    await route.fulfill({
      contentType: data.headers.get("content-type")!,
      body: Buffer.from(await data.arrayBuffer()),
    });
  });
  await page.goto("/admin/login");
  await page.getByLabel("비밀번호", { exact: true }).fill(ENROLL_SECRET);
  await page.getByRole("button", { name: "관리자 화면 열기" }).click();
  await expect(page.getByTestId("staff-name")).toBeVisible();
  await page.goto("/admin/analytics?view=usage&range=today");
  const panel = page.getByTestId("unique-people");
  await panel.getByRole("button").click();
  return panel;
}

test("different portraits stay separate across photos and lighting repeats", async ({ page }) => {
  test.setTimeout(90_000);
  const samples = [
    "dark-woman",
    "older-woman",
    "east-asian-fringe",
    "dark-man",
    "light-woman",
    "outdoor-man",
    "glasses-man",
    "east-asian-man",
    "dim-indoor-sim",
    "backlit-sim",
  ];
  const portraits = samples.map((sample) => [sample]);
  const panel = await scanPortraits(page, portraits);
  await expect(panel.getByTestId("census-attendances")).toHaveText("10명", { timeout: 60_000 });
  await expect(panel.getByTestId("census-captures")).toHaveText("8건");
  await expect(panel.getByTestId("unique-result")).toHaveText("8명");
  await expect(panel.getByTestId("census-summary")).toContainText("모든 사진 분석 완료");
});

test("four-cut strips keep eight people when participants change", async ({ page }) => {
  test.setTimeout(90_000);
  const panel = await scanPortraits(page, [
    ["dark-woman", "older-woman", "east-asian-fringe", "older-woman"],
    ["dark-man", "light-woman", "outdoor-man", "dim-indoor-sim"],
    ["dark-woman", "glasses-man", "east-asian-man", "backlit-sim"],
    ["older-woman", "outdoor-man", "dark-man", "outdoor-man"],
  ]);
  await expect(panel.getByTestId("census-attendances")).toHaveText("12명", { timeout: 60_000 });
  await expect(panel.getByTestId("census-records")).toHaveText("4건");
  await expect(panel.getByTestId("census-groups")).toHaveText("4건");
  await expect(panel.getByTestId("census-captures")).toHaveText("4건");
  await expect(panel.getByTestId("unique-result")).toHaveText("8명");
  await expect(panel.getByTestId("census-summary")).toContainText("모든 사진 분석 완료");
});

test("selected KST dates and source stay isolated, even with only missing evidence on mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const reads: string[] = [];
  await page.context().route("**/api/admin/analytics/unique", async (route) => {
    const body = route.request().postDataJSON();
    expect(body.from).toBe("2026-12-23T15:00:00.000Z");
    expect(body.to).toBe("2026-12-25T15:00:00.000Z");
    expect(body.id).toBeUndefined();
    reads.push(body.source);
    const entries =
      body.source === "booth"
        ? [
            { id: null, key: "same", day: "2026-12-25" },
            { id: null, key: "same", day: "2026-12-24" },
            { id: null, key: null, day: "2026-12-25" },
          ]
        : [];
    await route.fulfill({
      json: { snapshot: Date.parse("2026-12-25T10:00:00Z"), entries, next: null },
    });
  });
  await page.goto("/admin/login");
  await page.getByLabel("비밀번호", { exact: true }).fill(ENROLL_SECRET);
  await page.getByRole("button", { name: "관리자 화면 열기" }).click();
  await expect(page.getByTestId("staff-name")).toBeVisible();
  await page.goto("/admin/analytics?view=usage&range=custom&from=2026-12-24&to=2026-12-25");
  const panel = page.getByTestId("unique-people");
  await expect(panel.getByRole("radio", { name: "선택 기간" })).toBeChecked();
  await panel.getByRole("radio", { name: "부스만" }).check();
  await panel.getByRole("button").click();
  await expect(panel.getByTestId("unique-result")).toHaveText("—");
  await expect(panel.getByTestId("census-records")).toHaveText("3건");
  await expect(panel.getByTestId("census-files")).toHaveText("2건");
  await expect(panel.getByTestId("census-groups")).toHaveText("—");
  await expect(panel.getByTestId("census-summary")).toContainText("집계 불가");
  await panel.locator("summary").filter({ hasText: "날짜별" }).click();
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await panel.getByRole("radio", { name: "휴대폰만" }).check();
  await expect(panel.getByTestId("unique-result")).toHaveCount(0);
  await panel.getByRole("button").click();
  await expect(panel.getByTestId("unique-result")).toHaveText("0명");
  await expect(panel.getByTestId("census-groups")).toHaveText("0건");
  expect(reads).toEqual(["booth", "mobile"]);
});

test("staff review draws in-place, corrects one comparison and never posts answers", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const reads: string[] = [];
  let changed = false;
  let deny = false;
  await page.context().route("**/api/admin/analytics/unique", async (route) => {
    const body = route.request().postDataJSON();
    expect(
      Object.keys(body).every((k) =>
        ["from", "to", "source", "snapshot", "id", "afterId"].includes(k),
      ),
    ).toBe(true);
    const id = body.id;
    if (id === undefined) {
      reads.length = 0;
      return route.fulfill({
        json: {
          snapshot: 1234,
          entries: ["a", "b"].map((id) => ({ id, key: id, day: "2026-12-25" })),
          next: null,
        },
      });
    }
    reads.push(id);
    if (deny && reads.length > 2) return route.fulfill({ status: 403 });
    const sample = id === "a" ? "light-woman" : "dim-indoor-sim";
    const bytes = await readFile("public/retouch/samples/" + sample + ".jpg");
    const form = new FormData();
    form.append("shot", new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }), "shot.jpg");
    const data = new Response(form);
    await route.fulfill({
      headers: { "x-census-file": changed && reads.length > 2 ? "changed" : id },
      contentType: data.headers.get("content-type")!,
      body: Buffer.from(await data.arrayBuffer()),
    });
  });
  await page.goto("/admin/login");
  await page.getByLabel("비밀번호", { exact: true }).fill(ENROLL_SECRET);
  await page.getByRole("button", { name: "관리자 화면 열기" }).click();
  await expect(page.getByTestId("staff-name")).toBeVisible();
  await page.goto("/admin/analytics?view=usage&range=today");
  const panel = page.getByTestId("unique-people");
  await panel.getByRole("checkbox", { name: /중복 판정 검토/ }).check();
  await panel.getByRole("button", { name: "촬영 인원 집계 시작" }).click();
  await expect(panel.locator("canvas")).toBeVisible({ timeout: 60_000 });
  await expect(panel.getByTestId("review-panel")).toContainText("표본 1 / 1");
  expect(reads.sort()).toEqual(["a", "a", "b", "b"]);
  // Intentionally contradict the lighting repeat to exercise a real forced split.
  await panel.getByRole("button", { name: "다른 사람", exact: true }).click();
  await expect(panel.getByTestId("unique-result")).toHaveText("2명");
  await expect(panel.getByTestId("review-result")).toContainText("검토 전 1명");
  await expect(panel.getByTestId("review-result")).toContainText("1/1 (100.0%)");
  await expect(panel.getByTestId("census-retakes")).toHaveText("0건");
  await expect(panel.locator("canvas")).toHaveCount(0);
  await panel.locator("summary").filter({ hasText: "기준별 결과" }).click();
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(reads.length).toBe(4);

  changed = true;
  await panel.getByRole("button", { name: "다시 집계하기" }).click();
  await expect(panel.getByTestId("review-result")).toContainText("다시 열 수 없음 1쌍", {
    timeout: 30_000,
  });
  await expect(panel.getByTestId("unique-result")).toHaveText("1명");
  await expect(panel.locator("canvas")).toHaveCount(0);

  changed = false;
  deny = true;
  await panel.getByRole("button", { name: "다시 집계하기" }).click();
  await expect(panel).toContainText("관리자 로그인과 인원 집계 설정", { timeout: 30_000 });
  await expect(panel.locator("canvas")).toHaveCount(0);
  await expect(panel.getByTestId("unique-result")).toHaveCount(0);
});
