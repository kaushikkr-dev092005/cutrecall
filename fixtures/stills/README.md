# Stills for "Recall from a still"

Made with FFmpeg from the kit media, to stand in for screenshots someone might paste. Each was taken
from a decoded frame, scaled, saved as a lossy JPEG (`-q:v 9`), then reduced with the area filter to 256 px wide (144 for the vertical still) and
stored as binary PPM so tests can read the pixels without an image library.

| File | Taken from | Change |
|---|---|---|
| `cam07-245.ppm` | `kit/fixtures/media/cam07.mp4` frame 245 | 1280x720 JPEG, then 256x144 |
| `bumper-24.ppm` | `kit/fixtures/exports/bumper-v1.mp4` frame 24 (shows cam07 frame 252) | 960x540 JPEG, then 256x144 |
| `alt02-245.ppm` | `kit/fixtures/media/alt02.mp4` frame 245 (clean take, control) | 1280x720 JPEG, then 256x144 |
| `launch-210-vertical.ppm` | `kit/fixtures/exports/launch-v1.mp4` frame 210 (shows cam07 frame 246) | centred 9:16 crop, 405x720 JPEG, then 144x256 |

The JPEGs in `static/workbench/public/samples/racing/still-*.jpg` are the full-size versions offered by
the workbench's "Try a sample still" buttons.
