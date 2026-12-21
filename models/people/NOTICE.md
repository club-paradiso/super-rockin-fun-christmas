# 촬영 인원 모델 (D150)

`face_detection_yunet_2023mar.onnx` — YuNet 얼굴 검출기, OpenCV Zoo
(https://huggingface.co/opencv/face_detection_yunet, 원본 https://github.com/opencv/opencv_zoo).
MIT License, Copyright (c) 2020 Shiqi Yu. 받은 날 2026-12-20.

SHA-256 `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4`
(`config/people.ts`, `tests/unit/people-model.test.ts`가 확인한다).

자동 연인원 집계는 서버에서 실행한다. 중복 제외 집계는 관리자가 동의를 확인하고 실행할 때만
브라우저 워커에서 동작한다. 얼굴 특징을 비교한 뒤 워커를 종료하며 특징을 저장하지 않는다.

`scripts/unique-people-build.mjs`가 다음 파일을 같은 출처에서 제공하도록 복사한다.

- YuNet (위), ONNX Runtime Web 1.31.1 (MIT, Microsoft Corporation)
- @vladmandic/face-api 1.7.15 (MIT, Vladimir Mandic, 동봉한 `LICENSE`)와 face_recognition_model
- TensorFlow.js WASM backend 4.22.0 (Apache-2.0, TensorFlow Authors)
