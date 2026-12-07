# Files in this folder (「배경 설정」)

| File                                      | From                                                                                                                                        | Licence                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `model/selfie_segmenter_landscape.tflite` | https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter_landscape/float16/latest/selfie_segmenter_landscape.tflite | Apache License, Version 2.0 |
| `model/selfie_segmenter.tflite`           | https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite                     | Apache License, Version 2.0 |
| `<id>.jpg`, `<id>.chip.jpg`               | The organiser's STUDIO SHALOM First Collection (`Backdrops_Collection_FINAL`, `manifest.csv`), resized only by `npm run backdrops:build`    | Supplied by the organiser   |

MediaPipe is Copyright The MediaPipe Authors and is licensed under the Apache License, Version 2.0
(https://www.apache.org/licenses/LICENSE-2.0). The models are redistributed unchanged; their SHA-256 are
held by `tests/unit/backdrops.test.ts`. The landscape model takes the booth's 4:3 shots, the square
one (2026-12-07) upright and square phone photos of 「내 사진으로 참여하기」. The runtime is the booth's own non-SIMD copy in
`public/retouch/mediapipe` (0.10.21, Safari 15).

The backdrops are design candidates (the package's status "candidate"); each original's SHA-256 is
in `config/backdrops.json` and checked by the build. The originals have no ICC profile: sRGB is
assumed. Never hand-edit the JPEGs: change the config and run the build.
