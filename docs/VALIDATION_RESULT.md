# Real-footage validation (R05)

Run on 22 December 2026 on `feature/production-hardening`. Data: [measurements/validation](measurements/validation).

## What this is, and what it is not

- **It is** a run of CutRecall on real footage: the first 44 seconds of a published film from The Tangent Theory, cut into five deliveries, with the answers checked by labellers that never saw CutRecall's output.
- **It is not** an editor study. No person labelled these cuts. The labellers are a pixel-matching program and vision models. R05 asks for a human editor; that session has not been run, and the labelling page for it is ready (see "Adding the human session").
- **It supports no accuracy or time-saving claim.** It is one clip, five cuts, 1,725 output frames, with one restricted shot. The repository still makes no such claim.

## Setup

| | |
|---|---|
| Footage and owner | The Tangent Theory (YouTube channel `@the_tangent_theory09`), "Does Max Verstappen Drive Like Ayrton Senna?", first 44 s: 1,320 frames at 30 fps. A computer-generated reconstruction published by the channel, used on the channel owner's instruction. |
| Permission | Ownership is as stated by the owner. An automated ownership check through the YouTube API could not run because the API quota was exhausted that day. The footage is not in this repository. |
| Working copy | 640x360, lossless H.264, made from the 480p stream of the published film. |
| Restricted | "Sponsor livery shot on hold": source frames 342–509 (168 frames, one shot: the pit-straight pass ending in the side close-up), not to publish before 2026-12-24 18:00 IST. |
| Timelines | OpenTimelineIO written by `tools/validation-study.mts`. They were not exported from an editing application. |
| Renders | Lossless, made with FFmpeg from the working copy, so decoded frames can be compared exactly. |

The five cuts were chosen to include: a cut that uses the whole restricted shot; a second-generation cut made from that cut's render; a cut that uses only the last 10 restricted frames at its head; a near miss that uses the frames on both sides of the restricted shot and a look-alike shot of the same car; and a clean control. The labellers saw them as "Cut 1" to "Cut 5" in a shuffled order.

## Labellers

| Labeller | What it saw | How it judged |
|---|---|---|
| Pixel judge (`tools/validation-pixels.py`) | The source clip and the five renders | Python and FFmpeg only, no CutRecall code. A cut frame is restricted when its RGB pixels are byte-identical to a restricted source frame. Every frame of every cut. |
| Sonnet (hosted vision model), fresh context | 65 numbered contact sheets: every frame of the restricted shot and of every cut | Viewed the sheets and wrote ranges. It was told to open no other folder and run no analysis code; its kit folder held no answers. Its times per cut are its own rough estimates. |
| Qwen4 (owner's own gateway), stopped early | A strip of three restricted frames and one cut frame per question | Answers yes or no per frame: every 15th frame plus the last, then a binary search where neighbouring answers differ. Stopped by the owner after 102 frames because it needed about a minute per frame. It is **not counted as a labeller** below. What it had finished agreed with CutRecall: Cut 1 restricted at 0–9 exactly, Cut 2 and Cut 3 none. On Cut 4 it had answered 24 of 29 samples: yes at every sample from 90 to 240 and no at the others it reached (0, 15, 30, 45, 60, 75, 255, 270, 300, 315, 330, 360, 375), consistent with CutRecall's 82–249 at that sampling step; the boundaries were not refined. Cut 5 was not started. |

None of them read a timeline, a CutRecall frame hash or any CutRecall result. The results below are from the two labellers that covered all five cuts. The person who built the study (and so knew the answers) is not a labeller.

## Results

Restricted: Sponsor livery shot on hold, source frames 342–509 of 1320. 5 cuts, 1725 output frames in all.

### CutRecall

| Cut (kit name) | Frames | Status | Restricted output frames | Render check |
|---|---|---|---|---|
| Promo (Cut 1) | 322 | Hold | 0–9 | decoded-match, 322 frames compared |
| The Last Tenth cut (Cut 2) | 423 | Awaiting approval | none | decoded-match, 423 frames compared |
| Gearbox explainer (Cut 3) | 300 | Awaiting approval | none | decoded-match, 300 frames compared |
| Teaser (Cut 4) | 412 | Hold | 82–249 | decoded-match, 412 frames compared |
| Story cut (made from the teaser render) (Cut 5) | 268 | Hold | 0–49 | decoded-match, 268 frames compared |

### Labels: independent pixel judge (Python and FFmpeg, exact RGB match)

Started 2026-12-21T22:26:39Z, finished 2026-12-21T22:26:42Z. Protocol: every frame of every cut, byte-identical RGB match against the restricted source frames. Made without sight of any CutRecall output.

| Cut (kit name) | Uses restricted? | Output frames | Frames looked at | Time (s) | Hold agrees with CutRecall | Frames agree exactly |
|---|---|---|---|---|---|---|
| Promo (Cut 1) | yes | 0–9 | 322 | 0 | yes | yes |
| The Last Tenth cut (Cut 2) | no | none | 423 | 0 | yes | yes |
| Gearbox explainer (Cut 3) | no | none | 300 | 0 | yes | yes |
| Teaser (Cut 4) | yes | 82–249 | 412 | 0 | yes | yes |
| Story cut (made from the teaser render) (Cut 5) | yes | 0–49 | 268 | 0 | yes | yes |

Hold decision agrees on 5 of 5 cuts; frame ranges agree exactly on 5 of 5. Holds this labeller missed: none. Clean cuts this labeller marked: none.

### Labels: Sonnet (hosted vision model, picture-only judge, fresh context)

Started 2026-12-21T22:53:22Z, finished 2026-12-21T22:54:35Z. Protocol: viewed numbered contact sheets of every frame of every cut and of the restricted shot; pictures only. Made without sight of any CutRecall output.

| Cut (kit name) | Uses restricted? | Output frames | Frames looked at | Time (s) | Hold agrees with CutRecall | Frames agree exactly |
|---|---|---|---|---|---|---|
| Promo (Cut 1) | yes | 0–9 | 322 | 60 | yes | yes |
| The Last Tenth cut (Cut 2) | no | none | 423 | 90 | yes | yes |
| Gearbox explainer (Cut 3) | no | none | 300 | 60 | yes | yes |
| Teaser (Cut 4) | yes | 82–249 | 412 | 90 | yes | yes |
| Story cut (made from the teaser render) (Cut 5) | yes | 0–49 | 268 | 60 | yes | yes |

Hold decision agrees on 5 of 5 cuts; frame ranges agree exactly on 5 of 5. Holds this labeller missed: none. Clean cuts this labeller marked: none.

### Stale file

Corrected timeline of teaser with the old movie: **Stale export**. With the new movie: **Exact decoded match**.

### Cropped copies (perceptual search, tested separately)

| Variant | Restricted frames | Found | False positives | Missed |
|---|---|---|---|---|
| centre 80% crop, lossy | 168 | 168 | 0 | 0 |
| 9:16 vertical crop, centred, lossy | 168 | 159 | 0 | 9 |
| 9:16 vertical crop, 20% off centre, lossy | 168 | 3 | 0 | 165 |

## Limits

- The cuts were designed and rendered by the same tooling that runs CutRecall, by someone who knew the answers. The labellers did not, but the cuts are not real editorial work and the timelines did not come from an editing application.
- Every boundary of the restricted footage in these cuts falls on a hard cut, which is the easy case for a labeller looking at pictures. A restriction that starts or ends inside a continuous shot would be much harder to label by eye.
- The renders are lossless. A lossy delivery cannot be checked by exact pixel match; that is what the cropped-copy rows are for, and the off-centre crop row shows where perceptual search fails.
- The Qwen judge was stopped before it finished, so its partial answers are reported for information only. Its protocol samples every 15th frame, so a restricted stretch shorter than that in the middle of a cut could fall between its samples.
- The Sonnet judge's adherence to its rules (pictures only, no other folder) is as it reported; its 68 tool calls match 65 sheets, one index file and its two clock readings and answer file.
- The film shows third-party liveries and marks. Whether any of this footage may be published with the project is the owner's decision; none of it is committed here.

## Adding the human session

```sh
node tools/validation-study.mts build <spec.json> <workdir>    # needs the footage; builds kit/index.html
# a person opens <workdir>/kit/index.html, labels the five cuts and downloads labels.json
node tools/validation-study.mts compare <workdir> labels.json,docs/measurements/validation/labels-pixels.json
```

The page shows every frame of every cut with its number, records the time spent per cut, and holds no answers. The spec used here is `docs/measurements/validation/spec.json` (its source path must point at a local copy of the footage).
