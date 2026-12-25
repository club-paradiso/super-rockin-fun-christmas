import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { ENROLL_SECRET } from "./env";

// Exercise the real worker and both WASM models. Serve only public lab samples for this test.
test("the staff census keeps seven people across two copies of a group photo", async ({ page }) => {
  test.setTimeout(90_000);
  const calls: string[] = [];
  await page.context().route("**/api/admin/analytics/unique", async (route) => {
    const request = route.request();
    const body = request.postDataJSON();
    expect(request.method()).toBe("POST");
    expect(body.all).toBe(true);
    expect(Object.keys(body).every((k) => ["all", "afterId", "snapshot", "id"].includes(k))).toBe(
      true,
    );
    if (body.id === undefined) {
      calls.push("list");
      await route.fulfill({
        json:
          body.afterId === ""
            ? { ids: ["a"], unavailable: 1, next: "a", snapshot: 1234 }
            : { ids: ["b", "c"], unavailable: 1, next: null, snapshot: 1234 },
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
  await expect(page).toHaveURL(/\/admin(\/|$)/);
  await page.goto("/admin/analytics?view=usage&range=today");
  const panel = page.getByTestId("unique-people");
  await expect(panel.getByRole("button")).toBeEnabled();
  await panel.getByRole("radio", { name: "보관 사진 전체" }).check();
  await expect(panel.getByRole("button")).toBeEnabled();
  expect(calls).toEqual([]);
  await panel.getByRole("button").click();
  await expect(panel.getByTestId("unique-result")).toHaveText("7명", { timeout: 60_000 });
  await expect(panel.getByTestId("census-records")).toHaveText("5건");
  await expect(panel.getByTestId("census-attendances")).toHaveText("14명");
  await expect(panel.getByTestId("census-captures")).toHaveText("1건");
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
      await route.fulfill({ json: { ids, unavailable: 0, next: null, snapshot: 1234 } });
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
  await expect(page).toHaveURL(/\/admin(\/|$)/);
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
  await expect(panel.getByTestId("unique-result")).toHaveText("8명");
  await expect(panel.getByTestId("census-captures")).toHaveText("8건");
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
  await expect(panel.getByTestId("census-captures")).toHaveText("4건");
  await expect(panel.getByTestId("unique-result")).toHaveText("8명");
  await expect(panel.getByTestId("census-summary")).toContainText("모든 사진 분석 완료");
});
