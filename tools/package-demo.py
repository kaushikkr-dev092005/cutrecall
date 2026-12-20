"""Pack only the built workbench and its local launcher. No credentials or project state."""
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "static/workbench/build"
DEST = ROOT / "dist/CutRecall-local.zip"

LAUNCHER = '''"""Serve the bundled demo on the loopback interface, without external services."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import webbrowser

site = Path(__file__).resolve().parent / "workbench"
handler = partial(SimpleHTTPRequestHandler, directory=str(site))
with ThreadingHTTPServer(("127.0.0.1", 4187), handler) as server:
    url = "http://127.0.0.1:4187/"
    print("CutRecall is running at", url, "  Press Ctrl+C to stop.", flush=True)
    webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
'''

if not (SITE / "index.html").is_file():
    raise SystemExit("Run npm run build before packaging.")
DEST.parent.mkdir(exist_ok=True)
with ZipFile(DEST, "w", compression=ZIP_DEFLATED) as archive:
    for path in sorted(SITE.rglob("*")):
        if path.is_file() and not path.is_symlink():
            archive.write(path, "workbench/" + path.relative_to(SITE).as_posix())
    archive.writestr("start.py", LAUNCHER)
    archive.writestr("START-HERE.txt", """CutRecall | Local demo

Extract the archive first. Run python start.py with Python 3.10 or later.
Open http://127.0.0.1:4187/ if the browser does not open automatically.
Press Ctrl+C in the terminal to stop the demo.

1. Select Load sample launch. Two deliveries are on hold.
2. Click +1 frame. Compare camera frame 252 with bumper output 24.
3. Open Repair plan. Preview both fixes, then exit the preview.
4. Select Launch film and open Verify & approve.
   Load launch-v2.otio with the old movie. Try approving the stale export.
   Attach launch-v2.mp4, approve, and open Evidence to see the decision.
5. Reload the racing sample. Open Jira & Teamwork Graph and use the
   manual fallback to link LIV-5 to Teaser. Inspect output frames 40–51.
   Select Teaser, then Verify & approve. Load teaser-v2.otio, try the old
   render, then select teaser-v2.mp4. Review the exact match and approve.
   Launch and short keep their own holds.
6. Open Harbour Lights and try Generational Recall.

All saved projects stay in the browser. Jira, Teamwork Graph and Rovo are
disconnected. The project illustrations are separate from the numbered
calibration footage. No media is uploaded or published.
""")
    for name in ("@fontsource-variable/geist", "@fontsource-variable/geist-mono", "lucide-react", "react", "react-dom"):
        for base in (ROOT / "static/workbench/node_modules", ROOT / "node_modules"):
            source = base / name / "LICENSE"
            if source.is_file():
                archive.write(source, "licenses/" + name.split("/")[-1] + ".txt")
                break
print(DEST)
