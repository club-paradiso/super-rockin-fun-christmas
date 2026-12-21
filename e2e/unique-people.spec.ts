import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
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
