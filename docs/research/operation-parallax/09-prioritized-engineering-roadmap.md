# 09 — 우선순위 로드맵

원칙: 작고 되돌릴 수 있는 변경 먼저. 행사는 12-25까지 진행 중이므로 **운영 중인 부스의 촬영·합성 경로는 건드리지 않는다.**
⚡ = 빠른 개선(반나절~하루) · 🏗 = 구조 변경. "결정" = 사용자 결정 없이는 착수 금지.

## P0 — 개인정보·데이터 무결성·운영 차단 요소

### P0-1 ⚡ 전달 영수증 (06 R1)

- 목표: 손님이 QR 화면과 휴대폰 페이지에서 같은 번호·시각을 대조할 수 있게 한다.
- 범위: `/p/[token]` 상단에 세션 코드 8자 + 촬영 시각(Asia/Seoul, 분). QR 화면 문구에 "휴대폰에 같은 번호가 보이면 내 사진이에요".
- 파일: `app/p/[token]/page.tsx`, `lib/storage/photo-service.ts`(`toGuestPhoto`에 `sessionShort` 추가), `lib/kiosk/copy.ts`, `components/kiosk/kiosk-app.tsx`.
- 의존: 문구 확정(사용자 문장, D76).
- 수용 기준: 세 손님 E2E에서 각 `/p` 페이지의 코드 = 그 부스 화면의 코드. `objectPath`·`tokenHash`는 여전히 응답에 없음.
- 자동 테스트: `e2e/delivery-integrity.spec.ts` 확장, `tests/helpers/photo-contract.ts`.
- 수동: iPhone·Galaxy에서 글자가 읽히는지.
- 롤백: 표시 2곳 되돌리기(스키마 변경 없음. `session_short` 열은 이미 있음).

### P0-2 ⚡ 장애 가시화 (06 R3)

- 목표: 대기열이 60초 이상 비지 않으면 직원이 화면을 안 보고 있어도 안다.
- 범위: 하트비트의 `queueDepth`가 연속 N회 > 0이면 Telegram 1회(해소 시 1회). `/admin` 개요에 강조 표시. 표지에 직원용 작은 점.
- 파일: `app/api/kiosk/heartbeat/route.ts`, `lib/notify/*`, `config/notify.ts`, `lib/ops/admin.ts`, `components/admin/*`.
- 의존: 없음(Telegram 미설정이면 조용히 꺼짐, 기존 규칙).
- 수용 기준: 가짜 Telegram(`e2e/fake-telegram.mjs`)에 알림 정확히 1건, 내용은 코드·숫자·키오스크 이름뿐.
- 자동 테스트: 단위(`lib/notify`), E2E(`offline.spec.ts` 확장).
- 수동: 현장에서 기내 모드 2분.
- 롤백: 알림 호출 제거. 마이그레이션 없음(임계값은 config).

### P0-3 ⚡ 재현 테스트 T1~T8 (06 6절)

- 목표: H4 시나리오와 탭 2개(T4)를 코드로 고정한다.
- 파일: `e2e/delivery-integrity.spec.ts`, `tests/unit/delivery-integrity.test.ts`.
- 수용 기준: 전부 통과. T4가 실패하면 그것이 새 P0 버그다(숨기지 말고 STATUS에 기록).
- 롤백: 해당 없음(테스트만).

### P0-4 🏗 미전달 세션 목록 (06 R4)

- 목표: 떠난 손님의 QR을 현장에서, 링크 교체 없이, 직원 인증 뒤에서만 띄운다.
- 범위: 화면에 없는 세션의 `uploaded` 결과를 메모리에 최대 30분·20건 보관(IndexedDB 금지). 도움 모드(PIN)에서 세션 코드로 선택 → 그 QR.
- 파일: `components/kiosk/kiosk-app.tsx`, `lib/kiosk/help.ts`, `components/kiosk/help-panel.tsx`, `lib/kiosk/machine.ts`(읽기 전용 selector).
- 의존: P0-1.
- 수용 기준: 일반 손님 화면에는 어떤 경우에도 다른 세션의 QR이 안 뜸(기존 D135 테스트 유지). 도움 모드를 닫으면 사라짐. 새로고침하면 목록 없음.
- 자동 테스트: 리듀서 단위, E2E T1.
- 수동: 실제 iPad.
- 롤백: 기능 플래그(`?recover=0`) 또는 revert. 서버 변경 없음.

### P0-5 실기기 점검 (06 R6) — 코드 아님

- iPad에서: 온라인 3세션 / 기내 모드 2세션 후 복구 / QR 표시 중 새로고침. 각 단계의 화면을 기록해 STATUS에 "검증됨"으로 올린다.
- 신고 건 후속: 신고 시각·세션 코드·당시 배포 버전을 확보한다. 이것 없이는 원인 확정 불가.

### P0-6 🏗 예약 QR (06 R7) — **결정 필요**

- 비협상 규칙 "No fake QR"의 문구 변경이 걸려 있다. 결정 전 착수 금지. 결정되면 별도 설계 문서 + 마이그레이션.

## P1 — 신뢰성·화질·성능·필수 사용성

| ID   | 과제                                         | 종류 | 파일                                             | 수용 기준                                                | 테스트                                 | 수동                     | 롤백                 |
| ---- | -------------------------------------------- | ---- | ------------------------------------------------ | -------------------------------------------------------- | -------------------------------------- | ------------------------ | -------------------- |
| P1-1 | 정적 자산 캐시(버전 경로 + immutable)        | ⚡   | `next.config.ts`, 자산 참조부                    | 두 번째 표지 로드의 본문 전송 0.5 MB 이하                | 요청 단언 E2E                          | 현장 Wi-Fi 재로드        | 헤더 제거            |
| P1-2 | LUT 지연 로드                                | ⚡   | `lib/looks/booth.ts`                             | 표지에서 `.cube` 요청 0. 색감 줄 "전부 아니면 전무" 유지 | `looks.spec.ts`, `kiosk-speed.spec.ts` | mini 4 색감 줄 표시 시간 | revert               |
| P1-3 | `kiosk-edge-spine.png`(1.48 MB) 재인코딩     | ⚡   | `public/studio`, `scripts/kiosk-lite-assets.mjs` | 300 KB 이하, Figma 일치 통과                             | `figma-parity-screens`                 | 육안                     | 원본 복원            |
| P1-4 | 권한 사전 점검                               | ⚡   | `lib/camera`, `help-panel.tsx`                   | `denied`면 표지에서 직원 표시                            | 단위                                   | iPad Safari              | revert               |
| P1-5 | 선택 화면 ARIA 라벨                          | ⚡   | `kiosk-app.tsx`, `copy.ts`                       | 3개 언어, 칸 번호 포함                                   | 단위 + E2E                             | VoiceOver                | revert               |
| P1-6 | `kiosk-app.tsx` 분해(전달·대기열 훅 분리)    | 🏗    | `components/kiosk/*`, `lib/kiosk/*`              | 동작 변화 0, 파일당 800줄 이하                           | 기존 전 E2E                            | —                        | PR 단위 revert       |
| P1-7 | WebKit job을 로컬에서도 돌릴 수 있게(문서화) | ⚡   | `docs/`, `playwright.webkit.config.ts`           | 재현 절차 한 장                                          | CI                                     | —                        | —                    |
| P1-8 | rate limit 저장소 공유(클라우드)             | 🏗    | `lib/server/rate-limit.ts`, Supabase             | 인스턴스 간 한도 공유                                    | 통합                                   | —                        | 메모리 구현으로 복귀 |

## P2 — 경험 다듬기·독자 인터랙션

- P2-1 `/p`에 3:4 피드용 저장(08 #5).
- P2-2 `/p`에 벽 상태 한 줄(05 4-B). 토큰으로만 열리는 읽기 전용 상태.
- P2-3 업로드 중 "기록이 붙는" 전환(08 #7). Figma 먼저.
- P2-4 미디어월의 부스 상태 표시(05 4-E).

## P3 — 선택·실험

- P3-1 가장 선명한 프레임 고르기(05 4-C). **결정 필요.**
- P3-2 손님이 직접 벽에서 내리기(05 4-D). **결정 필요.**
- P3-3 OffscreenCanvas Worker 합성(mini 4 실측 뒤).
- P3-4 `requestVideoFrameCallback`, 하드웨어 줌.
- P3-5 가상 배경 컬렉션(MILK 등). **결정 필요**, 행사 이후.

## 권장 순서

1. P0-3(테스트 먼저) → 2. P0-1 → 3. P0-2 → 4. P0-5(사람) → 5. P0-4 → 6. P1-1·P1-2·P1-3(한 PR) → 7. P1-4·P1-5
   → 8. P0-6 결정 회의 → 9. P1-6 → 10. P2.
