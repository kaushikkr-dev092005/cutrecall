"""
Independent pixel judge for a validation study built by tools/validation-study.mts.

    python3 tools/validation-pixels.py <workdir> [labels-out.json]

Shares no code with CutRecall: Python standard library and FFmpeg only. It decodes the source clip and
every cut to raw RGB frames, and labels a cut frame "restricted" when its pixels are byte-identical to
one of the restricted source frames. No timeline, no CutRecall hash and no engine output is read; the
only thing taken from the sealed folder is which render file each kit name stands for.
Writes labels in the labelling kit's format so tools/validation-study.mts compare can read them.
"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time


def ffmpeg() -> str:
    exe = os.environ.get("CUTRECALL_FFMPEG") or shutil.which("ffmpeg")
    if not exe:
        sys.exit("FFmpeg was not found. Install it or set CUTRECALL_FFMPEG.")
    return exe


def probe(path: str) -> tuple[int, int]:
    out = subprocess.run([ffmpeg(), "-hide_banner", "-nostdin", "-i", path], capture_output=True, text=True).stderr
    for token in out.split():
        part = token.rstrip(",")
        if "x" in part and part.replace("x", "").isdigit():
            w, h = part.split("x")
            if 16 <= int(w) <= 16384 and 16 <= int(h) <= 16384:
                return int(w), int(h)
    sys.exit(f"Could not read the frame size of {path}")


def frame_digests(path: str) -> list[str]:
    """One digest per decoded frame, in order. Frames are streamed, never held in memory together."""
    w, h = probe(path)
    size = w * h * 3
    proc = subprocess.Popen([ffmpeg(), "-loglevel", "error", "-nostdin", "-i", path, "-map", "0:v:0", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], stdout=subprocess.PIPE)
    digests: list[str] = []
    assert proc.stdout is not None
    while True:
        buf = proc.stdout.read(size)
        if len(buf) < size:
            break
        digests.append(hashlib.blake2b(buf, digest_size=16).hexdigest())
    if proc.wait() != 0:
        sys.exit(f"FFmpeg failed to decode {path}")
    return digests


def spans(frames: list[int]) -> list[tuple[int, int]]:
    out: list[tuple[int, int]] = []
    for f in frames:
        if out and f == out[-1][1] + 1:
            out[-1] = (out[-1][0], f)
        else:
            out.append((f, f))
    return out


def main() -> None:
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    work = os.path.abspath(sys.argv[1])
    out_path = sys.argv[2] if len(sys.argv) > 2 else os.path.join(work, "labels-pixels.json")
    sealed = json.load(open(os.path.join(work, "sealed", "engine.json")))
    restriction, order = sealed["restriction"], sealed["kitOrder"]
    media = [f for f in os.listdir(os.path.join(work, "media")) if f.endswith(".mp4")]
    if len(media) != 1:
        sys.exit("Expected exactly one source clip in media/")
    started = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    source = frame_digests(os.path.join(work, "media", media[0]))
    restricted = set(source[restriction["start"]:restriction["end"]])
    # A restricted frame that is pixel-identical to an unrestricted source frame cannot be told apart by pixels.
    ambiguous = restricted & (set(source[:restriction["start"]]) | set(source[restriction["end"]:]))
    cuts = []
    for cut in order:
        t0 = time.time()
        digests = frame_digests(os.path.join(work, "renders", f"{cut['id']}-v1.mp4"))
        hits = [i for i, d in enumerate(digests) if d in restricted]
        found = spans(hits)
        cuts.append({
            "kit": cut["kit"], "uses": "yes" if found else "no",
            "ranges": ", ".join(f"{a}-{b}" if a != b else str(a) for a, b in found),
            "seconds": round(time.time() - t0), "done": True, "framesJudged": len(digests),
        })
        print(f"{cut['kit']}: {len(digests)} frames, restricted at {found or 'none'}")
    json.dump({
        "study": sealed["study"], "labeller": "independent pixel judge (Python and FFmpeg, exact RGB match)",
        "startedAt": started, "finishedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "sawToolOutputFirst": False,
        "protocol": "every frame of every cut, byte-identical RGB match against the restricted source frames",
        "sourceFrames": len(source), "restrictedFramesIdenticalToOtherSourceFrames": len(ambiguous), "cuts": cuts,
    }, open(out_path, "w"), indent=2)
    print(f"wrote {out_path}; restricted frames identical to an unrestricted source frame: {len(ambiguous)}")


if __name__ == "__main__":
    main()
