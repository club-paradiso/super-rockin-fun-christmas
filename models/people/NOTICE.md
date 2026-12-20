# 촬영 인원 모델 (D150)

`face_detection_yunet_2023mar.onnx` — YuNet 얼굴 검출기, OpenCV Zoo
(https://huggingface.co/opencv/face_detection_yunet, 원본 https://github.com/opencv/opencv_zoo).
MIT License, Copyright (c) 2020 Shiqi Yu. 받은 날 2026-12-20.

SHA-256 `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4`
(`config/people.ts`, `tests/unit/people-model.test.ts`가 확인한다).

서버에서만 쓴다(`lib/people/detector.ts`, onnxruntime-web WebAssembly). 얼굴 **수**만 세고, 누구인지
구별하거나 얼굴 위치·특징을 저장하지 않는다. 손님 화면으로 내려가지 않는다(`public/` 밖).
