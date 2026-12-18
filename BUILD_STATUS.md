# CutRecall build status

Updated 18 December 2026 (IST).

## Local build

The redesigned workbench and backend bundles passed `npm run verify:local`. Run `npm run demo` and open [localhost:4173](http://localhost:4173). See the [judge walkthrough](docs/JUDGE.md) for both scenarios.

| Check | Result |
|---|---|
| Strict TypeScript and production bundles | Passed |
| Engine and integration tests | 103 passed, including 35 integration tests using fakes |
| Offline verification | 19 checks passed |
| Media verification | 22 files and 4,454 decoded frames matched |
| Kit verification with OTIO and FFmpeg | 960 decoded frame comparisons passed |
| Playwright in Chromium | 15 passed, including a 390 px viewport and a 320 px issue panel with a simulated Forge bridge |
| Forge manifest schema | Passed |
| Local demo ZIP | Extracted, launched and tested both projects on loopback with no external browser requests |

To recreate the ZIP, run `npm run build` and `python tools/package-demo.py`. Extract `dist/CutRecall-local.zip` and run `python start.py` with Python 3.10 or later. No Node installation is required for the extracted demo.

## Atlassian verification

The existing development installation on kaushiksworkspace-50acae93.atlassian.net is version 2, app ID 763e43cb-5801-41e1-8481-19b42c84bb46. The CLI reported it as up to date on 18 December. The new workbench stays local by request.

Live Jira reads and writes, Teamwork Graph permissions and results, issue-panel behavior, Rovo responses and a separate-site installation remain unverified. The CLI warns that local Node 26 is outside its supported Node 22 and 24 versions. There is no production release or public installation link.
