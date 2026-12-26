# 서버 없는 공개 부스 `/booth` (D155)

누구나 `/booth`에 들어가 등록·로그인 없이 네컷을 찍고 자기 기기에 저장한다. 사진, 영상, 얼굴 정보,
촬영 기록은 어떤 서버로도 가지 않는다. 화면은 `/kiosk`와 같은 `KioskApp`이다.

## 두 모드

|                          | event (`/kiosk`)                         | local (`/booth`)                            |
| ------------------------ | ---------------------------------------- | ------------------------------------------- |
| 들어가는 법              | 기기 등록 필요                           | 주소만 열면 됨                              |
| 마지막 화면              | 미디어월 질문 → QR                       | 저장 화면 (사진 저장, 영상 저장, 다음 사람) |
| 진행 점                  | 5개 (접수 중단이면 4개)                  | 4개                                         |
| 서버와의 통신            | `components/kiosk/event-server.tsx` 하나 | 없음. 그 코드가 번들에 들어가지 않음        |
| 업로드·동의 대기열       | IndexedDB                                | 없음                                        |
| 직원 도움말, 분석        | 있음                                     | 없음                                        |
| 원격 카메라, 휴대폰 참여 | 있음                                     | 없음                                        |
| 설정                     | 직원 화면(/admin)                        | `config/local-booth.ts`의 고정값            |

- `KioskApp`은 서버와 직접 통신하지 않는다. event에서만 `BoothServer`(`components/kiosk/booth-server.ts`)를
  받는다. local에는 넣어 줄 것이 없으니 만들어지지도 않는다.
- `tests/unit/local-booth-bundle.test.ts`가 `/booth` 번들을 실제로 묶어 보고, 업로드·동의·분석·대기열·원격
  카메라 코드가 한 파일이라도 들어오면 실패한다.
- 색감 고르기는 켜져 있다. 피부 보정, 배경 설정, 카메라 자동 보정은 꺼져 있다. /admin에서 바꾼 설정은
  `/booth`에 적용되지 않는다.
- iPadOS 15는 `/kiosk`와 같은 방식으로 legacy 화면(`/booth/legacy`, `public/booth-legacy-assets/`)을 받는다.

## 밖으로 나가지 않게 막는 것

1. **코드**: 보내는 코드가 번들에 없다.
2. **브라우저**: `/booth` 응답에만 CSP가 붙는다 (`lib/booth/csp.ts`, `proxy.ts`). `connect-src`는 정적 폴더
   `/looks/`, `/frames/`뿐이라 `/api/`나 다른 사이트로는 fetch, XHR, sendBeacon, WebSocket이 모두 막힌다.
   WebRTC는 CSP로 막을 수 없어서 코드에 없다는 것(1번)과 E2E 기록으로 확인한다.
   `/kiosk`, `/wall`, `/admin`에는 이 헤더가 없다.
3. **테스트**: `e2e/local-booth.spec.ts`가 접속부터 저장, 「다음 사람」, 페이지 이탈까지 모든 요청을 센다.

사진과 영상은 메모리에만 있다. 다음 사람, 무응답 초기화, 페이지 이탈 때 카메라 트랙, 녹화, object URL,
canvas, 완성 이미지를 정리한다. 브라우저 저장소에 남을 수 있는 값은 둘뿐이고 개인 정보가 아니다.

| 키                 | 내용                              |
| ------------------ | --------------------------------- |
| `ftl.lastHandFont` | 직전에 쓴 손글씨 글꼴 (반복 방지) |
| `ftl.boothMuted`   | 소리 끔                           |

쿠키는 하나, `ftl_kiosk_probe`뿐이다. "데스크탑 사이트"로 접속한 iPad가 어느 화면(modern, legacy)을 받을지만 적혀 있다.

같은 기기에 `/kiosk`가 남긴 대기열(IndexedDB `follow-the-lights`)은 `/booth`가 열지도, 보내지도, 지우지도
않는다. 그 대기열은 `/kiosk`를 다시 열어야 전송된다.

## 저장 화면

- iPhone·iPad는 공유 시트, 나머지는 다운로드다 (`lib/guest/save-env.ts`). 공유할 파일은 버튼을 누르기 전에
  만들어 둔다. 공유를 취소하면 아무 말도 하지 않고, 저장한 것으로 치지도 않는다.
- 공유가 실패하면 그다음부터 같은 버튼이 다운로드를 한다.
- 카카오톡·인스타그램 같은 앱 안의 브라우저면 **찍기 전 표지에서** 외부 브라우저로 열라고 안내한다. 찍은
  뒤에는 사진을 다른 브라우저로 옮길 수 없다. 그 안에서의 다운로드는 저장됐다고 말하지 않는다.
- 저장하지 않고 「다음 사람」을 누르면 한 번 묻는다. 손대지 않으면 무응답 시간(기본 90초) 뒤 초기화된다.

## 휴대폰 화면 (D156)

폭 480px 이하 세로 화면과 높이 440px 이하 가로 화면은 배치가 따로 있다(`app/kiosk-figma.css` 끝). 바인더 고리와
전체화면 버튼이 없고, 화면마다 스크롤 없이 한눈에 들어온다. `e2e/local-booth.spec.ts` 「phone layout」 이 여덟 크기에서
스크롤·겹침·잘린 글자를 본다. 실제 휴대폰은 미검증이다.
전체화면 버튼은 `/booth` 의 어떤 크기에도 없다 (D157).

## 인터넷이 끊기면

표지가 뜬 뒤 틀, 글꼴, 색감 파일을 미리 모두 받는다 (`data-offline-ready="true"`). 그 뒤로는 네트워크가
없어도 촬영과 저장이 된다. 오프라인에서 **페이지를 새로고침하면 열리지 않는다** (서비스 워커 없음).

## 행사 접수 차단: `SHALOM_MODE`

서버 환경변수. `event`(기본값) 또는 `public`. 그 밖의 값은 `event`로 본다.

`public`이면:

- `/`, `/kiosk`와 그 하위 경로 → `/booth`. `WALL_HOSTS`의 미디어월 전용 주소는 예전 그대로다.
- 아래 표의 "차단" 경로는 본문을 읽기 전에 410 `event_closed`. 미디어월 동의만 예외로, yes/no가 본문 안에
  있어서 그 작은 JSON을 읽은 뒤 yes를 거절한다. 저장소에는 아무것도 쓰지 않는다. "no"는 계속 받는다.
- hub 경로는 hub 비밀값을 먼저 확인한다. 값이 없거나 틀리면 401/404, 맞으면 본문을 읽기 전에 410이다.
- hub는 이 410을 "나중에 다시"로 본다 (`lib/cloud/client.ts`). 사진을 버리지 않고 대기열에 둔다. hub의
  영상은 원래 규칙대로 8번 실패하면 포기한다.

### `app/api` 쓰기 경로 전수표 (2026-12-25)

| 경로                                                                                                          | public일 때                                                    |
| ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `photos` POST (새 사진)                                                                                       | **410**                                                        |
| `photos/video` POST (새 영상)                                                                                 | **410**                                                        |
| `photos/consent` POST                                                                                         | yes **410**, no(철회)는 계속                                   |
| `mobile/sessions` POST, `mobile/upload` POST (휴대폰 참여)                                                    | **410**                                                        |
| `hub/photos` POST, `hub/photos/video` POST, `hub/uploads/session` POST (hub 수신)                             | **410**                                                        |
| `hub/photos/reissue`, `hub/photos/delete` POST                                                                | 계속: 이미 있는 사진의 링크와 삭제                             |
| `hub/uploads/list`, `image`, `ack`, `status` POST                                                             | 계속: 이미 받은 휴대폰 사진 비우기                             |
| `photos/qr` POST                                                                                              | 계속: 이미 있는 사진의 QR 재발급                               |
| `mobile/sessions/status` POST                                                                                 | 계속: 상태 조회뿐                                              |
| `kiosk/enroll`, `heartbeat`, `signout`, `help` POST, `kiosk/camera/signal` POST                               | 계속: 사진을 받지 않음                                         |
| `camera/link`, `signal`, `status`, `unlink` POST                                                              | 계속: 연결 신호와 숫자뿐                                       |
| `wall/shown` POST                                                                                             | 계속: 미디어월 노출 기록                                       |
| `help/thread`, `help/attachment` POST (문의 채팅)                                                             | 계속: 삭제 요청 창구라 남김. 손님이 화면 사진을 첨부할 수 있음 |
| `telegram/webhook` POST                                                                                       | 계속: 직원 답장                                                |
| `cron/retention`, `ai-review`, `people-count`, `inquiry` GET/POST                                             | 계속: 보관 정리와 밀린 작업                                    |
| `admin/**` POST (로그인, 검수, 삭제, 설정, 직원, 키오스크, 백업, 문의, FAQ, 분석, 원격 카메라, 텔레그램 시험) | 계속: 직원 로그인 필요                                         |
| `operator/kiosks` POST                                                                                        | 계속: 키오스크 목록과 해지                                     |

GET만 있는 경로(`wall/feed`, `wall/photos/[id]/image`, `photos/review`, `kiosk/camera/status`, `admin/**`의 조회)는
새 사진을 받지 않는다. `/p/[token]` 페이지, 사진, 영상 다운로드는 그대로다.

차단 뒤에도 켜져 있던 event 부스가 있으면: 그 부스의 사진은 기기에 남아 계속 재시도하고, 대기 중이던 "yes"
동의는 끝난 것으로 처리되어 버려진다.

## Production 전환과 되돌리기

전환 전: 행사장의 `/kiosk` 화면에 업로드 대기가 0건인지 본다. 남아 있으면 먼저 보내고 전환한다.

1. PR을 병합하고 배포한다. `SHALOM_MODE`가 없으므로 `/kiosk`는 그대로이고 `/booth`만 새로 열린다.
2. 실제 iPhone과 iPad에서 `/booth`를 확인한다.
3. Vercel 환경변수 `SHALOM_MODE=public`(Production)을 넣고 다시 배포한다.
4. `/`가 `/booth`로 가는지, 예전 QR 링크와 `/admin`이 열리는지 본다.

되돌리기: `SHALOM_MODE`를 지우거나 `event`로 바꾸고 다시 배포한다. 급하면 Vercel에서 이전 배포로 롤백한다.
데이터베이스와 저장소는 건드리지 않으므로 되돌릴 데이터가 없다.

자기 서버로 행사를 여는 사람은 `SHALOM_MODE`를 비워 두면 QR과 미디어월을 예전처럼 쓴다.

## 후속 과제

- local 모드의 QR 전달 (v1에 없음. 임시 업로드나 P2P로 대신하지 않았다)
- 오프라인 새로고침 (서비스 워커)
- 표지와 일부 틀에 있는 "Christmas Village 2026" 문구
