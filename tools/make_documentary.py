"""
Independent second project: "Harbour Lights", a synthetic documentary at 24000/1001 fps.

Authoring and rendering here use the official OpenTimelineIO Python library and its own range
semantics. Nothing in this file imports or reimplements the CutRecall TypeScript engine, so the
renders are an independent check of the engine's frame mapping, including across generations
(documentary render -> trailer -> social cuts).

Requires: Python 3.10+, opentimelineio 0.18.1, Pillow, numpy, FFmpeg (CUTRECALL_FFMPEG or PATH).
Output: fixtures/documentary/{media,timelines,exports}/ and project.json, labels.json.
"""
import hashlib, json, os, shutil, subprocess, sys, zlib
from pathlib import Path

import numpy as np
import opentimelineio as otio
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "fixtures" / "documentary"
W, H = 384, 216
RATE = 24000 / 1001
RATE_STR = "24000/1001"
FFMPEG = os.environ.get("CUTRECALL_FFMPEG") or (str(ROOT / ".tools" / "ffmpeg.exe") if (ROOT / ".tools" / "ffmpeg.exe").exists() else shutil.which("ffmpeg"))
if not FFMPEG:
    sys.exit("FFmpeg not found")

def font(size):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()

F_BIG, F_SMALL = font(64), font(14)

ASSETS = {
    "ferry_a": dict(label="Cam A Â· harbour ferry", frames=480, bg=(18, 62, 84), accent=(255, 214, 102)),
    "ferry_alt": dict(label="Cam A alt Â· clean take", frames=480, bg=(20, 84, 58), accent=(190, 255, 200)),
    "interview_b": dict(label="Cam B Â· interview", frames=360, bg=(84, 52, 28), accent=(255, 200, 150)),
    "archive_c": dict(label="Archive 1987 reel", frames=240, bg=(70, 70, 70), accent=(230, 220, 190)),
}
FACE = (300, 324)  # ferry_a frames showing a bystander who withdrew consent (half-open)

def sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()

def encode(frames_rgb_iter, n, path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    p = subprocess.Popen([FFMPEG, "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", RATE_STR, "-i", "-",
                          "-c:v", "libx264", "-qp", "0", "-preset", "veryslow", "-pix_fmt", "yuv420p", "-g", "1", "-bf", "0", "-r", RATE_STR, str(path)], stdin=subprocess.PIPE)
    for f in frames_rgb_iter:
        p.stdin.write(f)
    p.stdin.close()
    if p.wait() != 0:
        raise RuntimeError(f"encode failed {path}")

def encode_yuv(frames_yuv, path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    p = subprocess.Popen([FFMPEG, "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{W}x{H}", "-r", RATE_STR, "-i", "-",
                          "-c:v", "libx264", "-qp", "0", "-preset", "veryslow", "-pix_fmt", "yuv420p", "-g", "1", "-bf", "0", "-r", RATE_STR, str(path)], stdin=subprocess.PIPE)
    for f in frames_yuv:
        p.stdin.write(f)
    p.stdin.close()
    if p.wait() != 0:
        raise RuntimeError(f"encode failed {path}")

def decode(path: Path):
    data = subprocess.check_output([FFMPEG, "-loglevel", "error", "-nostdin", "-i", str(path), "-map", "0:v:0", "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-f", "rawvideo", "-"])
    n = W * H * 3 // 2
    assert len(data) % n == 0
    return [data[k:k + n] for k in range(0, len(data), n)]

def draw_asset(aid, spec, i):
    img = Image.new("RGB", (W, H), spec["bg"])
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, 22], fill=tuple(max(0, c - 12) for c in spec["bg"]))
    d.text((8, 4), f"HARBOUR LIGHTS / {spec['label'].upper()}", fill=spec["accent"], font=F_SMALL)
    d.text((12, 48), f"{i:03d}", fill=(255, 255, 255), font=F_BIG)
    d.text((12, 128), "SOURCE FRAME", fill=spec["accent"], font=F_SMALL)
    x = int(8 + (W - 16) * i / spec["frames"])
    d.rectangle([8, H - 18, W - 8, H - 14], fill=(0, 0, 0))
    d.rectangle([8, H - 18, x, H - 14], fill=spec["accent"])
    if aid == "ferry_a" and FACE[0] <= i < FACE[1]:
        d.rectangle([228, 40, 368, 160], outline=(255, 80, 80), width=4)
        d.text((240, 92), "BYSTANDER", fill=(255, 120, 120), font=F_SMALL)
    # Per-frame noise strip keeps every frame unique even where text would repeat.
    rng = np.random.default_rng(zlib.crc32(f"{aid}:{i}".encode()))
    arr = np.array(img)
    arr[H - 10:H - 4, 8:W - 8] = rng.integers(0, 255, size=(6, W - 16, 3), dtype=np.uint8)
    return arr.tobytes()

# ---------------------------------------------------------------- timelines (official OTIO API)
def rt(v):
    return otio.opentime.RationalTime(v, RATE)

def tr(s, d):
    return otio.opentime.TimeRange(rt(s), rt(d))

def ref(name, frames, sha256):
    r = otio.schema.ExternalReference(target_url=name, available_range=tr(0, frames))
    r.metadata["sha256"] = sha256  # generic metadata; no CutRecall namespace
    return r

def clip(name, media, start, dur, effects=()):
    c = otio.schema.Clip(name=name, media_reference=media, source_range=tr(start, dur))
    for e in effects:
        c.effects.append(e)
    return c

def gap(d):
    return otio.schema.Gap(source_range=tr(0, d))

def timeline(name, video_items, overlay=None, audio=False):
    t = otio.schema.Timeline(name=name)
    t.global_start_time = rt(86400)  # 01:00:00:00 style start, display only
    v1 = otio.schema.Track(name="V1", kind=otio.schema.TrackKind.Video)
    for it in video_items:
        v1.append(it)
    t.tracks.append(v1)
    if overlay:
        v2 = otio.schema.Track(name="V2 titles", kind=otio.schema.TrackKind.Video)
        for it in overlay:
            v2.append(it)
        t.tracks.append(v2)
    if audio:
        a1 = otio.schema.Track(name="A1 music", kind=otio.schema.TrackKind.Audio)
        a1.append(otio.schema.Clip(name="score", media_reference=otio.schema.MissingReference(), source_range=tr(0, 200)))
        t.tracks.append(a1)
    return t

# ---------------------------------------------------------------- independent renderer
def media_frame(clip_obj, local):
    """Frame index in the media file for local frame `local` of a clip, by OTIO semantics."""
    sr = clip_obj.trimmed_range()
    ar = clip_obj.media_reference.available_range
    start = round(sr.start_time.value - (ar.start_time.value if ar else 0))
    dur = round(sr.duration.value)
    for e in clip_obj.effects:
        if isinstance(e, otio.schema.FreezeFrame):
            return start
        if isinstance(e, otio.schema.LinearTimeWarp):
            k = e.time_scalar
            if k < 0:
                return start + dur - 1 - local
            return start + int(np.floor(local * k + 1e-9))
    return start + local

def compose_at(item, f, decoded, blank):
    """Pixels for frame f of a Stack/Track/Timeline, top-most enabled video layer wins."""
    if isinstance(item, otio.schema.Timeline):
        item = item.tracks
    if isinstance(item, otio.schema.Stack):
        for track in reversed(list(item)):
            if not track.enabled or (isinstance(track, otio.schema.Track) and track.kind != otio.schema.TrackKind.Video):
                continue
            px = compose_at(track, f, decoded, None)
            if px is not None:
                return px
        return blank
    if isinstance(item, otio.schema.Track):
        for i, child in enumerate(item):
            if isinstance(child, otio.schema.Transition):
                continue
            r = item.range_of_child_at_index(i)
            s, d = round(r.start_time.value), round(r.duration.value)
            if s <= f < s + d:
                if isinstance(child, otio.schema.Gap) or not child.enabled:
                    return None
                local = f - s
                if isinstance(child, otio.schema.Stack):
                    inner = round(child.trimmed_range().start_time.value) + local
                    return compose_at(child, inner, decoded, blank)
                path = child.media_reference.target_url
                return decoded[path][media_frame(child, local)]
        return None
    raise TypeError(type(item))

def render(tl, tl_path: Path, out_path: Path):
    decoded = {}
    def collect(it):
        for c in it.find_clips():
            mr = c.media_reference
            if isinstance(mr, otio.schema.ExternalReference) and mr.target_url not in decoded:
                p = (tl_path.parent / mr.target_url).resolve()
                assert OUT in p.parents, "path escapes project"
                decoded[mr.target_url] = decode(p)
    collect(tl)
    blank = bytes([16]) * (W * H) + bytes([128]) * (W * H // 2)
    n = round(tl.duration().value)
    frames = [compose_at(tl, f, decoded, blank) for f in range(n)]
    encode_yuv(frames, out_path)
    return n

def main():
    (OUT / "media").mkdir(parents=True, exist_ok=True)
    (OUT / "timelines").mkdir(parents=True, exist_ok=True)
    (OUT / "exports").mkdir(parents=True, exist_ok=True)
    shas = {}
    for aid, spec in ASSETS.items():
        p = OUT / "media" / f"{aid}.mp4"
        if not p.exists():
            encode((draw_asset(aid, spec, i) for i in range(spec["frames"])), spec["frames"], p)
        shas[aid] = sha(p)
    M = lambda aid: ref(f"../media/{aid}.mp4", ASSETS[aid]["frames"], shas[aid])

    def documentary(v):
        montage = otio.schema.Stack(name="Opening montage")
        inner = otio.schema.Track(name="V1", kind=otio.schema.TrackKind.Video)
        inner.append(clip("archive harbour 1987", M("archive_c"), 10, 24))
        inner.append(clip("interview open", M("interview_b"), 0, 24))
        montage.append(inner)
        ferry = "ferry_a" if v == 1 else "ferry_alt"
        items = [
            montage,
            clip("ferry departs", M(ferry), 240, 120),
            otio.schema.Transition(name="dissolve", transition_type=otio.schema.TransitionTypes.SMPTE_Dissolve, in_offset=rt(6), out_offset=rt(6)),
            clip("interview main", M("interview_b"), 60, 120),
            clip("archive rewind", M("archive_c"), 100, 24, [otio.schema.LinearTimeWarp(time_scalar=-1)]),
            clip("ferry returns", M("ferry_a"), 400, 48),
        ]
        overlay = [gap(176), clip("lower third archive", M("archive_c"), 200, 24)]
        return timeline(f"Harbour Lights documentary v{v}", items, overlay, audio=True)

    def save(tl, name):
        p = OUT / "timelines" / f"{name}.otio"
        otio.adapters.write_to_file(tl, str(p))
        return p

    renders = {}
    def build(name, tl, parents=()):
        p = save(tl, name)
        out = OUT / "exports" / f"{name}.mp4"
        n = render(otio.adapters.read_from_file(str(p)), p, out)
        renders[name] = dict(path=f"exports/{name}.mp4", timeline=f"timelines/{name}.otio", frames=n, parents=[f"{x}.mp4" for x in parents], sha=sha(out))
        return out

    build("doc-v1", documentary(1))
    build("doc-v2", documentary(2))
    R = lambda name: ref(f"../exports/{name}.mp4", renders[name]["frames"], renders[name]["sha"])
    # Generation 2: cut from the documentary v1 render, exported before the re-cut.
    build("trailer-v1", timeline("Official trailer", [clip("doc ferry", R("doc-v1"), 100, 48), gap(12), clip("doc rewind", R("doc-v1"), 288, 24), clip("doc open", R("doc-v1"), 0, 24)]), ["doc-v1"])
    build("short-v1", timeline("YouTube Short", [clip("doc ferry reversed", R("doc-v1"), 120, 20, [otio.schema.LinearTimeWarp(time_scalar=-1)]), gap(4), clip("doc interview", R("doc-v1"), 170, 60)]), ["doc-v1"])
    build("reel-v1", timeline("Behind-the-scenes reel", [clip("doc ferry half speed", R("doc-v1"), 96, 48, [otio.schema.LinearTimeWarp(time_scalar=0.5)]), clip("doc archive", R("doc-v1"), 0, 24)]), ["doc-v1"])
    # Generation 3: cut from the trailer render.
    build("insta-v1", timeline("Instagram ad", [clip("trailer open", R("trailer-v1"), 0, 40)]), ["trailer-v1"])
    build("regional-v1", timeline("Regional campaign", [clip("trailer tail", R("trailer-v1"), 36, 72)]), ["trailer-v1"])
    build("sponsor-v1", timeline("Sponsor campaign", [gap(10), clip("trailer hold frame", R("trailer-v1"), 20, 24, [otio.schema.FreezeFrame()]), clip("trailer tail", R("trailer-v1"), 60, 48)]), ["trailer-v1"])

    # Independent labels: which output frames of each render show the withdrawn frames, found by
    # tracing pixels (decoded frame hashes) back to ferry_a frames 300-323. No timeline math involved.
    face_hashes = {hashlib.sha256(fr).hexdigest(): i for i, fr in enumerate(decode(OUT / "media" / "ferry_a.mp4")) if FACE[0] <= i < FACE[1]}
    labels = {}
    for name, r in renders.items():
        hits = [k for k, fr in enumerate(decode(OUT / r["path"])) if hashlib.sha256(fr).hexdigest() in face_hashes]
        spans = []
        for k in hits:
            if spans and spans[-1][1] == k:
                spans[-1][1] = k + 1
            else:
                spans.append([k, k + 1])
        labels[name] = spans
    (OUT / "labels.json").write_text(json.dumps({"method": "decoded-pixel trace of ferry_a frames 300-323 through every render (independent of timelines)", "outputSpans": labels}, indent=1))

    people = dict(
        maya={"name": "Maya Okafor", "role": "Series producer"},
        tom={"name": "Tom Reyes", "role": "Trailer editor"},
        ines={"name": "InÃªs Duarte", "role": "Social editor"},
        kofi={"name": "Kofi Mensah", "role": "Documentary editor"},
        legal={"name": "Hannah Brooks", "role": "Clearances"},
    )
    deliveries = [
        ("documentary", "Documentary (broadcast)", "doc-v2", "2026-12-22T20:00:00+00:00", "GB", "broadcast", people["kofi"]),
        ("trailer", "Official trailer", "trailer-v1", "2026-12-21T12:00:00+00:00", "GB", "youtube", people["tom"]),
        ("short", "YouTube Short", "short-v1", "2026-12-21T15:00:00+00:00", "GB", "youtube", people["ines"]),
        ("reel", "Behind-the-scenes reel", "reel-v1", "2026-12-22T09:00:00+00:00", "GB", "web", people["ines"]),
        ("insta", "Instagram ad", "insta-v1", "2026-12-21T18:00:00+00:00", "GB", "instagram", people["ines"]),
        ("regional", "Regional campaign", "regional-v1", "2026-12-21T19:00:00+00:00", "IE", "broadcast", people["tom"]),
        ("sponsor", "Sponsor campaign", "sponsor-v1", "2026-12-22T08:00:00+00:00", "GB", "web", people["tom"]),
    ]
    edit_ids = {"doc-v1": ("documentary", 1), "doc-v2": ("documentary", 2), "trailer-v1": ("trailer", 1), "short-v1": ("short", 1), "reel-v1": ("reel", 1), "insta-v1": ("insta", 1), "regional-v1": ("regional", 1), "sponsor-v1": ("sponsor", 1)}
    project = {
        "assets": [dict(id=k, revision=1, label=v["label"], path=f"media/{k}.mp4", frames=v["frames"], rate=[24000, 1001]) for k, v in ASSETS.items()],
        "timelines": [dict(path=f"timelines/{n}.otio", editId=edit_ids[n][0], revision=edit_ids[n][1], label=f"{n}") for n in renders],
        "renders": [dict(path=r["path"], timeline=r["timeline"], frames=r["frames"], parents=r["parents"], renderedBy="tools/make_documentary.py independent OTIO renderer") for r in renders.values()],
        "bundle": {
            "id": "sample-harbour-lights",
            "label": "Sample Â· Harbour Lights documentary",
            "synthetic": True,
            "provenance": "Synthetic media authored and rendered by tools/make_documentary.py with the official OpenTimelineIO library. Independent of the racing kit and of the CutRecall engine. People are fictional.",
            "zone": "Europe/London",
            "deliveries": [dict(id=i, label=l, timeline=f"{t}.otio", publishAt=p, region=rg, outlet=o, editor=e, owner=people["maya"], render=f"{t}.mp4", approvedBy=people["legal"]) for i, l, t, p, rg, o, e in deliveries],
            "restrictions": [dict(id="consent-3", revision=1, label="Consent withdrawn", asset=dict(id="ferry_a", revision=1), span=dict(start=FACE[0], end=FACE[1]), reason="A bystander visible in Cam A frames 300â€“323 withdrew consent. The documentary was re-cut; every derived export must be checked (sample policy).", authority="Clearances (fictional)", evidence=dict(kind="sample", ref="fixtures/documentary/project.json#restriction", revision="1"), confirmedBy="Hannah Brooks")],
            "alternates": [dict(**{"for": dict(id="ferry_a", revision=1)}, asset=dict(id="ferry_alt", revision=1), note="clean take of the same ferry move", approvedBy="Hannah Brooks")],
            "costModel": {"reExport": 1},
            "availableImports": [],
            "notes": ["23.976 fps (24000/1001). Timelines start at 01:00:00:00 for display only.", "Every render was produced by an independent Python renderer from the OTIO files with the official library."],
        },
    }
    (OUT / "project.json").write_text(json.dumps(project, indent=1))
    print("documentary:", {k: v["frames"] for k, v in renders.items()})
    print("labels:", labels)

if __name__ == "__main__":
    main()
