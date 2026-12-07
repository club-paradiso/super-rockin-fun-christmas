# Files in this folder (「배경 설정」)

| File                                      | From                                                                                                                                        | Licence                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `model/selfie_segmenter_landscape.tflite` | https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter_landscape/float16/latest/selfie_segmenter_landscape.tflite | Apache License, Version 2.0 |
| `<id>.jpg`, `<id>.chip.jpg`               | 4:3 cuts of this project's media-wall pictures (`public/wall/themes/`, the Figma SS 03 image fills), made by `npm run backdrops:build`      | This project's own artwork  |

MediaPipe is Copyright The MediaPipe Authors and is licensed under the Apache License, Version 2.0
(https://www.apache.org/licenses/LICENSE-2.0). The model is redistributed unchanged; its SHA-256 is
held by `tests/unit/backdrops.test.ts`. The runtime is the booth's own non-SIMD copy in
`public/retouch/mediapipe` (0.10.21, Safari 15).

Never hand-edit the JPEGs: change `config/backdrops.json` and run the build.
