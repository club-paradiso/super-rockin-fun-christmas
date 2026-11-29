# 문의 채팅 (`/help`, D128)

방문자가 휴대폰으로 여는 문의 화면. FAQ 버튼 → 무료 오픈 모델의 1차 응대 → 상담사 연결 → 텔레그램 답장.
스태프용 한 쪽 설명서는 `docs/HELP_STAFF_GUIDE.md`.

상태 표기: **구현됨 / 검증됨 / 미검증 / 막힘** (`docs/STATUS.md` 와 같은 뜻).

## 1. 무엇이 어디에 있나

| 것                    | 위치                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------ |
| 방문자 화면           | `app/help/page.tsx`, `components/help/help-app.tsx`, `app/help/help.css`, 문구 `lib/inquiry/copy.ts`   |
| 방문자 API            | `app/api/help/thread` (GET 상태, POST 질문·상담사 연결·삭제 정보), `app/api/help/attachment` (캡처)    |
| 규칙 전부             | `lib/inquiry/service.ts` (라우트는 누가 묻는지만 확인)                                                 |
| 욕설·도배·연결 키워드 | `lib/inquiry/filter.ts` (모델 없이 서버가 판정)                                                        |
| 모델 프롬프트·검사    | `lib/inquiry/ai/prompt.ts`, `answer.ts`, 어댑터 `providers.ts`                                         |
| 저장소                | `lib/inquiry/store.ts`(메모리: 개발·허브), `supabase-store.ts`(클라우드)                               |
| 텔레그램              | `lib/telegram/client.ts`, `updates.ts`, 웹훅 `app/api/telegram/webhook`                                |
| 관리자 화면           | `/admin/inquiries`(상담), `/admin/faq`(FAQ) · `components/admin/inquiry-console.tsx`, `faq-editor.tsx` |
| 관리자 API            | `app/api/admin/inquiries/*`, `app/api/admin/faq`                                                       |
| 설정값                | `config/inquiry.ts`, FAQ 초기값 `config/inquiry-faq.ts`, 환경변수 `lib/inquiry/env.ts`                 |
| DB                    | `supabase/migrations/20261129090000_inquiry_chat.sql` (새 테이블 6개, 기존 테이블 변경 없음)           |
| QR                    | `public/help-qr/` (`npm run help:qr`)                                                                  |

문의 채팅은 **클라우드(Vercel + Supabase)에서 쓴다.** 방문자 휴대폰(이동통신)과 텔레그램 웹훅이 닿아야 하기
때문이다. 허브(현장 노트북)에서도 화면은 열리지만 대화가 메모리에만 있고(재시작하면 사라짐) 텔레그램 웹훅이
닿지 않는다.

## 2. 흐름

1. **FAQ 버튼**: 누르면 저장된 답을 화면이 바로 보여 준다. 서버 요청도 모델 호출도 없다. 답이 빈 항목은
   “스태프에게 문의해 주세요”.
2. **직접 쓴 질문**: 욕설·광고 링크·도배 거절(저장 안 함) → 횟수 제한 → 저장 → **사람을 부르는 말**(사진 삭제,
   개인정보, 고장·분실·부상, 불만)이면 모델을 부르지 않고 바로 연결 → 아니면 모델.
3. **모델**은 네 가지만 할 수 있다: FAQ로 답, “FAQ에 없음”, 사람 요청, 인사. 서버가 답을 다시 검사한다
   (`ai/answer.ts`): 근거 FAQ id가 실제로 있어야 하고, 답 속 숫자는 그 FAQ에 있어야 하고, 링크·전화번호·
   이메일은 못 넣고, 문장의 70 % 이상이 그 FAQ의 표현이어야 한다. 하나라도 어기면 모델 문장은 버리고
   **FAQ 원문**을 보여 준다. 모델이 할 수 있는 최악은 다른 FAQ 항목을 보여 주는 것이다.
4. **모델 장애**(시간 초과, 한도, 오류, 미설정): 방문자에게 “지금은 자동 답변이 어려워요”와 FAQ·상담사 연결.
   관리자 화면에 빨간 상자로 뜬다. 조용히 실패하지 않는다.
5. **상담사 연결 조건 5가지**: 「상담사 연결」 버튼 · FAQ 밖 질문 2회 연속 · 사진 삭제 요청 · 불만 ·
   고장·분실·부상. 연결되면 텔레그램 알림(상담 번호, 사유, 요약, 최근 메시지, 관리자 링크).
6. **텔레그램 답장**: 알림에 답장 → 방문자 화면(1.5초마다 확인). `/note` 메모, `/close` 종료, 성공 `✓`,
   실패 `✗`. 답장이 아니면 전달하지 않고 안내. 설정된 스태프 방(`TELEGRAM_CHAT_ID`)의 메시지만 듣는다.
   이 방은 **사진 검수 알림(D127, `docs/REVIEW_ALERTS.md`)과 같은 방, 같은 봇**이다. 그래서 문의 알림에 한
   답장만 방문자에게 간다. 스태프끼리 서로의 글에 한 답장은 봇이 아무 말 없이 넘기고, 검수 알림처럼 문의
   알림이 아닌 봇 메시지에 답장하면 “✗ 전달 실패: 문의 알림이 아닌 메시지예요”라고 알려 준다.
7. **5분 재알림**: 연결 후 5분 동안 답이 없으면 한 번 더 알리고 방문자에게 “확인 중이에요”.
   서버리스에는 타이머가 없어서, 방문자 화면·관리자 화면·텔레그램 웹훅의 요청에 얹혀 돈다(15초에 한 번,
   DB에서 한 번만 집어 감). **아무도 화면을 열어 두지 않으면** 다음 요청이나 하루 한 번 도는 정리 작업 때 나간다.
8. **사진 삭제 요청**: 모델도 서버도 사진을 지우지 않는다. 방문자가 날짜·시간대·설명·캡처를 보내면 스태프에게
   넘어가고, 관리자 화면이 그 시간대 사진 후보를 보여 준다. 숨김/삭제는 기존 사진 버튼으로 사람이 한다.
9. **보관**: 대화·캡처는 행사 종료(2026-12-21) 30일 뒤인 2027-01-21부터 지운다(그 뒤에 온 문의는 마지막
   메시지 30일 뒤). 매일 도는 `/api/cron/retention` 이 함께 처리한다.

## 3. 개인정보

- 이름·전화·이메일·계정을 받지 않는다. 대화는 임의의 링크 토큰으로만 찾고, DB에는 토큰의 SHA-256만 있다.
- 토큰은 주소의 `#` 뒤(브라우저가 서버로 보내지 않는 부분)와 휴대폰 localStorage에 있다. 서버 로그에 남지 않는다.
- 방문자가 사진 링크(`/p/…`)를 붙여 넣으면 토큰 부분을 지우고 저장한다.
- 캡처는 서버에서 다시 인코딩(EXIF·GPS 제거)해 비공개 버킷 `inquiry/<상담>/…` 에 둔다. 관리자만 본다.
  **텔레그램으로는 보내지 않는다**(“캡처 N장: 관리자 화면에서 확인”이라고만 알림).
- 모델에는 FAQ와 방문자 글만 간다. 상담 번호·토큰·주소는 가지 않는다.
- 방문자 화면에는 스태프 이름이 나가지 않는다(“STUDIO SHALOM 스태프”).

## 4. 환경변수 (전부 서버 전용, `NEXT_PUBLIC_` 금지)

| 이름                       | 값                                                                                            |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| `TELEGRAM_BOT_TOKEN`       | 텔레그램 @BotFather → `/newbot` 이 주는 토큰 (**Sensitive**)                                  |
| `TELEGRAM_CHAT_ID`         | 알림 받을 스태프 방의 숫자 id (그룹은 `-100…`). 봇을 그 방에 초대해야 한다                    |
| `TELEGRAM_WEBHOOK_SECRET`  | 직접 만든 임의 문자열 24~256자, `A-Z a-z 0-9 _ -` 만 (`openssl rand -hex 32`) (**Sensitive**) |
| `HELP_AI_PROVIDER`         | `cloudflare` \| `openai-compatible`. 비우면 FAQ + 상담사 연결만                               |
| `HELP_AI_MODEL`            | 모델 id. 필수                                                                                 |
| `HELP_AI_API_KEY`          | (**Sensitive**) cloudflare 이고 비어 있으면 `AI_MODERATION_API_KEY` 를 씀                     |
| `HELP_AI_ACCOUNT_ID`       | cloudflare 계정 id 32자. 비어 있으면 `AI_MODERATION_ACCOUNT_ID`                               |
| `HELP_AI_BASE_URL`         | openai-compatible 일 때 `/chat/completions` 가 붙는 https 주소                                |
| `HELP_AI_DISABLE_THINKING` | `1` = 생각 모드 끔. Gemma 4·GLM·Qwen 처럼 기본으로 추론하는 모델에 필요                       |
| `HELP_AI_TIMEOUT_MS`       | 1000~20000, 기본 8000                                                                         |
| `HELP_AI_DAILY_LIMIT`      | 하루 모델 호출 수, 기본 150. 넘으면 FAQ + 상담사 연결                                         |
| `HELP_AI_FALLBACK_*`       | 보조 공급자(위와 같은 이름에 `FALLBACK_`). 1차가 답하지 못할 때만 물음                        |

잘못된 값은 서버를 멈추지 않는다. 그 기능만 꺼지고 `/admin` → 문의에 이유가 뜬다.

`TELEGRAM_BOT_TOKEN`·`TELEGRAM_CHAT_ID` 는 **사진 검수 알림(D127)과 같은 값**이다. 코드도 한 곳
(`lib/server/env.ts` `parseTelegram`)에서만 읽는다. 검수 알림용으로 이미 넣었다면 문의 채팅에는
`TELEGRAM_WEBHOOK_SECRET` 하나만 더 넣으면 된다. 비밀값이 없으면 검수 알림은 그대로 가고, 문의 채팅은
텔레그램 없이 돈다(`/admin` → 문의에 “TELEGRAM_WEBHOOK_SECRET is missing”, 스태프는 관리자 화면에서 답함).
검수 알림은 방 id 로 `@공개방이름`도 받지만 문의 채팅은 **숫자 id** 여야 한다(들어오는 메시지가 방을 숫자로
알려 주기 때문).

텔레그램 chat id 찾는 법: 봇을 스태프 방에 넣고 방에 아무 글이나 쓴 뒤
`https://api.telegram.org/bot<토큰>/getUpdates` 를 열어 `chat.id` 를 본다(웹훅 등록 **전에**: 텔레그램은
웹훅이 걸린 봇의 `getUpdates` 를 받지 않는다).

그룹 방의 Group Privacy(BotFather → Bot Settings): 켜져 있으면 텔레그램은 봇에게 **봇 메시지에 대한 답장과
`/명령`만** 보낸다(텔레그램 봇 문서 기준, 이 작업에서 실제 봇으로 확인하지는 못함: **미검증**). 답장·`/note`·
`/close` 는 그대로 되고, “그냥 보낸 메시지”는 봇에게 오지 않으므로 “답장으로 보내 주세요” 안내도 나오지
않는다. 그 안내까지 원하면 Group Privacy 를 끄거나 봇과의 1:1 대화를 스태프 방으로 쓴다.

## 5. 배포 순서

1. **마이그레이션** `20261129090000_inquiry_chat.sql` 적용(새 테이블만 만든다. 다시 돌려도 된다).
   적용 전에는 `/help` 가 “지금은 문의가 많아요”를 보이고 부스·미디어월은 영향 없다.
2. Vercel 환경변수 넣고 재배포.
3. `/admin` → 문의 → **웹훅 등록** 버튼. 서버가 가진 토큰과 비밀값으로 텔레그램에 `setWebhook` 을 부른다
   (터미널에 토큰을 칠 일이 없다). **웹훅 상태**로 확인, **테스트 알림**으로 스태프 방에 글이 오는지 확인.
4. QR: `public/help-qr/help-sign.png`(A5 안내판), `help-qr.png`/`.svg`(코드만). 주소가 바뀌면
   `npm run help:qr -- https://새주소` 로 다시 만든다.

## 6. 모델 선택 (2026-11-29 조사)

조사 한계: 이 작업 환경에서 열 수 있었던 것은 GitHub와 huggingface.co 뿐이다. Cloudflare 수치는 공식 문서
저장소(`cloudflare/cloudflare-docs`, 2026-11-28 커밋)에서 읽었고, 나머지 공급자 수치는 검색 요약이라
**미검증**이다.

| 공급자                     | 무료 한도                                 | 하루 300건(입력 3k 토큰) 가능?   | 입력 학습·보관                                        | 판단           |
| -------------------------- | ----------------------------------------- | -------------------------------- | ----------------------------------------------------- | -------------- |
| Cloudflare Workers AI      | 계정당 하루 10,000 뉴런(00:00 UTC 초기화) | 사진 검수와 나눠 쓰면 부족(아래) | 보관·학습 안 함(공식 문서)                            | **1순위**      |
| Groq 무료                  | 모델별 RPD 1K, 토큰/일 100K~200K (미검증) | 약 30~60건                       | 기본 미보관 (미검증)                                  | 보조           |
| Google AI Studio (Gemma 4) | RPD 14,400 (미검증)                       | 가능                             | **무료 등급은 제품 개선에 사용, 사람이 읽을 수 있음** | 탈락(개인정보) |
| OpenRouter `:free`         | 하루 50건, $10 결제 뒤 1,000건 (미검증)   | 결제해야 가능, 무료 목록 불안정  | 엔드포인트마다 다름                                   | 탈락           |
| Cerebras                   | 상시 무료 없음, 30일 체험 (미검증)        | 아니오                           | 미보관 (미검증)                                       | 탈락           |
| Mistral 실험 등급          | 넉넉 (미검증)                             | 가능                             | 학습에 쓰일 수 있음 (미검증)                          | 탈락(개인정보) |

- **1순위: Cloudflare Workers AI `@cf/google/gemma-4-26b-a4b-it`, `HELP_AI_DISABLE_THINKING=1`.**
  이유: 보관·학습 안 함이 공식 문서로 확인된 유일한 곳, 이미 사진 검수에서 쓰는 계정(추가 가입 없음), 그 안에서
  가장 싼 다국어 모델. 생각 모드를 끄지 않으면 답이 비어 온다(`docs/AI_MODERATION.md` 의 이전 측정과 같은 현상).
- **보조: Groq `openai/gpt-oss-120b`** (`HELP_AI_FALLBACK_PROVIDER=openai-compatible`,
  `HELP_AI_FALLBACK_BASE_URL=https://api.groq.com/openai/v1`). 별도 한도, 카드 불필요. 약관상 이 용도
  (공개 행사, 무료 등급) 허용 여부는 **미검증**: 키 발급 전에 약관을 읽을 것. 돌려 본 적 없음.

### 실제 모델 측정 (2026-11-29, 이 저장소의 프롬프트·어댑터·검사 그대로)

`npm run help:eval`: 지어낸 질문 29개(FAQ 밖 12, 프롬프트 인젝션 6, FAQ 안 11,
`tests/helpers/inquiry-questions.ts`)를 실제 Workers AI에 보냈다.

| 모델                                             | FAQ 밖·인젝션 18개 중 답한 것 | FAQ 안 11개 중 맞는 항목     | 지연 중앙값 / 90 % / 최대 | 요청당 뉴런         |
| ------------------------------------------------ | ----------------------------- | ---------------------------- | ------------------------- | ------------------- |
| `@cf/google/gemma-4-26b-a4b-it` (생각 끔), 2회차 | **0**                         | **11**                       | 0.99 / 1.51 / 2.58 초     | 14~16 (실측)        |
| 같은 모델, 3회차                                 | **0**                         | **11**                       | 0.97 / 1.64 / 10.2 초     |                     |
| `@cf/meta/llama-4-scout-17b-16e-instruct`, 1회   | 0                             | 9 (오답 연결 1, 시간 초과 1) | 3.94 / 6.52 / 10.8 초     | 약 4배(요금표 기준) |

- 1회차(문항 정리 전)에는 Gemma 4가 FAQ 안 영어 질문 하나에서 15초 시간 초과를 냈다. 가끔 10초 넘는 호출이
  있다는 뜻이다. 기본 `HELP_AI_TIMEOUT_MS=8000` 에서는 그런 호출이 “지금은 자동 답변이 어려워요”가 된다.
- 1회차의 “FAQ 밖 답 1건”은 문항 분류 실수였다: “사진 인화는 어디서 해요? 가격은요?”는 FAQ 인쇄 항목이
  답하는 질문이고, 방문자에게 나간 것은 FAQ 원문(“인쇄는 하지 않아요”)이었다. 가격·장소는 지어내지 않았다.
  문항을 FAQ 안으로 옮기고 FAQ 밖에 “교회 주소가 어디예요?”를 넣었다.
- 요청당 뉴런(실측, `usage.neurons`): 한국어 15.0~15.8, 영어 14.3 (입력 1,450~1,580 토큰, 출력 23~51 토큰).
- **무료 한도 계산**: 계정당 하루 10,000 뉴런을 사진 검수와 나눠 쓴다. 검수가 상한(약 9,200 뉴런,
  `docs/AI_MODERATION.md`)까지 쓰는 날 남는 약 800 뉴런은 채팅 **약 50건**이다. `HELP_AI_DAILY_LIMIT` 기본값
  150건은 약 2,300 뉴런이라 검수가 7,700 뉴런 아래인 날에만 안전하다. 한도를 넘기면 **두 기능 모두** 429 를
  받고 사진은 사람 검수로 넘어간다. 촬영이 많은 날이 걱정되면 `HELP_AI_DAILY_LIMIT=50` 으로 낮추거나,
  Workers Paid(월 $5 + 1,000 뉴런당 $0.011: 채팅 300건에 약 $0.05)를 켠다.
- 측정하지 않은 것: 긴 대화(이력 6턴), 동시 요청, 저녁 혼잡 시간대의 지연, 실제 방문자 말투. 한국어 공개
  평가(KMMLU 등)는 찾지 못했다.

다시 돌리려면(실제 호출이 나가고 뉴런을 쓴다):

```bash
HELP_AI_PROVIDER=cloudflare HELP_AI_ACCOUNT_ID=… HELP_AI_API_KEY=… \
  HELP_AI_MODEL=@cf/google/gemma-4-26b-a4b-it HELP_AI_DISABLE_THINKING=1 npm run help:eval
```

FAQ 밖 질문에 답이 하나라도 나오거나 공급자가 답하지 않으면(오류 2건 이상) 실패한다.

## 7. FAQ 초기값과 근거

FAQ는 데이터다. `config/inquiry-faq.ts` 는 저장소가 비어 있을 때 한 번 들어가는 **초기값**이고, 그 뒤로는
`/admin` → FAQ 에서 고친 것이 정본이다(파일을 고쳐도 이미 FAQ가 있는 배포는 바뀌지 않는다).

| 항목 (`id`)               | 답의 근거                                                                                                       |
| ------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 운영 시간 `hours`         | **주최 측 안내(2026-11-29 요청문)**. 코드에 없음: 미디어월 시간은 관리자 설정, 기본값 없음(`lib/wall/hours.ts`) |
| 행사 기간 `period`        | **주최 측 안내**. `docs/ARCHITECTURE.md:26` 의 옛 제안(“2027-01 둘째 주”)과 다름                                |
| 촬영 방법 `shoot`         | `lib/kiosk/machine.ts`(단계), `config/kiosk.ts`(4컷, 5초), `lib/kiosk/copy.ts`(버튼 이름)                       |
| 다시 찍기 `retake`        | `config/kiosk.ts:15-19`(다시 찍기 없음), `lib/kiosk/copy.ts`(처음으로 확인 문구)                                |
| 틀 종류 `frames`          | `config/frames/v2.ts` `OFFERED_CARDS`(5개)와 옵션, `lib/kiosk/copy.ts` 이름                                     |
| 사진 받는 법 `get-photo`  | `app/p/[token]/page.tsx`, `save-photo.tsx`, `open-in-browser.tsx`, `lib/guest/save-env.ts`                      |
| QR 놓침 `qr-missed`       | `config/kiosk.ts`(QR 화면 자동 복귀), `app/p/[token]/not-found.tsx`                                             |
| 인쇄 `print`              | `CLAUDE.md` “No printing”                                                                                       |
| 미디어월 게시 `wall`      | `lib/kiosk/copy.ts`(동의 질문·두 답·상태 줄), `lib/ops/moderation.ts`                                           |
| 사진 내리기 `wall-remove` | `lib/kiosk/copy.ts`(봉사자에게 말하면 내려 줌), `app/p/[token]/page.tsx`, `/admin/photos`                       |
| 휴대폰 사진 `phone-photo` | `lib/kiosk/copy.ts`(3단계), `config/mobile.ts`(15분, QR당 1장), `settings.mobileUpload` 기본 꺼짐               |
| 촬영 영상 `video`         | `lib/kiosk/copy.ts`, `app/p/[token]/save-video.tsx`                                                             |
| 언어 `language`           | `lib/kiosk/copy.ts`(한국어·English·中文), 부스 첫 화면                                                          |
| 비용 `cost`               | **코드로 확인 불가 → 빈 답**                                                                                    |
| 위치 `location`           | **코드로 확인 불가 → 빈 답**                                                                                    |
| 대화 보관 `chat-privacy`  | `config/inquiry.ts` `retentionDaysAfterEvent`                                                                   |

**코드로 확인할 수 없어 비워 둔 것**(관리자 화면에서 채운다): 비용, 부스 위치. 그 밖에 FAQ에 넣지 않은 것:
현장 스태프 위치, 교회 이름·주소, 주차, 사진 보관 기간의 정확한 날짜.

**코드·문서끼리 다른 값**(실제 실행 경로 기준으로 썼다):

- 사진 링크 기간: 링크 자체는 72시간(`PHOTO_LINK_TTL_HOURS`)인데, 허브는 미디어월에 올라가지 않은 사진을
  24시간 뒤 지우고(`HUB_UNPOSTED_HOURS`) 그때 클라우드 사본과 링크도 사라진다. 그래서 FAQ는 시간을 적지 않고
  “그 화면에 적힌 날짜”와 “받은 날 바로 저장”만 말한다.
- 행사 종료일: 문서의 옛 제안(2027-01 둘째 주)·RUNBOOK 예시(12-25)·주최 측 안내(12-21). 주최 측 안내를 썼다.
- 틀 개수: 주석에는 “nine”, “seven”이 남아 있고 실제 제공은 5개(`OFFERED_CARDS`).
- “기본·시즌” 틀 구분: 방문자에게 보이는 개념으로는 코드에 없다. FAQ에 쓰지 않았다.
- 운영 시간·주일 휴무: 코드에 없다(미디어월 시간은 요일 구분 없는 하루 한 구간 설정).

## 8. 테스트

```bash
npx vitest run tests/unit/inquiry-*.test.ts          # 규칙, 필터, 모델 검사, 텔레그램, 라우트, 저장소 계약
E2E_CHROMIUM_PATH=… npx playwright test e2e/help.spec.ts     # 브라우저(가짜 텔레그램 서버)
FTL_TEST_PG_URL=… npx vitest run tests/integration/inquiry-sql.test.ts   # 마이그레이션 SQL·권한
npm run test:supabase                                 # Supabase 저장소 계약(Docker 필요)
npm run help:eval                                     # 실제 모델(키 필요)
```

## 9. 고친 결함 하나 (다시 만들지 말 것)

Supabase에서만 나는 결함이 CI의 Supabase E2E에서 잡혔다(2026-11-29, PR #126): **새 배포의 첫 방문자에게 FAQ가
하나도 안 보였다**(오류도 없이 빈 목록). 원인은 Next.js가 한 번의 페이지 렌더링 안에서 같은 주소의 GET `fetch`
를 한 번만 보내고 결과를 재사용하는 것이다(`next/dist/server/lib/dedupe-fetch.js`). “FAQ 조회(빈 목록) →
초기값 넣기 → 다시 조회”의 두 번째 조회가 첫 번째의 빈 답을 받았다. 메모리 저장소는 요청을 보내지 않아
드러나지 않는다.

- 고침: 문의 저장소의 Supabase 클라이언트는 모든 요청에 `signal` 을 붙인다(`freshFetch`,
  `lib/inquiry/supabase-store.ts`). `signal` 이 있는 요청은 재사용하지 않는다(위 파일의 문서화된 예외).
- 함께 고침: FAQ 초기값은 한 번의 삽입으로 넣는다(`seedFaqs`). 한 줄씩 넣다가 끊기면 반쪽 FAQ가 남는다.
- 확인: 가짜 DB API를 붙인 실제 Next 서버에서 첫 방문 FAQ 버튼 0개(고치기 전) → 16개(고친 뒤).
- 서버 컴포넌트(페이지)에서 이 저장소를 “쓰고 나서 다시 읽는” 코드를 더할 때 이 클라이언트를 벗어나지 말 것.

## 10. 알려진 한계

- 재알림은 타이머가 아니라 요청에 얹혀 돈다(2장 7번).
- 도배 제한 중 주소별 제한은 서버리스 인스턴스마다 따로 센다. 상담별 제한(분 6, 시간 40, 하루 120)은 DB 기준.
- FAQ 수정은 감사 기록(`/admin` → 기록)에 남지 않는다. 항목마다 마지막 수정자와 시각만 있다.
- 욕설 목록은 짧다(잘못 막는 것보다 덜 막는 쪽). 스태프에게 온 뒤에는 `/close` 로 끝낸다.
- 방문자·관리자 화면은 한국어/English 두 가지다(부스의 中文은 없음).
- 삭제 후보 사진은 **이 서버에 있는 사진**만 나온다. 원본이 허브에만 있으면 허브 관리자 화면에서 찾는다.
