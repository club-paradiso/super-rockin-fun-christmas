import { expect, test } from "@playwright/test";
import { ENROLL_SECRET } from "./env";
import { answerForQr, enrollKiosk, shootAllWithMock, toConsent } from "./helpers";

/**
 * 「촬영 인원」 (D150) in the real server: a booth photo is stored and waits for a run (12:00 and
 * 22:00, or 「지금 분석」, 2026-12-21); staff press 「지금 분석」, the server counts its faces (the
 * YuNet model through onnxruntime-web inside `next start`), and /admin/analytics shows it. The mock
 * camera's picture is synthetic, so this checks the pipeline, not the model's accuracy
 * (tests/unit/people-model.test.ts does that on public-domain samples).
 */
test("a stored photo waits for a run, 「지금 분석」 counts it, /admin/analytics shows it", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  await enrollKiosk(page);
  await shootAllWithMock(page);
  await toConsent(page);
  await answerForQr(page, "no");

  const staff = await browser.newPage();
  await staff.goto("/admin/login");
  await staff.getByLabel("비밀번호", { exact: true }).fill(ENROLL_SECRET);
  await staff.getByRole("button", { name: "관리자 화면 열기" }).click();
  await expect(staff).toHaveURL(/\/admin(\/|$)/);

  // Nothing counts it by itself before the next scheduled run: the card says it is waiting.
  await staff.goto("/admin/analytics?view=usage&range=today");
  const card = staff.getByTestId("people").getByTestId("people-status");
  await expect(card).toHaveAttribute("data-level", "waiting");
  await expect(card).toContainText("다음 자동 분석");
  await card.getByTestId("people-count-run").click();
  await expect(card.getByTestId("people-count-message")).toContainText("끝났어요", {
    timeout: 90_000,
  });
  await expect(async () => {
    await staff.goto("/admin/analytics?view=usage&range=today");
    const coverage = (await staff.getByTestId("people-coverage").textContent()) ?? "";
    const m = coverage.match(/\((\d+)\/(\d+)\)/);
    expect(m, coverage).not.toBeNull();
    expect(Number(m![2])).toBeGreaterThan(0);
    expect(m![1]).toBe(m![2]);
  }).toPass({ timeout: 30_000, intervals: [2_000] });
  // The status card says it in words: everything counted.
  const status = staff.getByTestId("people").getByTestId("people-status");
  await expect(status).toHaveAttribute("data-level", "ok");
  await expect(status).toContainText("모든 사진 분석 완료");
  if (process.env.SCREENSHOTS)
    await staff
      .locator("section", { has: staff.getByTestId("people") })
      .screenshot({ path: "test-results/people-usage.png" });
  await expect(staff.getByTestId("people-total")).toContainText("명");
  await expect(staff.getByTestId("people-histogram")).toBeVisible();
  // The overview has the figure too, with how much was counted.
  await staff.goto("/admin/analytics?range=today");
  await expect(staff.getByText("촬영 인원(추정)").first()).toBeVisible();
  // …and the same status card at the top, with a link to the full section.
  const overviewCard = staff.getByTestId("people-status");
  await expect(overviewCard).toHaveAttribute("data-level", "ok");
  if (process.env.SCREENSHOTS)
    await overviewCard.screenshot({ path: "test-results/people-overview.png" });
  await overviewCard.getByRole("link", { name: /자세히 보기/ }).click();
  await expect(staff).toHaveURL(/view=usage.*#people/);
});
