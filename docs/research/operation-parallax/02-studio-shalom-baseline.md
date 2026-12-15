# 02 — STUDIO SHALOM 베이스라인

기준: 브랜치 `claude/operation-parallax-audit-3gzxst`, 커밋 `58ac7a5f4469ff18e3b4ff27da0fda7e54023249`
(= `origin/main`의 PR #149 병합 커밋). 감사 시작 시 작업 트리 깨끗함. 열린 PR: #150 (미디어월 D136, 이번 감사 범위 밖).
README가 아니라 소스에서 확인한 것만 적는다.

## 0. 브리프와 레포가 다른 점 (먼저 읽을 것)

작전 지시서는 STUDIO SHALOM에 **AI 피사체 분리(segmentation)** 와 **가상 스튜디오 배경(MILK · OCEAN ROOM ·
DECEMBER BLUE · A LIGHT REMAINS)** 이 있다고 전제한다. **이 레포에는 둘 다 없다.**

- `segment`, `ImageSegmenter`, `selfie`, `matting`, `MILK`, `OCEAN ROOM`, `DECEMBER BLUE`, `A LIGHT REMAINS`를
  코드·설정·문서 전체에서 검색: 관련 구현 0건(일치한 것은 시장조사 문서의 기사 제목과 테스트의 가짜 필드명뿐).
- 원격 브랜치는 `main`, 이 브랜치, PR #150 브랜치 셋뿐이다.
- MediaPipe는 들어 있지만 **얼굴 랜드마크**(피부 보정, 기본 꺼짐)용이다: `@mediapipe/tasks-vision@0.10.21`,
  `public/retouch/mediapipe/vision_wasm_nosimd_internal.wasm`(9.4 MB), `lib/retouch`.
- 현재 "배경"에 해당하는 것은 틀(frame) 아트와 미디어월 테마다. 사람을 오려 내 다른 배경에 얹는 합성은 없다.

따라서 Phase D의 "우리 segmentation·가상 배경 파이프라인 감사"는 **감사할 대상이 없어 N/A**다. 대신 04 문서에
"만든다면 어떻게"를 설계 평가로 적었다. 그 컬렉션이 Figma나 다른 저장소에 있는지는 **확인하지 못했다**.

## 1. 스택

Next.js 16(App Router) · React 19 · TypeScript strict · Tailwind 4 · Vitest · Playwright 1.56 · sharp · qrcode ·
Supabase(클라우드) 또는 로컬 파일(현장 허브). 추적 파일 1,319개, TS/TSX 약 11만 줄, 단위 테스트 파일 125개(2,968건),
E2E 스펙 44개, 마이그레이션 21개.

## 2. 서브시스템 → 실제 파일

| 서브시스템    | 책임 파일                                                                                                                   | 핵심 사실                                                                                      |
| ------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 라우트        | `app/kiosk`, `app/p/[token]`, `app/m/[token]`, `app/wall`, `app/admin`, `app/help`, `app/camera/remote`, API 라우트 약 80개 | 페이지 22개 + route 핸들러 = 100개                                                             |
| 부스 상태     | `lib/kiosk/machine.ts` (735줄, 순수 리듀서)                                                                                 | phase: attract → pick → options → camera → countdown/capturing/rest → select → consent → QR    |
| 부스 화면     | `components/kiosk/kiosk-app.tsx` (**3,485줄, 한 파일**)                                                                     | 효과·타이머·업로드·QR·도움 모드가 한 컴포넌트에 모여 있음                                      |
| 카메라        | `lib/camera/browser-camera.ts`, `capture.ts`, `mock-camera.ts`, `remote-camera.ts`                                          | `CameraProvider` 인터페이스 3종. `generation` 카운터로 늦게 도착한 스트림 폐기                 |
| 캡처          | `lib/camera/capture.ts` `grabFrame`                                                                                         | 4:3 가운데 crop, 거울 반전, 최대 1600 px. 유일한 캡처 경로                                     |
| 카메라 복구   | `lib/kiosk/camera-recovery.ts`, `BrowserCamera.isStalled()`                                                                 | track `ended`, muted(백그라운드) 감지 후 재시작                                                |
| 합성          | `lib/compositor/compose.ts`(492줄), `tone.ts`, `geometry.ts`                                                                | 틀은 데이터(`config/frames`). 톤은 픽셀 연산(`ctx.filter` 안 씀: Safari 15)                    |
| 색감          | `lib/looks`(WebGL1 셰이더 + LUT)                                                                                            | 8종, 손님 선택, 실패 시 원본 유지                                                              |
| 피부 보정     | `lib/retouch`(WebGL1 + CPU 이중 엔진)                                                                                       | 기본 꺼짐, 기기 안에서만                                                                       |
| 인코딩        | `config/kiosk.ts`                                                                                                           | 출력 JPEG q0.92, 600×1800 설계 × 2 = **1200×3600**, 약 1 MB                                    |
| 오프라인      | `lib/offline/upload-queue.ts`, `queue-store.ts`, `consent-queue.ts`                                                         | IndexedDB 영속 대기열, 세션당 1요청, 백오프 2~60 s                                             |
| 저장          | `lib/storage/photo-service.ts`(1,024줄) + memory/local/Supabase 백엔드                                                      | 규칙은 서비스, 백엔드는 단순. 계약 테스트 공유                                                 |
| QR            | `lib/qr`, `qrcode` 패키지, `lib/kiosk/machine.ts` `isDeliveryLink`                                                          | 서버 토큰을 받은 뒤에만 그림                                                                   |
| 손님 페이지   | `app/p/[token]/*`, `lib/guest/save-env.ts`                                                                                  | iPhone 공유 시트 / Android 직접 다운로드 / 인앱 브라우저 탈출 안내                             |
| 세션 영상     | `lib/kiosk/recorder.ts`, `video-canvas.ts`                                                                                  | 무음, 최대 40 s·3.5 MB, 실패해도 사진에 영향 없음                                              |
| 미디어월      | `lib/wall/*`, `components/wall/*`, `config/wall-themes.ts`                                                                  | 피드가 권한 결정, 회전은 순수 함수, 화면 맞춤 자동                                             |
| 검수          | `lib/ops/moderation.ts`, `lib/moderation`(AI는 승인만)                                                                      | 상태 변경은 전부 감사 기록되는 단일 호출                                                       |
| 허브↔클라우드 | `lib/cloud`(CloudSync, HubInbox)                                                                                            | 클라우드는 QR 사본만                                                                           |
| 배포          | Vercel(클라우드) + 현장 허브(`scripts/hub-start.mjs`), `vercel.json` cron 1개                                               | —                                                                                              |
| CI            | `.github/workflows/ci.yml`                                                                                                  | typecheck·lint·format·unit·build, WebKit 레거시 프로필, 영상 E2E, E2E 3샤드, Supabase E2E·통합 |

## 3. 네트워크 의존

부스: 자기 출처만(쿠키 인증). 외부 CDN 없음(폰트·모델 자체 호스팅). 서버: Supabase, (선택) AI 검수 제공자, Telegram.

## 4. 알려진 제약

- iPad mini 4 / Safari 15: container query·WASM SIMD·`ctx.filter` 없음. 전용 렌더 예산(`lib/kiosk/legacy-ios.ts`).
  **실기기 수치는 사람이 재야 함**(문서에 반복 명시돼 있고, 이번에도 재지 않았다).
- Vercel 요청 본문 약 4.5 MB 한도 → 영상 3.5 MB 상한.
- 사용자 결정으로 고정된 것: 4컷 × 5초, 재촬영 없음, 플래시 필수, 포즈 추천 없음, 인쇄 없음, 연락처 수집 없음.

## 5. 우리 구조의 약점 (감싸지 않고 적음)

1. **`kiosk-app.tsx` 3,485줄.** 리듀서는 순수하지만 그 주변의 효과(업로드·QR·타이머·영상·도움 모드)가 한 컴포넌트에
   얽혀 있다. D135류 버그(세션을 넘는 비동기 응답)가 생기기 쉬운 구조이고, 실제로 그 방어가 ref와 리듀서 양쪽에 흩어져 있다.
2. **규칙 문서가 코드보다 빨리 자란다.** CLAUDE.md의 비협상 규칙이 수십 개 문단이다. 규칙 하나를 바꾸면 테스트·문서·Figma를
   같이 바꿔야 해서 변경 비용이 크다. 기능 수에 비해 "실기기 미검증" 항목이 계속 쌓인다.
3. **실기기 검증 부채.** STATUS의 거의 모든 표 마지막 줄이 "실제 iPad·현장 LED 미검증"이다. 테스트 2,799건은 로직을
   증명하지 기기를 증명하지 않는다.
4. **운영 장애가 손님 경험으로 새는 지점**: 06의 W1~W3.
5. **메인 스레드 합성.** 최종 합성·색감·보정이 전부 메인 스레드(Worker/OffscreenCanvas 사용 0건). 느린 태블릿에서
   마지막 화면이 굳는다(07의 측정 참조).
6. **기능 과적.** 색감 8종, 피부 보정, 카메라 자동 보정, 원격 카메라, 세션 영상, 문의 챗봇, 등장 효과 6종.
   교회 행사 한 달짜리 부스로는 표면적이 넓다. 꺼져 있는 기능도 유지비를 낸다.
