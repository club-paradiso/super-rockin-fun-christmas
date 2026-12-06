# 01 — 레퍼런스 제품 감사 (AI TREND Photobooth)

대상: `https://aitrend-photobooth.pages.dev/` (부스), `https://aitrend-library.pages.dev/g/home-4cut/` (사용 설명서).
관찰일: 2026-12-05. 방법: Playwright + 사전 설치된 Chromium(headless), Chromium 가짜 카메라
(`--use-fake-device-for-media-stream`, 합성 테스트 패턴. 사람 사진 없음), 일반 사용자 조작만.
난독화 해제·소스맵 추출·비공개 엔드포인트 탐색은 하지 않았다. 표의 「근거」는 `11-evidence-register.md`의 번호다.

분류: **V** = VERIFIED(내 세션에서 직접 관찰) · **SI** = STRONGLY INFERRED · **WI** = WEAKLY INFERRED · **U** = UNKNOWN.

## 0. 한 줄 평가

혼자 쓰는 **클라이언트 전용 소비자용 장난감**으로서는 잘 만든 편이다. 서버·QR·미디어월·검수·운영이 아예 없으므로
STUDIO SHALOM과는 문제의 크기가 다르다. 감성 연출(커튼 → 부스 → 인화)과 「6장 찍고 4장 고르기」가 강점이고,
출력 해상도·터치 타깃·캐시 정책·메인 스레드 점유는 약점이다.

## 1. 저작권 표시 (중요)

설명서 하단에 다음 문구가 있다(V, E-01):
"이 페이지와 부스의 저작권은 AI TREND에 있으며, 허락 없이 복제·배포할 수 없습니다."
공개 접근 가능 ≠ 오픈소스. 코드·그래픽·배경 이미지·효과음·워드마크·문구는 전부 재사용 금지로 취급한다.
그래서 이 레포에는 **레퍼런스 화면 스크린샷을 커밋하지 않았다**(관찰 기록은 글과 수치로만 남김).

## 2. 단계별 관찰

| #   | 단계            | 관찰 (V)                                                                                                                                                                                           | 구현 추정                                                               | 강점 / 약점                                                           | SHALOM 관련성                                          |
| --- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------ |
| 1   | 초기 로드       | 요청 11건, 디코딩 후 619 KB. FCP 0.6~1.2 s, load 0.87~1.5 s (데이터센터 회선, 3회) (E-02)                                                                                                          | Next.js 정적 페이지(SI: `_next/static`, turbopack 청크명)               | 첫 화면이 가볍다. 무거운 모델은 뒤로 미룸                             | 우리 표지와 비교 → 07                                  |
| 2   | 입장            | 화면 전체가 버튼 1개(`open the curtain and step inside`, 165×529 px). 누르면 약 0.66 s 뒤 카메라 화면 (E-03)                                                                                       | CSS 애니메이션 (landing에서 `document.getAnimations()` 37개)            | 탭 1번, 실패 없는 큰 타깃. 영어 소문자만                              | 우리 표지도 탭 1번. 동급                               |
| 3   | 권한 요청       | 입장 직후 `getUserMedia({video:{facingMode:"user", width:{ideal:1280}, height:{ideal:960}}, audio:false})` 1회 (E-04)                                                                              | 표준 API                                                                | 마이크 요청 없음. 제약이 `ideal`이라 실패 위험 낮음                   | 우리와 같은 방식(`ideal`, `audio:false`)               |
| 4   | 카메라 초기화   | 가짜 장치에서 gUM 38~141 ms. 동시에 MediaPipe 런타임(wasm 14.67 MB 디코딩 기준) + `face_landmarker.task` 3.76 MB 로드, 메인 스레드 long task 411~527 ms (E-05)                                     | MediaPipe Tasks Vision FaceLandmarker (V: 콘솔 로그와 파일명)           | 용도는 **U** (얼굴 없는 테스트 패턴이라 기능 미발현)                  | 우리는 같은 계열 모델을 「피부 보정」이 켜질 때만 로드 |
| 5   | 라이브 미리보기 | `<video>` 362×453(4:5) `object-fit: cover`, `transform: matrix(-1.2,0,0,1.2,0,0)` (E-06)                                                                                                           | CSS 거울 반전 + CSS 확대                                                | 단순하고 가볍다                                                       | 우리도 CSS 미리보기 + 같은 crop 규칙                   |
| 6   | 줌              | `1.2x`/`1.5x`. 새 방문자의 기본이 1.2 (E-06). 캡처 crop이 640×800 → 512×640으로 줄고 출력은 720×900 고정 (E-07)                                                                                    | 디지털 crop 후 업스케일                                                 | **화질 손실**: 1.5x는 1.41배 확대 보간                                | 부스에는 부적합(04 참조)                               |
| 7   | 카운트다운 설정 | `3s`/`5s`, `flash on/off`. `localStorage`에 `pb.timer`·`pb.flash`·`pb.zoom` 저장 (E-08)                                                                                                            | —                                                                       | 개인 기기에선 합리적                                                  | 공용 부스에선 손님마다 초기화돼야 함 → REJECT          |
| 8   | 촬영 시퀀스     | 6장 자동 연속. 컷 주기 5 s 설정 = 7.0 s, 3 s 설정 = 5.0 s (각 6컷 측정). 전체 42 s / 30 s (E-09)                                                                                                   | 타이머                                                                  | `shoot now`(즉시 촬영)와 `↺ restart` 제공                             | 우리는 4컷: 5+2 s 주기 약 26 s                         |
| 9   | 플래시          | 토글 존재(`aria-label="flash (screen flash)"`). 섬광 프레임 자체는 250 ms 샘플링으로 못 잡음                                                                                                       | 화면 흰색 오버레이 (SI)                                                 | 끌 수 있음                                                            | 우리는 항상 켬(사용자 결정)                            |
| 10  | 캡처            | `drawImage(video, crop → 720×900)` 뒤 canvas→canvas 1회, `toDataURL("image/jpeg", 0.72)` 약 57 KB. 캡처마다 long task 195~265 ms (E-07)                                                            | 2D canvas. 흑백은 `ctx.filter`가 아님(V: filter `none`) → 픽셀 연산(SI) | 사진을 data URL로 메모리 보관                                         | 우리 캡처는 최대 1600 px, Blob                         |
| 11  | 사진 선택       | 썸네일 6개(50×63 px), 누른 순서 = 칸 순서, 번호 배지, `aria-label="photo 3, placed in slot 1"`. 4장 차면 5번째 탭은 무시. `pick 4 more`가 비활성 버튼으로 진행 안내 (E-10)                         | —                                                                       | 순서 지정이 직관적, 스크린리더 라벨 좋음. 썸네일이 작다               | 우리 선택 화면과 같은 원리(탭 순서)                    |
| 12  | 레이아웃        | `1 cut`~`4 cuts` 전환(2 cuts로 바꾸면 선택이 2장으로 줄어듦) (E-10)                                                                                                                                | —                                                                       | 유연함                                                                | 우리는 틀을 먼저 고름(틀이 데이터)                     |
| 13  | 다시 찍기       | 촬영 중 `↺ restart`, 선택 화면 `← retake`. retake 때 gUM이 **다시 호출**됨(2회째) = 선택 화면에서 스트림을 끔 (E-11)                                                                               | 화면 이탈 시 track stop                                                 | 자원 정리 양호                                                        | 우리는 재촬영 없음(사용자 결정)                        |
| 14  | 인화 애니메이션 | `print →` → `printing…` 약 1.3 s → 스트립 등장 → 약 3.3 s에 조작부 표시. `sfx/print.mp3` (E-12)                                                                                                    | CSS + audio                                                             | 보상감이 크다                                                         | 원리만 참고, 연출 복제 금지                            |
| 15  | 결과물          | 스트립 canvas 749×3684. JPEG q0.92 755 KB + PNG 3.07 MB(toBlob 394 ms) + 썸네일 98×480 (E-12)                                                                                                      | 2D canvas                                                               | PNG를 매번 만드는 건 낭비                                             | 우리 1200×3600 JPEG q0.92                              |
| 16  | 꾸미기          | 배경 16종(배경 JPEG 15개, 19~323 KB, 결과 화면에서 한꺼번에 약 2.6 MB 로드), `frame`·`tilt` 토글, `3:4`(1080×1440)·`9:16`(1080×1920) (E-13)                                                        | canvas 재합성                                                           | SNS 비율 대응이 좋다. 토글 글자 타깃 19~41 × 14~15 px는 **너무 작다** | 우리는 `/p`의 스토리 저장(1080×1920) 보유              |
| 17  | 저장            | 데스크톱: `photos-YYYYMMDD-HHMM-<bg>-story.jpg` 다운로드(1080×1920 JPEG q0.9, 425 KB), 「saved to your downloads」 표시 (E-14)                                                                     | `<a download>` (SI)                                                     | —                                                                     | —                                                      |
| 18  | 네이티브 공유   | headless 데스크톱에는 `navigator.share`가 없어 **미검증**. 설명서는 「아이폰: 공유 창에서 이미지 저장」이라고 안내(문서 근거만)                                                                    | Web Share API (WI)                                                      | —                                                                     | 우리 `/p`는 기기별 저장 분기 구현 + E2E                |
| 19  | 오류·복구       | 권한 거부: `camera permission is needed…` + `try again` + `upload photos`(`<input type=file accept="image/*" multiple>`) + `sample photos`. 장치 없음: `no camera was found on this device` (E-15) | 오류 종류 분기                                                          | 막다른 길이 없다                                                      | 우리도 denied/missing/failed 분기                      |
| 20  | 처음으로        | `shoot again →`, `← layout`, `← exit`. exit 후 커튼 화면 복귀, video 요소 제거 (E-11)                                                                                                              | —                                                                       | —                                                                     | —                                                      |

추가 관찰:

- **가로 방향 휴대폰**: `⟳ rotate your phone upright`만 보이고 진행 불가 (Pixel 7 가로 에뮬레이션, V, E-16).
- **인앱 브라우저**: Instagram UA → 「camera or saving may be blocked inside instagram…」, KakaoTalk UA → 같은 안내 + `open in chrome` 링크 (UA 위장, V, E-17). 실제 인앱 웹뷰 동작은 미검증.
- **reduced motion**: landing의 애니메이션 37개 → 1개 (V, E-18).
- **저장소**: 쿠키 0, IndexedDB 0, Service Worker 0, Cache Storage 0. `localStorage` 설정 3개뿐 (V, E-08).
- **업로드 없음**: 세션 전체에서 자기 출처로 나간 요청은 정적 파일 GET뿐. 사진을 보내는 요청은 관찰되지 않음 (V, E-19).
  단, MediaPipe 로드 뒤 `odml.pa.googleapis.com/v1/log`로 요청 1건이 나감(내용은 열어 보지 않음, 이 환경에서는 프록시 허용 목록 밖). 「사진은 기기 안에만」과 모순은 아니지만 제3자 통신이 0은 아니다.
- **Object URL**: 한 세션에서 생성 9, 해제 2 (V, E-20). 반복 사용 시 누수 가능성(SI). 장시간 반복 측정은 하지 않음.
- **WebKit**: 이 환경에 WebKit 바이너리가 없어 **테스트 못 함**.
- `sample photos` 버튼: 권한 거부 상태에서 눌렀으나 화면 변화가 관찰되지 않음(자동화 클릭 문제일 수 있음) → **U**.

## 3. 아키텍처 (Phase H)

| 결론                                                                                              | 분류             | 근거                                                              |
| ------------------------------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------- |
| Next.js(App Router, Turbopack 빌드)                                                               | SI               | `_next/static/chunks/turbopack-*.js`, RSC 스트리밍 마크업         |
| Cloudflare Pages에서 정적 제공                                                                    | V                | `server: cloudflare`, `*.pages.dev`, `cf-ray`                     |
| 같은 프로젝트가 Vercel에도 배포돼 있음                                                            | WI               | `og:image`가 `repo-ivory-two.vercel.app`을 가리킴                 |
| 서버 측 처리 없음(촬영·합성·저장 전부 클라이언트)                                                 | V (관찰 범위 내) | 네트워크 기록 E-19                                                |
| MediaPipe FaceLandmarker 자체 호스팅                                                              | V                | `/mediapipe/wasm/*`, `/mediapipe/face_landmarker.task`, 콘솔 로그 |
| FaceLandmarker의 용도                                                                             | U                | 얼굴 없는 입력이라 기능이 드러나지 않음                           |
| 캐시: 모든 응답 `public, max-age=300` (해시된 청크 포함, `immutable` 없음)                        | V                | 응답 헤더 E-21. 5분마다 재검증 → 재방문 효율 낮음                 |
| 보안 헤더: `permissions-policy: camera=(self), microphone=()`, `x-frame-options: DENY`, `nosniff` | V                | E-21                                                              |
| 오프라인 동작                                                                                     | SI: 안 됨        | Service Worker·Cache Storage 없음. 직접 끊어 보지는 않음          |
| 흑백 변환이 픽셀 연산(getImageData)                                                               | SI               | `ctx.filter`가 `none`, canvas→canvas 패스 존재                    |
