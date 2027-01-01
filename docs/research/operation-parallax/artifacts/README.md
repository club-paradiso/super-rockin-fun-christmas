# artifacts — 측정에 쓴 원본

전부 이번 세션에서 직접 쓴 스크립트와, 내 브라우저 세션이 만든 응답 메타데이터다.
레퍼런스의 코드·이미지·소리·화면 캡처는 **들어 있지 않다**.

| 파일                                          | 내용                                                                                                                                |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `reference-flow.js.txt` + `-step2/3/4.js.txt` | 레퍼런스 한 세션: 입장 → 설정 → 6컷 → 선택 → 인화 → 꾸미기 → 저장 → retake → exit. `STEP2=1 STEP3=1 STEP4=1 node reference-flow.js` |
| `reference-variants.js.txt`                   | 권한 거부, 장치 없음, Pixel 7 세로·가로, iPad 크기, reduced motion, 인앱 UA, WebKit(이 환경에선 실행 실패)                          |
| `reference-requests.json`                     | 그 세션의 응답 메타데이터(상태, 크기, 형식, 캐시 헤더, URL). 본문 없음                                                              |
| `shalom-session.js.txt`                       | 우리 로컬 프로덕션 빌드 한 세션(등록 → 표지 → 틀 → 4컷 → 선택 → 동의 → QR)                                                          |

조건: Playwright + Chromium headless, `--use-fake-device-for-media-stream`(합성 테스트 패턴). 사람 사진 없음.
스크립트는 `HTTPS_PROXY`가 있는 환경을 전제로 한다. 스크린샷은 `shots/`에 쓰지만 그 폴더는 커밋하지 않는다.
계측은 페이지에 넣은 훅(`getUserMedia`, `canvas.toBlob/toDataURL`, `drawImage`, `URL.createObjectURL`, longtask observer)으로 했다.
레퍼런스의 번들 코드를 읽거나 풀지 않았다.

스크립트는 `.js.txt`로 보관한다(레포의 ESLint 규칙이 `require()`를 금지하고, 이 폴더 때문에 설정을 바꾸지 않으려고).
돌리려면 임시 폴더에 복사해 `.txt`를 떼면 된다.
