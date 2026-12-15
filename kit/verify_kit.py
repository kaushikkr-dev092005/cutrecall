"""Check only the included reference files. This small independent oracle is not a product implementation."""
import argparse, hashlib, itertools, json, subprocess
from datetime import datetime
from pathlib import Path
root = Path(__file__).resolve().parent / "fixtures"
args = argparse.ArgumentParser()
args.add_argument("--media", action="store_true", help="Decode the supplied lossless test files with FFmpeg and compare each output frame")
args.add_argument("--otio", action="store_true", help="Additionally validate with the official Python OpenTimelineIO package")
opt = args.parse_args()
if opt.otio:
    import opentimelineio as otio

def check(ok, label):
    if not ok:
        raise ValueError(label)

def path(name):
    p=(root / name).resolve()
    check(root in p.parents and p.is_file(),name)
    return p

def digest(name):
    return hashlib.sha256(path(name).read_bytes()).hexdigest()

def decode(name):
    data=subprocess.check_output(["ffmpeg","-loglevel","error","-nostdin","-i",str(path(name)),"-map","0:v:0","-fps_mode","passthrough","-pix_fmt","yuv420p","-f","rawvideo","-"])
    n=384*216*3//2
    check(len(data)%n==0,name)
    return [hashlib.sha256(data[k:k+n]).digest() for k in range(0,len(data),n)]

meta=json.loads(path("campaign.json").read_text())
expected=json.loads(path("expected.json").read_text())
src={}
for m in meta["media"]:
    check(digest(m["path"])==m["sha256"],m["path"])
    if opt.media:
        frames=decode(m["path"])
        check(len(frames)==m["frames"]==len(set(frames)),m["id"])
        src[m["id"]]=frames

mapping={}
renders={}
for cut in meta["deliveries"]:
    for v in ("v1","v2"):
        if v not in cut:
            continue
        record=cut[v]
        ident=cut["id"],v
        for name in ("render","timeline"):
            check(digest(record[name])==record[name+"Sha256"], (ident,name))
        tl=json.loads(path(record["timeline"]).read_text())
        gap,clip=tl["tracks"]["children"][0]["children"]
        ref=clip["media_references"][clip["active_media_reference_key"]]
        source=ref["metadata"]["cutrecall"]["assetId"]
        offset=int(gap["source_range"]["duration"]["value"])
        start=int(clip["source_range"]["start_time"]["value"])
        length=int(clip["source_range"]["duration"]["value"])
        mapping[ident]=[None]*offset+[(source,start+k) for k in range(length)]
        check(len(mapping[ident])==record["frames"],ident)
        if opt.otio:
            read=otio.adapters.read_from_file(str(path(record["timeline"])))
            lane=read.tracks[0]
            check(lane.range_of_child(lane[1]).start_time.value==offset and lane[1].source_range.start_time.value==start and read.duration().value==record["frames"],ident)
        if opt.media:
            out=decode(record["render"])
            blank=hashlib.sha256(bytes([16])*384*216+bytes([128])*384*108).digest()
            truth=[blank if a is None else src[a[0]][a[1]] for a in mapping[ident]]
            check(out==truth,("decoded pixels",ident))
            renders[ident]=out

def evaluate(end,versions,override):
    hits={}
    for d in meta["deliveries"]:
        key=d["id"]
        when=override.get(key,d["publishAt"])
        if datetime.fromisoformat(when)>=datetime.fromisoformat(meta["policy"]["restrictedBefore"]):
            continue
        rows=mapping[key,versions.get(key,"v1")]
        bad=[i for i,a in enumerate(rows) if a is not None and a[0]=="cam07" and 240<=a[1]<end]
        if bad:
            check(bad==list(range(bad[0],bad[-1]+1)),"Fixture assumes a single span")
            hits[key]=[bad[0],bad[-1]+1]
    return hits

for case in expected["cases"]:
    actual=evaluate(case["endExclusive"],case.get("versions",{}),case.get("publishAt",{}))
    check(actual==case["blockedOutputRanges"],(case["id"],actual))
    if "minimumEditCost" in case:
        acts=meta["repairOptions"]
        plans=[subset for n in range(len(acts)+1) for subset in itertools.combinations(acts,n) if set(actual)<=set().union(*(set(a["targets"]) for a in subset))]
        cost=min(sum(a["cost"] for a in items) for items in plans)
        check(cost==case["minimumEditCost"],(case["id"],cost))
for end in range(241,265):
    hits=evaluate(end,{}, {})
    check(len(hits)==(2 if end<=252 else 3) and ("bumper" in hits)==(end>252),end)
    check(hits["launch"]==[204,204+end-240] and hits["short"]==[60,60+end-240],end)
    check(end<=252 or hits["bumper"]==[24,24+end-252],end)
if opt.media:
    check(renders["launch","v1"]!=renders["launch","v2"],"stale render")
    check(renders["bumper","v1"][24]==src["cam07"][252] and renders["bumper","v2"][24]==src["cam07"][253],"one-frame slip")
print("PASS | %d timelines | %d cases | 24 end boundaries | file hashes" % (len(mapping),len(expected["cases"])))
print("OTIO reader:", "passed" if opt.otio else "not run")
print("FFmpeg decoded frame comparisons:", str(sum(map(len,renders.values())))+" passed" if opt.media else "not run")
