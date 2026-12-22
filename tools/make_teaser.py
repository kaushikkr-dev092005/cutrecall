"""
Authors the fifth racing release from the kit's lossless Camera 07 or Alt 02 file.
Run with --revision 2 to generate the replacement without touching the original.
The teaser is catalogued but joins the analysis only when a Jira link (read through Teamwork Graph, or a labeled manual mapping) connects it to the campaign.
Media identity is carried by generic `sha256` metadata, not a CutRecall namespace.
"""
import argparse, hashlib, os, shutil, subprocess, sys
from pathlib import Path
import opentimelineio as otio

ROOT = Path(__file__).resolve().parent.parent
KIT = ROOT / "kit" / "fixtures"
OUT = ROOT / "fixtures" / "racing-extra"
W, H = 384, 216
FFMPEG = os.environ.get("CUTRECALL_FFMPEG") or (str(ROOT / ".tools" / "ffmpeg.exe") if (ROOT / ".tools" / "ffmpeg.exe").exists() else shutil.which("ffmpeg"))
if not FFMPEG:
    sys.exit("FFmpeg not found")

def decode(p):
    data = subprocess.check_output([FFMPEG, "-loglevel", "error", "-nostdin", "-i", str(p), "-map", "0:v:0", "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-f", "rawvideo", "-"])
    n = W * H * 3 // 2
    return [data[k:k + n] for k in range(0, len(data), n)]

def main():
    OUT.mkdir(parents=True, exist_ok=True)
    parser = argparse.ArgumentParser()
    parser.add_argument("--revision", type=int, choices=(1, 2), default=1)
    revision = parser.parse_args().revision
    stem = f"teaser-v{revision}"
    source, label = ("cam07", "Camera 07 wide") if revision == 1 else ("alt02", "Alt 02 wide")
    cam = KIT / "media" / f"{source}.mp4"
    sha = hashlib.sha256(cam.read_bytes()).hexdigest()
    rt = lambda v: otio.opentime.RationalTime(v, 24)
    tr = lambda s, d: otio.opentime.TimeRange(rt(s), rt(d))
    ref = otio.schema.ExternalReference(target_url=f"../../kit/fixtures/media/{cam.name}", available_range=tr(0, 336))
    ref.metadata["sha256"] = sha
    t = otio.schema.Timeline(name="Teaser")
    v = otio.schema.Track(name="Picture", kind=otio.schema.TrackKind.Video)
    v.append(otio.schema.Gap(source_range=tr(0, 36)))
    v.append(otio.schema.Clip(name=label, media_reference=ref, source_range=tr(236, 48)))
    t.tracks.append(v)
    p = OUT / f"{stem}.otio"
    otio.adapters.write_to_file(t, str(p))
    src = decode(cam)
    blank = bytes([16]) * (W * H) + bytes([128]) * (W * H // 2)
    frames = [blank] * 36 + [src[236 + i] for i in range(48)]
    out = OUT / f"{stem}.mp4"
    proc = subprocess.Popen([FFMPEG, "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{W}x{H}", "-r", "24", "-i", "-", "-c:v", "libx264", "-qp", "0", "-preset", "veryslow", "-pix_fmt", "yuv420p", "-g", "1", "-bf", "0", str(out)], stdin=subprocess.PIPE)
    for f in frames:
        proc.stdin.write(f)
    proc.stdin.close()
    assert proc.wait() == 0
    assert decode(out) == frames, "lossless round trip failed"
    print(stem, len(frames), "frames", hashlib.sha256(out.read_bytes()).hexdigest()[:16])

if __name__ == "__main__":
    main()
