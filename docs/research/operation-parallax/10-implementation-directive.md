# 10 — 구현 지시서 (다음 Claude Code 세션용)

이 문서만 읽고 시작할 수 있게 썼다. 감사 전체를 다시 하지 말 것.

## 0. 시작 전

- 모델·노력: 이 레포의 기본 세션 설정 그대로. P0-4와 P1-6은 높은 effort 권장(세션을 넘는 비동기 상태를 다룸).
- 먼저 읽기: `CLAUDE.md`(비협상 규칙), `docs/STATUS.md` 맨 위 D135 표, 이 폴더의 `06`·`09`.
- 기준 커밋: `58ac7a5`. 그 뒤 `main`이 움직였으면 `git log 58ac7a5..origin/main -- lib/kiosk components/kiosk app/p app/api/photos`로 차이부터 본다.
- 환경 주의: 이 컨테이너에서 E2E는 `E2E_CHROMIUM_PATH=/opt/pw-browsers/chromium npx playwright test <spec> --trace off`로 돌린다
  (프로젝트 Playwright가 찾는 브라우저 빌드가 없음). WebKit은 없다 → WebKit 스펙은 CI에 맡기고 그렇게 보고한다.
- 커밋 전 `npm run check`. 흐름이 된다고 말하기 전 관련 E2E.

## 1. 절대 하지 말 것

- 다른 세션의 QR·인화본을 대체로 보여 주는 경로, "최근 사진" 조회, 세션 코드만으로 여는 공개 페이지.
- 토큰·링크·사진을 로그·알림·IndexedDB에 남기기(미전달 목록은 메모리만).
- "No fake QR" 규칙을 우회하는 구현(P0-6은 사용자 결정 전 착수 금지).
- 촬영·crop·합성·틀·색감 경로 변경(이번 범위 아님).
- 레퍼런스의 코드·자산·문구·연출 사용.
- 부스 한국어 문구를 임의 확정(D76: 사용자 문장). 자리표시 문구를 넣고 STATUS에 "문구 확정 필요"로 적는다.

## 2. 작업 순서와 정확한 변경 지점

### 작업 A — 재현 테스트 먼저 (P0-3)

`e2e/delivery-integrity.spec.ts`에 추가(기존 헬퍼 `printOnScreen`, `scanQrOnScreen`, `download` 재사용):

1. **T1** `A is queued, leaves, B shoots, the network returns`: `page.route("**/api/photos", r => r.abort())`로 A를 `queued`에 둔다 →
   `NEXT_PUBLIC_KIOSK_IDLE_RESET_SECONDS`가 E2E 빌드에서 몇 초인지 `e2e/env.ts`·`playwright.config.ts`에서 확인(없으면 화면의
   「처음으로」로 떠남을 대신한다) → B 촬영 → `unroute` → 기대: 화면의 QR을 디코딩한 주소의 바이트 해시 = B의 인화본 해시.
   A의 사진은 `/admin` 세션 목록(직원 로그인 헬퍼 `e2e/staff-helpers.ts`)에 A의 세션 코드로 존재.
2. **T3** QR 표시 중 `page.reload()` → `screen-attract`, `qr-code`·`final-image` 없음.
3. **T4** 같은 컨텍스트에 페이지 2개. 결과를 **있는 그대로** 기록. 교차가 나오면 테스트를 `test.fail`로 감추지 말고 실패로 두고 보고.
4. **T7** 다른 키오스크 쿠키로 `/api/photos/qr` → 404.

`tests/unit/delivery-integrity.test.ts`에 T2(역순 완료 3건)·T6(abort 후 재시도)을 기존 장애 주입 틀에 맞춰 추가.

### 작업 B — 전달 영수증 (P0-1)

1. `lib/storage/types.ts`의 `GuestPhoto`에 `sessionShort: string`(세션 id 앞 8자) 추가, `photo-service.ts`의 `toGuestPhoto`에서 채움.
   `objectPath`·`tokenHash`·전체 세션 id는 계속 내보내지 않는다(`tests/helpers/photo-contract.ts`에 단언 추가).
2. `app/p/[token]/page.tsx`: 사진 위에 한 줄 "{월}월 {일}일 {시}:{분} · 세션 {8자}" (Asia/Seoul, `lib/kiosk/clock.ts`의 날짜 규칙 참고).
3. `lib/kiosk/copy.ts` `delivery`에 세 언어 문구 추가(자리표시), QR 화면 세션 줄 옆에 표시(`kiosk-app.tsx:2284` 부근).
4. E2E: 세 손님 스펙에서 `/p` 페이지 텍스트의 8자 = 부스 화면의 8자.
5. `e2e/figma-parity-screens.spec.ts`가 QR 화면을 재지 않는지 확인(재면 Figma부터 맞춘다).

### 작업 C — 장애 알림 (P0-2)

1. `config/notify.ts`: `queueStuck: { beats: 3, minDepth: 1 }` 같은 상수.
2. `app/api/kiosk/heartbeat/route.ts`가 이미 `queueDepth`를 저장한다(121~133행). 연속 N회 > 0을 세는 상태는 kiosk 행 또는
   `lib/notify/server.ts`의 메모리 맵 중 **기존 review alert가 쓰는 방식**을 따른다(먼저 `lib/notify/review-alerts.ts`를 읽을 것).
3. 메시지: 키오스크 이름, 대기 건수, 지속 시간. 사진·세션·토큰 없음. 해소 시 1회.
4. 테스트: `tests/unit`에 알림 판정 순수 함수, `e2e/offline.spec.ts`에 가짜 Telegram(`/__fake/sent`) 단언.
5. 라우트 이름에 "ai"·"review"를 넣지 않는다(`tests/unit/ai-api.test.ts`).

### 작업 D — 미전달 세션 목록 (P0-4)

1. `kiosk-app.tsx:1576`의 `uploaded` 처리에서, `event.sessionId !== sessionRef.current`이고 결과에 토큰이 있으면
   `missedRef`(Map, 최대 20건·30분, 메모리)에 `{sessionId, url, expiresAt, at}` 저장. 리듀서는 지금처럼 그 액션을 버린다(변경 금지).
2. `lib/kiosk/help.ts` 리듀서에 `missed` 보기 추가, `help-panel.tsx`에 목록(세션 8자·시각) → 선택 시 그 QR.
   QR은 `isDeliveryLink`를 통과한 링크만 그린다.
3. 도움 모드가 닫히거나 유휴 60초면 QR이 사라진다. 일반 화면 컴포넌트는 `missedRef`를 읽지 않는다.
4. 테스트: T1 후반(직원 PIN → 목록 → QR 디코딩 → A의 해시), 새로고침 뒤 목록 비어 있음.

### 작업 E — 전송량 (P1-1~3, 한 PR)

1. `lib/looks/booth.ts`: LUT fetch를 `select` 단계 진입 직전(마지막 컷 캡처 시작)으로. "전부 아니면 전무" 유지.
   `e2e/looks.spec.ts`·`kiosk-speed.spec.ts` 통과 + "표지에서 `.cube` 요청 0" 단언 추가.
2. `public/studio/kiosk-edge-spine.png`: 원본에서 다시 내보내기(손으로 만들지 말 것, `design/README.md` 절차). Figma 일치 테스트 통과.
3. `next.config.ts` headers: 내용 해시를 경로에 넣은 자산에만 `immutable`. 해시 없는 경로에는 붙이지 말 것(갱신 불가가 됨).

## 3. 완료 정의

- 새 테스트 포함 `npm run check` 통과, 관련 E2E 통과(명령과 결과를 그대로 보고).
- `docs/STATUS.md` 맨 위에 표 추가(구현됨/검증됨/미검증 구분), 규칙이 바뀌면 같은 PR에서 `CLAUDE.md` 수정.
- 실기기 항목은 "미검증"으로 남기고 사람이 할 점검표를 적는다.
- 초안 PR, `main`에 직접 병합하지 않음.

## 4. 사용자에게 물어야 할 결정 (물어보고 진행)

1. P0-6 예약 QR을 할 것인가(규칙 문구 변경).
2. QR 화면 90초 유지를 줄일 것인가(R8).
3. 영수증·대기 화면 문구.
4. 신고 건의 시각·세션 코드·당시 배포 버전을 확보할 수 있는가.
5. 브리프의 가상 배경 컬렉션(MILK 등)은 어디에 있고, 이 레포에 넣을 계획인가.
