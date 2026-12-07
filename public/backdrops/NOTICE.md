# Files in this folder (「배경 설정」)

| File                                      | From                                                                                                                                        | Licence                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `model/selfie_segmenter_landscape.tflite` | https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter_landscape/float16/latest/selfie_segmenter_landscape.tflite | Apache License, Version 2.0 |
| `<id>.jpg`, `<id>.chip.jpg`               | The organiser's STUDIO SHALOM First Collection (`Backdrops_Collection_FINAL`, `manifest.csv`), resized only by `npm run backdrops:build`    | Supplied by the organiser   |

MediaPipe is Copyright The MediaPipe Authors and is licensed under the Apache License, Version 2.0
(https://www.apache.org/licenses/LICENSE-2.0). The model is redistributed unchanged; its SHA-256 is
held by `tests/unit/backdrops.test.ts`. The runtime is the booth's own non-SIMD copy in
`public/retouch/mediapipe` (0.10.21, Safari 15).

The backdrops are design candidates (the package's status "candidate"); each original's SHA-256 is
in `config/backdrops.json` and checked by the build. The originals have no ICC profile: sRGB is
assumed. Never hand-edit the JPEGs: change the config and run the build.
