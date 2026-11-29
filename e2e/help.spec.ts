import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { ENROLL_SECRET, PORT, TELEGRAM_FAKE } from "./env";
import { staffedNow } from "../lib/inquiry/hours";

/**
 * 문의 in a real browser at phone size: the first screen's two ways in (자주 묻는 질문 / 문의하기,
 * D129), FAQ buttons, typed questions, 상담사 연결 only after the chatbot has answered, a staff
 * answer arriving from "Telegram", the staff console, and FAQ editing. Telegram is the stand-in
 * the Playwright config starts for the whole run (e2e/fake-telegram.mjs; the app is pointed at it
 * by TELEGRAM_API_ROOT, e2e/env.ts); its webhook calls are made here the way Telegram makes them,
 * with the secret header.
 *
 * The staff chat is shared: photo-review alerts (D127) from other specs land in the same
 * stand-in, as they do in the real chat. So nothing here looks at "the last message": an answer
 * of the bot's is found by the message it replies to, an alert by how it begins.
 */
const ORIGIN = `http://127.0.0.1:${PORT}`;
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
test.describe.configure({ mode: "serial" });

interface Sent {
  id: number;
  method: string;
  text: string;
  replyTo: number | null;
}
/** Everything the bot was asked to send in this run, oldest first. */
async function sent(): Promise<Sent[]> {
  const r = await fetch(`http://127.0.0.1:${TELEGRAM_FAKE.port}/__fake/sent`);
  return ((await r.json()) as { sent: Sent[] }).sent;
}
/** The 문의 alerts ("🔔 상담 #N …"); photo-review alerts begin "[평화의 벽]". */
const alerts = async () => (await sent()).filter((m) => m.text.startsWith("🔔"));
const lastAlert = async () => (await alerts()).at(-1)!;
/** What the bot answered to one staff message ("" until it has). */
const answerTo = async (messageId: number) =>
  (await sent()).find((m) => m.replyTo === messageId)?.text ?? "";
let updateId = 31_000;

/**
 * What Telegram would POST when a staff member writes in the staff chat. Answers with the HTTP
 * status and that message's id (what the bot's answer will reply to).
 */
async function staffWrites(
  request: APIRequestContext,
  text: string,
  replyTo: number | null,
  secret: string | null = TELEGRAM_FAKE.webhookSecret,
) {
  const messageId = ++updateId;
  const response = await request.post("/api/telegram/webhook", {
    headers: secret === null ? {} : { "x-telegram-bot-api-secret-token": secret },
    data: {
      update_id: messageId,
      message: {
        message_id: messageId,
        chat: { id: Number(TELEGRAM_FAKE.chatId) },
        from: { is_bot: false, first_name: "E2E스태프" },
        text,
        // An alert is the bot's own message, and Telegram says so.
        ...(replyTo ? { reply_to_message: { message_id: replyTo, from: { is_bot: true } } } : {}),
      },
    },
  });
  return { status: response.status(), messageId };
}

/** The page settles on Korean or English from the browser's language; the tests speak Korean. */
async function settle(page: Page, view?: "home" | "faq" | "chat") {
  const root = page.getByTestId("help-root");
  // After a tap that changes screens: wait for that screen, not the one being left.
  if (view) await expect(root).toHaveAttribute("data-view", view);
  await expect(root).toHaveAttribute("data-ready", "true");
  if ((await root.getAttribute("data-lang")) !== "ko")
    await page.getByTestId("help-lang-ko").click();
  await expect(root).toHaveAttribute("data-lang", "ko");
}

async function open(page: Page, path: "/help" | "/help/faq" | "/help/chat") {
  await page.goto(path);
  await settle(page);
}

/** 문의하기 with no conversation on this phone. */
async function openFreshChat(page: Page) {
  await page.goto("/help/chat");
  await page.evaluate(() => localStorage.removeItem("ss.help.token"));
  await open(page, "/help/chat");
  await expect(page.getByTestId("help-intro")).toBeVisible();
}

async function ask(page: Page, text: string) {
  await page.getByTestId("help-input").fill(text);
  await page.getByTestId("help-send").click();
}

async function adminLogin(page: Page) {
  await page.goto("/admin/login");
  await page.getByLabel("비밀번호", { exact: true }).fill(ENROLL_SECRET);
  await page.getByRole("button", { name: "관리자 화면 열기" }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

async function staffPage(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await adminLogin(page);
  return { context, page };
}

test("first screen: two ways in, 자주 묻는 질문 and 문의하기; an FAQ button answers at once with no request", async ({
  page,
}) => {
  await open(page, "/help");
  await expect(page.getByRole("heading", { name: "무엇을 도와드릴까요?" })).toBeVisible();
  await expect(page.getByTestId("help-go-faq")).toContainText("자주 묻는 질문");
  await expect(page.getByTestId("help-go-chat")).toContainText("문의하기");
  // The first screen calls nobody and asks nothing (D129): no 상담사 연결, no question box.
  await expect(page.getByTestId("help-staff")).toHaveCount(0);
  await expect(page.getByTestId("help-input")).toHaveCount(0);
  await expect(page.getByTestId("help-privacy")).toContainText("행사가 끝난 뒤 30일 안에 지워요");
  // Staffed or not is the server's clock; the banner must agree with it.
  await expect(page.getByTestId("help-off-hours")).toHaveCount(staffedNow(new Date()) ? 0 : 1);

  await page.getByTestId("help-go-faq").click();
  await expect(page).toHaveURL(/\/help\/faq$/);
  await settle(page, "faq");
  await expect(page.getByRole("heading", { name: "자주 묻는 질문" })).toBeVisible();
  const calls: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/")) calls.push(`${r.method()} ${new URL(r.url()).pathname}`);
  });
  const t0 = Date.now();
  await page.getByTestId("help-faq-print").click();
  await expect(page.getByTestId("help-faq-answer")).toHaveText(
    "인쇄는 하지 않아요. 사진은 QR로 휴대폰에 받아요.",
  );
  const shownIn = Date.now() - t0;
  test.info().annotations.push({ type: "faq-answer-ms", description: String(shownIn) });
  expect(calls).toEqual([]); // a stored answer: no server, no model

  // What the organiser said on 2026-11-29: no cost, where the booth is, and no phone way in.
  await page.getByTestId("help-faq-cost").click();
  await expect(page.getByTestId("help-faq-answer")).toHaveText("비용은 없어요. 무료예요.");
  await page.getByTestId("help-faq-location").click();
  await expect(page.getByTestId("help-faq-answer")).toHaveText(
    "제주성안교회 지하 1층, 식당 옆에 있어요.",
  );
  await expect(page.getByTestId("help-faq-phone-photo")).toHaveCount(0);
  await expect(page.getByText("내 사진으로 참여")).toHaveCount(0);
  await expect(page.getByTestId("help-staff")).toHaveCount(0);

  // The way on when no entry helped: 문의하기, which starts with the chatbot, not a person.
  await page.getByTestId("help-to-chat").click();
  await expect(page).toHaveURL(/\/help\/chat$/);
  await settle(page, "chat");
  await expect(page.getByTestId("help-intro")).toContainText("궁금한 점을 아래에 적어 주세요");
  await expect(page.getByTestId("help-staff")).toHaveCount(0);
  // Nothing was stored for looking around.
  expect(await page.evaluate(() => localStorage.getItem("ss.help.token"))).toBeNull();
  expect(new URL(page.url()).hash).toBe("");

  await page.getByTestId("help-back").click();
  await expect(page).toHaveURL(/\/help$/);
  await expect(page.getByTestId("help-go-chat")).toBeVisible();
});

test("문의하기: the chatbot answers from the FAQ; the same phone, the copied link and an old link continue it", async ({
  page,
  browser,
}) => {
  await openFreshChat(page);
  await ask(page, "운영 시간이 언제예요?");
  const log = page.getByTestId("help-log");
  await expect(log.locator('[data-role="visitor"]')).toHaveText(/운영 시간이 언제예요\?/);
  await expect(log.locator('[data-role="bot"]')).toContainText("저녁 6시부터 9시까지");
  await expect(page.getByTestId("help-status")).toContainText("상담 번호");
  await expect(page.getByTestId("help-input")).toHaveValue("");
  // The chatbot has answered: now a person is on offer, under the answer.
  await expect(page.getByTestId("help-offer")).toContainText("원하는 답을 못 찾으셨나요?");
  await expect(page.getByTestId("help-staff")).toHaveText("상담사 연결");

  // The key to the conversation is after "#", which a browser never sends to a server.
  const token = await page.evaluate(() => localStorage.getItem("ss.help.token"));
  expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
  expect(new URL(page.url()).pathname).toBe("/help/chat");
  expect(new URL(page.url()).hash).toBe(`#c=${token}`);

  await page.reload();
  await expect(log.locator('[data-role="bot"]')).toContainText("저녁 6시부터 9시까지");
  await ask(page, "사진을 인쇄해 주나요?");
  await expect(log.locator('[data-role="bot"]')).toHaveCount(2);
  // "관련 안내" opens that entry on the FAQ screen.
  await log.locator(".help-related a").last().click();
  await expect(page).toHaveURL(/\/help\/faq\?open=print$/);
  await expect(page.getByTestId("help-faq-answer")).toHaveText(
    "인쇄는 하지 않아요. 사진은 QR로 휴대폰에 받아요.",
  );
  // The first screen knows this phone has a chat going.
  await page.getByTestId("help-back").click();
  await expect(page.getByTestId("help-go-chat")).toContainText("하던 문의가 있어요");
  await page.getByTestId("help-go-chat").click();
  await expect(page.getByTestId("help-log").locator('[data-role="bot"]')).toHaveCount(2);

  // Another browser with only the link: the same conversation.
  const other = await browser.newContext({ viewport: { width: 412, height: 915 } });
  const second = await other.newPage();
  await second.goto(`/help/chat#c=${token}`);
  await expect(second.getByTestId("help-log").locator('[data-role="bot"]')).toHaveCount(2);
  // A link from before the screens were split (/help#c=…) still opens its chat.
  await second.evaluate(() => localStorage.removeItem("ss.help.token"));
  await second.goto("/help/faq");
  await second.goto(`/help#c=${token}`);
  await expect(second).toHaveURL(new RegExp(`/help/chat#c=${token}$`));
  await expect(second.getByTestId("help-log").locator('[data-role="bot"]')).toHaveCount(2);
  await other.close();

  // A link nobody was given opens an empty chat, not somebody's.
  const stranger = await browser.newContext();
  const third = await stranger.newPage();
  await third.goto(`/help/chat#c=${"x".repeat(32)}`);
  await expect(third.getByTestId("help-intro")).toBeVisible();
  await expect(third.getByTestId("help-log").locator("li")).toHaveCount(0);
  await expect(third.getByTestId("help-staff")).toHaveCount(0);
  await stranger.close();
});

test("한국어 / English, on all three screens", async ({ page }) => {
  await open(page, "/help");
  await page.getByTestId("help-lang-en").click();
  await expect(page.getByRole("heading", { name: "How can we help?" })).toBeVisible();
  await expect(page.getByTestId("help-go-faq")).toContainText("Common questions");
  await expect(page.getByTestId("help-go-chat")).toContainText("Ask a question");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.getByTestId("help-go-faq").click();
  await expect(page.getByRole("heading", { name: "Common questions" })).toBeVisible();
  await page.getByTestId("help-faq-print").click();
  await expect(page.getByTestId("help-faq-answer")).toHaveText(
    "No, there is no printing. You get your photo on your phone with the QR code.",
  );
  await page.getByTestId("help-to-chat").click();
  await expect(page.getByTestId("help-send")).toHaveText("Send");
  await page.reload();
  await expect(page.getByTestId("help-send")).toHaveText("Send");
  await page.getByTestId("help-lang-ko").click();
  await expect(page.getByTestId("help-send")).toHaveText("보내기");
});

test("abuse is refused, 도배 is slowed down, and the model failing is said out loud", async ({
  page,
}) => {
  await openFreshChat(page);
  await ask(page, "씨발");
  await expect(page.getByTestId("help-notice")).toHaveText(
    "이 메시지는 보낼 수 없어요. 표현을 바꿔 다시 적어 주세요.",
  );
  await expect(page.getByTestId("help-log").locator("li")).toHaveCount(0);
  // Refused, so nothing was stored and nobody can be called yet.
  await expect(page.getByTestId("help-staff")).toHaveCount(0);

  // An outage, then a hung provider (1.5 s timeout in this run): the same honest line, and a
  // person is on offer at once, because the chatbot could not help.
  await ask(page, "mock-outage 운영 시간 알려 주세요");
  const down = page.getByTestId("help-log").locator('[data-code="ai_down"]');
  await expect(down).toHaveCount(1);
  await expect(down.first()).toContainText("지금은 자동 답변이 어려워요");
  await expect(page.getByTestId("help-staff")).toBeEnabled();
  await ask(page, "mock-hang 운영 시간 알려 주세요");
  // While the answer is on its way the question is already on the page.
  await expect(page.getByTestId("help-typing")).toContainText("답을 찾고 있어요");
  await expect(down).toHaveCount(2, { timeout: 8000 });
  await expect(page.getByTestId("help-staff")).toBeEnabled();
  // The FAQ is one tap away, and coming back continues the same chat.
  await page.getByTestId("help-back").click();
  await page.getByTestId("help-go-faq").click();
  await page.getByTestId("help-faq-hours").click();
  await expect(page.getByTestId("help-faq-answer")).toContainText("저녁 6시부터 9시까지");
  await page.getByTestId("help-to-chat").click();
  await expect(down).toHaveCount(2);

  // Six messages a minute per conversation; the seventh is refused and stays in the box.
  for (let i = 0; i < 4; i++) {
    await ask(page, `사진을 인쇄해 주나요? ${i}번`);
    // Two "자동 답변이 어려워요" lines above, then one answer per question.
    await expect(page.getByTestId("help-log").locator('[data-role="bot"]')).toHaveCount(i + 3);
    await expect(page.getByTestId("help-input")).toHaveValue("");
  }
  await ask(page, "한 번 더 물어봐요");
  await expect(page.getByTestId("help-notice")).toHaveText(
    "메시지를 너무 빨리 보내고 있어요. 잠시 뒤에 다시 보내 주세요.",
  );
  await expect(page.getByTestId("help-input")).toHaveValue("한 번 더 물어봐요");
});

test("two questions the FAQ does not answer call a person; a Telegram reply shows on the page; /note and /close", async ({
  page,
  request,
}) => {
  await openFreshChat(page);
  await ask(page, "주차장은 어디에 있어요?");
  await expect(page.getByTestId("help-log").locator('[data-code="out_of_scope"]')).toContainText(
    "자동 안내로 답하기 어려워요",
  );
  await expect(page.getByTestId("help-status")).not.toContainText("스태프를 부르고 있어요");
  // Not solved by the chatbot: the button is on offer, and nobody has been called.
  await expect(page.getByTestId("help-staff")).toBeVisible();
  const before = (await alerts()).length;
  await ask(page, "근처 맛집 추천해 주세요");
  await expect(page.getByTestId("help-status")).toContainText("스태프를 부르고 있어요");
  // Called once: the button is gone, the status line says so.
  await expect(page.getByTestId("help-staff")).toHaveCount(0);

  // The alert staff got: number, reason, summary, recent messages, the console link.
  await expect.poll(async () => (await alerts()).length).toBe(before + 1);
  const alert = await lastAlert();
  expect(alert.text).toMatch(/🔔 상담 #\d+ · 상담사 연결 요청/);
  expect(alert.text).toContain("사유: FAQ에 없는 질문 2회");
  expect(alert.text).toContain("방문자 질문 2개");
  expect(alert.text).toContain("· 방문자: 근처 맛집 추천해 주세요");
  expect(alert.text).toContain(`${ORIGIN}/admin/inquiries?t=`);
  const number = alert.text.match(/#(\d+)/)![1];

  // A call that does not carry the secret changes nothing.
  for (const secret of [null, "wrong-secret-wrong-secret-wrong"])
    expect((await staffWrites(request, "몰래 넣은 답", alert.id, secret)).status).toBe(401);

  // Staff reply to the alert. Time from Telegram's call to the words being on the visitor's screen.
  const t0 = Date.now();
  const reply = await staffWrites(
    request,
    "안녕하세요, 주차는 스태프가 안내해 드릴게요.",
    alert.id,
  );
  expect(reply.status).toBe(200);
  const staffBubble = page.getByTestId("help-log").locator('[data-role="staff"]');
  await expect(staffBubble).toContainText("주차는 스태프가 안내해 드릴게요.", { timeout: 10_000 });
  const delay = Date.now() - t0;
  test.info().annotations.push({ type: "telegram-reply-to-screen-ms", description: String(delay) });
  console.log(`[help] telegram reply → visitor screen: ${delay} ms`);
  expect(delay).toBeLessThan(5_000);
  await expect(staffBubble.locator(".help-msg-who")).toHaveText("STUDIO SHALOM 스태프");
  await expect(page.getByTestId("help-status")).toContainText("스태프와 연결됐어요");
  await expect(page.getByText("몰래 넣은 답")).toHaveCount(0);
  await expect(page.getByText("E2E스태프")).toHaveCount(0);
  expect(await answerTo(reply.messageId)).toBe(`✓ #${number} 방문자에게 전달했어요.`);

  // Not a reply: not delivered, and the bot says how to do it.
  const plain = await staffWrites(request, "저녁 뭐 먹을까요", null);
  await expect.poll(() => answerTo(plain.messageId)).toContain("알림에 ‘답장’으로 보내 주세요");
  // /note: kept for staff only.
  const note = await staffWrites(request, "/note 주차 문의 반복됨, FAQ에 넣기", alert.id);
  await expect.poll(() => answerTo(note.messageId)).toContain("메모를 저장했어요");
  // What the visitor writes now goes to staff, and no chatbot answers it.
  await ask(page, "감사합니다, 어디로 가면 되나요?");
  await expect
    .poll(async () => (await sent()).map((m) => m.text))
    .toContain(`💬 #${number} 방문자: 감사합니다, 어디로 가면 되나요?`);
  await page.waitForTimeout(3_000); // more than one poll
  await expect(page.getByText("저녁 뭐 먹을까요")).toHaveCount(0);
  await expect(page.getByText("FAQ에 넣기")).toHaveCount(0);

  // /close: the visitor is told and can start again.
  await staffWrites(request, "/close", alert.id);
  await expect(page.getByTestId("help-log").locator('[data-code="closed"]')).toContainText(
    "상담이 끝났어요",
    { timeout: 10_000 },
  );
  await expect(page.getByTestId("help-new")).toBeVisible();
  await expect(page.getByTestId("help-staff")).toHaveCount(0);
  const late = await staffWrites(request, "늦은 답장", alert.id);
  await expect.poll(() => answerTo(late.messageId)).toContain("전달 실패: 이미 끝난 상담이에요");
  await page.getByTestId("help-new").click();
  await expect(page.getByTestId("help-intro")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("ss.help.token"))).toBeNull();
});

test("상담사 연결 after the chatbot's answer, a complaint and something broken each call a person", async ({
  page,
}) => {
  for (const [how, reason] of [
    ["button", "상담사 연결 버튼"],
    ["직원이 너무 불친절해요", "불만"],
    ["부스 화면이 멈췄어요", "고장·분실·부상"],
  ] as const) {
    await openFreshChat(page);
    const before = (await alerts()).length;
    if (how === "button") {
      // The chatbot first: a question, its answer, and only then the button (D129).
      await ask(page, "운영 시간이 언제예요?");
      await expect(page.getByTestId("help-log").locator('[data-role="bot"]')).toBeVisible();
      expect((await alerts()).length).toBe(before);
      await page.getByTestId("help-staff").click();
    } else await ask(page, how);
    await expect(page.getByTestId("help-status")).toContainText("스태프를 부르고 있어요");
    await expect.poll(async () => (await alerts()).length).toBe(before + 1);
    expect((await lastAlert()).text).toContain(`사유: ${reason}`);
  }
});

test("사진 삭제 요청 → staff console: details, screenshot, candidates; a reply from /admin reaches the visitor", async ({
  page,
  browser,
}) => {
  await openFreshChat(page);
  await ask(page, "미디어월에 올라간 제 사진 지워 주세요");
  await expect(page.getByTestId("help-log").locator('[data-code="handoff_delete"]')).toContainText(
    "요청이 접수됐어요",
  );
  expect((await lastAlert()).text).toContain("사유: 사진 삭제 요청");

  const form = page.getByTestId("help-deletion");
  await expect(form).toBeVisible();
  await page.getByTestId("help-slot-19").click();
  await form.getByPlaceholder("예: 빨간 체크 틀").fill("빨간 체크 틀, 세 명");
  // A screenshot from the phone's gallery (a tiny PNG here; the page re-draws it as JPEG).
  await page.getByTestId("help-deletion-file").setInputFiles({
    name: "capture.png",
    mimeType: "image/png",
    buffer: await bigPng(page),
  });
  await expect(page.getByTestId("help-log").locator('[data-role="visitor"]').last()).toHaveText(
    /캡처 사진을 보냈어요/,
  );
  const date = await page.getByTestId("help-deletion-date").inputValue();
  await page.getByTestId("help-deletion-submit").click();
  await expect(page.getByTestId("help-deletion-sent")).toBeVisible();
  const deletions = async () => (await sent()).filter((m) => m.text.startsWith("🗑"));
  await expect
    .poll(async () => (await deletions()).at(-1)?.text ?? "")
    .toContain(`날짜: ${date} · 시간: 19시대`);
  const info = (await deletions()).at(-1)!.text;
  expect(info).toContain("설명: 빨간 체크 틀, 세 명");
  expect(info).toContain("캡처 1장: 관리자 화면에서 확인");
  expect(info).toContain("삭제는 관리자 화면에서 사진을 확인한 뒤 직접 해 주세요.");

  // The link in the alert needs the ordinary staff login.
  const link = (await lastAlert()).text.match(/http\S+\/admin\/inquiries\?t=[0-9a-f-]+/)![0];
  const anonymous = await browser.newContext();
  const anon = await anonymous.newPage();
  await anon.goto(link);
  await expect(anon).toHaveURL(/\/admin\/login/);
  await anonymous.close();

  const staff = await staffPage(browser);
  await staff.page.goto(link);
  const view = staff.page.getByTestId("inquiry-thread");
  await expect(view.getByTestId("thread-status")).toHaveText("대기");
  await expect(view.getByTestId("deletion-info")).toContainText(`${date} · 19시대`);
  await expect(view.getByTestId("deletion-info")).toContainText("빨간 체크 틀, 세 명");
  const shot = view.getByRole("img", { name: "방문자가 보낸 캡처" });
  await expect(shot).toBeVisible();
  await expect
    .poll(() => shot.evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBeGreaterThan(0);
  await view.getByTestId("candidate-load").click();
  await expect(view.getByTestId("candidate-count")).toBeVisible();

  // Staff answer from the console: the same conversation the Telegram replies go to.
  await view.getByTestId("inquiry-reply").fill("확인했어요. 사진을 내렸어요.");
  await view.getByTestId("inquiry-send").click();
  await expect(view.getByTestId("thread-log").getByTestId("msg-staff")).toContainText(
    "확인했어요. 사진을 내렸어요.",
  );
  await expect(page.getByTestId("help-log").locator('[data-role="staff"]').last()).toContainText(
    "확인했어요. 사진을 내렸어요.",
    { timeout: 10_000 },
  );
  await expect(page.getByText("공용 관리자")).toHaveCount(0);

  await view.getByTestId("inquiry-reply").fill("12/1 요청, 숨김 처리함");
  await view.getByTestId("inquiry-note").click();
  await expect(view.getByTestId("thread-log").getByTestId("msg-note")).toContainText("숨김 처리함");
  await view.getByTestId("inquiry-close").click();
  await staff.page.getByRole("button", { name: "종료", exact: true }).click();
  await expect(view.getByTestId("thread-status")).toHaveText("종료");
  await expect(page.getByTestId("help-log").locator('[data-code="closed"]')).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByText("숨김 처리함")).toHaveCount(0);
  await staff.context.close();
});

test("staff console: Telegram set-up buttons; an FAQ edit is on the visitor's page at once", async ({
  page,
  browser,
}) => {
  const staff = await staffPage(browser);
  await staff.page.goto("/admin/inquiries");
  const setup = staff.page.getByTestId("inquiry-setup");
  await expect(setup).toContainText("텔레그램 연결됨");
  await expect(setup.getByTestId("inquiry-ai-state")).toHaveText("자동 답변 켜짐");
  // The earlier outage is on the staff screen, not swallowed.
  await expect(staff.page.getByTestId("inquiry-incidents")).toContainText("자동 답변 실패");
  // This server's address is http://127.0.0.1: Telegram needs https, and the console says so.
  await setup.getByTestId("telegram-register").click();
  await expect(setup.getByTestId("telegram-result")).toContainText("공개 https 주소가 없어");
  await setup.getByTestId("telegram-test").click();
  await expect(setup.getByTestId("telegram-result")).toContainText("테스트 알림을 보냈어요");
  await expect
    .poll(async () => (await sent()).some((m) => m.text.includes("문의 알림 테스트")))
    .toBe(true);

  await staff.page.goto("/admin/faq");
  await staff.page.getByTestId("faq-edit-location").click();
  await staff.page.getByTestId("faq-a-ko").fill("E2E 확인용: 본당 1층 로비에 있어요.");
  await staff.page.getByTestId("faq-save").click();
  await expect(staff.page.getByTestId("faq-saved")).toBeVisible();

  await open(page, "/help/faq");
  await page.getByTestId("help-faq-location").click();
  await expect(page.getByTestId("help-faq-answer")).toHaveText(
    "E2E 확인용: 본당 1층 로비에 있어요.",
  );
  // And the automatic answer uses it, word for word.
  await openFreshChat(page);
  await ask(page, "부스는 어디에 있어요?");
  await expect(page.getByTestId("help-log").locator('[data-role="bot"]')).toContainText(
    "E2E 확인용: 본당 1층 로비에 있어요.",
  );

  // Emptied ("not known"): the page does not guess, it sends the guest to 문의하기.
  await staff.page.getByTestId("faq-edit-location").click();
  await staff.page.getByTestId("faq-a-ko").fill("");
  await staff.page.getByTestId("faq-a-en").fill("");
  await staff.page.getByTestId("faq-save").click();
  await expect(staff.page.getByTestId("faq-saved")).toBeVisible();
  await open(page, "/help/faq");
  await page.getByTestId("help-faq-location").click();
  await expect(page.getByTestId("help-faq-answer")).toHaveAttribute("data-empty", "true");
  await expect(page.getByTestId("help-faq-answer")).toContainText("「문의하기」에서 물어봐 주세요");
  // And back to what the organiser said, so the run leaves the FAQ as it found it.
  await staff.page.getByTestId("faq-edit-location").click();
  await staff.page.getByTestId("faq-a-ko").fill("제주성안교회 지하 1층, 식당 옆에 있어요.");
  await staff.page
    .getByTestId("faq-a-en")
    .fill("On basement level 1 (B1) of Jeju Seongan Church, next to the dining hall.");
  await staff.page.getByTestId("faq-save").click();
  await expect(staff.page.getByTestId("faq-saved")).toBeVisible();

  // A new entry, then gone again.
  await staff.page.getByTestId("faq-add").click();
  await staff.page.getByTestId("faq-q-ko").fill("E2E 임시 질문이에요?");
  await staff.page.getByTestId("faq-a-ko").fill("E2E 임시 답이에요.");
  await staff.page.getByTestId("faq-save").click();
  await expect(staff.page.getByText("E2E 임시 질문이에요?")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: /E2E 임시 질문이에요\?/ })).toBeVisible();
  await staff.page
    .locator("li", { hasText: "E2E 임시 질문이에요?" })
    .getByRole("button", { name: "수정" })
    .click();
  await staff.page.getByTestId("faq-delete").click();
  await staff.page.getByRole("button", { name: "지우기", exact: true }).last().click();
  await expect(staff.page.getByText("E2E 임시 질문이에요?")).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: /E2E 임시 질문이에요\?/ })).toHaveCount(0);
  await staff.context.close();
});

for (const [name, viewport] of [
  ["작은 화면 320×568", { width: 320, height: 568 }],
  ["iPhone 390×844", { width: 390, height: 844 }],
  ["Android 412×915", { width: 412, height: 915 }],
] as const) {
  test(`phone layout · ${name}: three screens, nothing runs off the side, large type, big buttons`, async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    const shot = async (file: string) => {
      if (process.env.SCREENSHOTS)
        await page.screenshot({ path: `docs/screenshots/help-${viewport.width}-${file}.png` });
    };
    /** What every screen must keep: no sideways scroll, a header whose two sides never meet. */
    const frame = async (state: string) => {
      const m = await page.evaluate(() => {
        const left = document.querySelector(".help-brand .brand-wordmark, .help-nav")!;
        return {
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          leftRight: left.getBoundingClientRect().right,
          langLeft: document.querySelector(".help-lang-btn")!.getBoundingClientRect().left,
          privacyShown: [...document.querySelectorAll(".help-privacy")].filter(
            (el) => getComputedStyle(el).display !== "none",
          ).length,
        };
      });
      expect(m.overflow, `${state}: sideways overflow`).toBeLessThanOrEqual(0);
      expect(m.langLeft - m.leftRight, `${state}: header`).toBeGreaterThanOrEqual(8);
      return m;
    };
    /** A control a finger can hit: on screen, inside the sides, tall enough. */
    const onScreen = async (testid: string, state: string, minHeight = 56) => {
      const el = page.getByTestId(testid);
      await el.scrollIntoViewIfNeeded();
      const box = (await el.boundingBox())!;
      expect(box.x, `${state}: ${testid} left`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `${state}: ${testid} right`).toBeLessThanOrEqual(viewport.width);
      expect(box.y, `${state}: ${testid} top`).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height, `${state}: ${testid} bottom`).toBeLessThanOrEqual(viewport.height);
      expect(box.height, `${state}: ${testid} height`).toBeGreaterThanOrEqual(minHeight);
    };
    const fontSize = (selector: string) =>
      page.evaluate(
        (sel) => parseFloat(getComputedStyle(document.querySelector(sel)!).fontSize),
        selector,
      );

    // 1. The first screen: both ways in are on screen without scrolling, in large type.
    await page.goto("/help");
    await page.evaluate(() => localStorage.removeItem("ss.help.token"));
    await open(page, "/help");
    expect((await frame("first screen")).privacyShown).toBe(1);
    await onScreen("help-go-faq", "first screen", 88);
    await onScreen("help-go-chat", "first screen", 88);
    expect(await fontSize(".help-choice-title")).toBeGreaterThanOrEqual(22);
    await shot("1-home");

    // 2. 자주 묻는 질문: large buttons, the way on to 문의하기 always on screen.
    await page.getByTestId("help-go-faq").click();
    await settle(page, "faq");
    await page.getByTestId("help-faq-get-photo").click();
    await frame("FAQ open");
    expect(await fontSize(".help-faq-btn")).toBeGreaterThanOrEqual(18);
    expect(await fontSize(".help-faq-answer")).toBeGreaterThanOrEqual(18);
    await onScreen("help-to-chat", "FAQ");
    await shot("2-faq");

    // 3. 문의하기: the question box and 보내기; no 상담사 연결 before the first answer.
    await page.getByTestId("help-to-chat").click();
    await settle(page, "chat");
    expect((await frame("chat, empty")).privacyShown).toBe(1);
    await onScreen("help-input", "chat, empty");
    await onScreen("help-send", "chat, empty");
    // Below 16 px iOS Safari zooms the page when the field is focused.
    expect(await fontSize(".help-input")).toBeGreaterThanOrEqual(16);
    await expect(page.getByTestId("help-staff")).toHaveCount(0);
    await shot("3-chat-empty");

    await ask(page, "운영 시간이 언제예요?");
    await expect(page.getByTestId("help-log").locator('[data-role="bot"]')).toBeVisible();
    await frame("answer");
    expect(await fontSize(".help-bubble")).toBeGreaterThanOrEqual(18);
    await onScreen("help-staff", "answer");
    await onScreen("help-send", "answer");
    await shot("4-chat-answer");

    await ask(page, "미디어월에 올라간 제 사진 지워 주세요");
    await expect(page.getByTestId("help-deletion")).toBeVisible();
    await frame("deletion form");
    await onScreen("help-deletion-submit", "deletion form");
    await shot("5-chat-deletion");
    await context.close();
  });
}

test("the booth and the wall still open (no regression from the new routes)", async ({ page }) => {
  expect((await page.request.get("/kiosk/enroll")).status()).toBe(200);
  expect((await page.request.get("/wall")).status()).toBe(200);
  expect((await page.request.get("/api/wall/feed")).status()).toBe(200);
  expect((await page.request.get("/admin/login")).status()).toBe(200);
});

/** A PNG the size of a phone screenshot, made in the page (no fixture file with a real photo). */
async function bigPng(page: Page): Promise<Buffer> {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 720;
    canvas.height = 1280;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#c9a37f";
    ctx.fillRect(0, 0, 720, 1280);
    ctx.fillStyle = "#2b1a10";
    ctx.fillRect(120, 200, 480, 640);
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  return Buffer.from(base64, "base64");
}
