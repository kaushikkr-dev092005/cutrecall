# CutRecall · Codegeist 2026 agent kit

Open this folder in your coding agent. Keep the fixtures together. Paste the following instruction.

> Read CutRecall_Master_Build_Prompt.md completely. Implement CutRecall in this workspace, preserving existing project code. Use fixtures as test data and keep the independent oracle outside the app. First run the fixture checks, reproduce the one-frame boundary from the OTIO inputs, and verify Forge feasibility. Continue through the Jira workflow, repair optimizer, wrong-export rejection, live integration checks and clean-site installation plan. Run tests, fix failures and report only what you verified. Never publish or submit without my approval.

## Quick checks

Use Python 3.10 or later from the extracted folder. The first command uses only the standard library. The second also needs FFmpeg available on PATH and the Python package opentimelineio, tested with 0.18.1.

```sh
python verify_kit.py
python verify_kit.py --media --otio
```

The kit contains seven actual OpenTimelineIO files, two lossless synthetic source clips and seven matching renders. Each output begins with a black leader representing other shots. Jump to frame 204 in launch-v1, 60 in short-v1 or 24 in bumper-v1. Frame numbers use zero-based counting at 24 fps. The calibration files use a common 384 by 216 raster regardless of destination. The clips are silent and intended for testing. The labels are fictional.

- Start with the v1 entries in fixtures/campaign.json. Media paths, timings, hashes and costs are relative to this folder’s fixtures directory. The test files refer to media relative to their own timeline location.
- The REVEAL marker covers camera frames 240 through 251. The EDGE label marks 252. The policy is supplied independently. Never infer a business rule from the pixels.
- Extend the exclusive end from 252 to 253. Bumper output frame 24 now violates the embargo. Compare bumper-v2, where output 24 maps to camera frame 253.
- Try to validate launch-v2.otio against launch-v1.mp4. The mismatched movie is the intended negative control. Then load launch-v2.mp4. The supplied hashes describe synthetic known-good pairs only.
- Keep fixtures/expected.json out of the production code and any model context used to classify findings. The checker handles only this tiny fixture layout. A passing result verifies the test kit alone.
- Some browsers lack lossless H.264 support. Verify these originals using FFmpeg. If generating browser-compatible viewing proxies, identify them separately and never compare a proxy digest with an original hash.

All bundled campaign data is synthetic. The kit supplies a project brief and reproducible tests. You still need to implement, install and demonstrate the Forge app. It includes no credentials or live Atlassian data.
