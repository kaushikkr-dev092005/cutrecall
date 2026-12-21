"""Reads every file written by tools/export-samples-otio.mts with the official OpenTimelineIO library."""
import glob, sys, opentimelineio as otio
if not glob.glob('tmp/otio/*.otio'):
    sys.exit('no exported files in tmp/otio; run node tools/export-samples-otio.mts first')
for p in sorted(glob.glob('tmp/otio/*.otio')):
    t = otio.adapters.read_from_file(p)
    clips = list(t.find_clips())
    print(f"{p.replace(chr(92), '/').split('/')[-1]:36s} duration {t.duration().to_frames():>4} at {t.duration().rate:.3f}  clips {len(clips):>2}  transitions {len(list(t.find_children(descended_from_type=otio.schema.Transition)))}  stacks {len(list(t.find_children(descended_from_type=otio.schema.Stack)))}")
print('OTIO', otio.__version__, 'read', len(glob.glob('tmp/otio/*.otio')), 'exported files')
