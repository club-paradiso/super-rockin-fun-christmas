import { test, expect } from "@playwright/test";
import sharp from "sharp";

test.use({
  permissions: ["camera"],
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
    executablePath: process.env.E2E_CHROMIUM_PATH,
  },
  viewport: { width: 390, height: 844 },
});
test("local four-cut session has no API, upload or durable photo queue", async ({ page }) => {
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.method() !== "GET" || r.url().includes("/api/")) writes.push(r.url());
  });
  await page.goto("/booth");
  const button = (name: string) => page.getByRole("button", { name });
  await page.locator("summary").click();
  const save = async (name: string) => {
    const wait = page.waitForEvent("download");
    await button(name).click();
    return (await wait).path();
  };
  const blank = await save("빈 틀 저장");
  const input = page.locator("input[type=file]");
  await input.setInputFiles({
    name: "bad.png",
    mimeType: "image/png",
    buffer: Buffer.from("not png"),
  });
  await expect(page.locator("main").getByRole("alert")).toBeVisible();
  await input.setInputFiles(blank);
  await expect(page.locator("summary")).toContainText("내 프레임 ·");
  await button("카메라 켜기").click();
  await button("2초").click();
  await button("네 컷 촬영하기").click();
  await expect(button("사진 저장")).toBeEnabled({ timeout: 20000 });
  await expect(button("내 프레임")).toHaveAttribute("aria-pressed", "true");
  expect(await sharp(await save("사진 저장")).metadata()).toMatchObject({
    width: 1200,
    height: 3600,
  });
  await button("두 줄 네컷").click();
  await button("흑백").click();
  expect(await sharp(await save("사진 저장")).metadata()).toMatchObject({
    width: 2280,
    height: 1920,
  });
  expect(await sharp(await save("스토리 저장")).metadata()).toMatchObject({
    width: 1080,
    height: 1920,
  });
  await button("다음 사람").click();
  await expect(page.locator("summary")).toContainText("내 프레임 ·");
  await expect(page.locator("img")).toHaveCount(0);
  expect(
    await page.evaluate(async () => ({
      local: localStorage.length,
      db: (await indexedDB.databases()).length,
    })),
  ).toEqual({ local: 0, db: 0 });
  expect(writes).toEqual([]);
});
test("permission refusal recovers without starting capture", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException("denied", "NotAllowedError");
    };
  });
  await page.goto("/booth");
  await page.getByRole("button", { name: "카메라 켜기" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("권한");
  await expect(page.getByRole("button", { name: "카메라 켜기" })).toBeEnabled();
});
