# ReBuild Final E2E Test Report

Date: 2026-12-31  
Branch: feature/final-e2e-stabilization  
Base commit: 91a1e0c740a70588a3fab3b5bd1a46b19c8528fb  
Source tree: 51163c94f2bfa4e00a9d2d3f06c19bd79d9dd98e

## Result

The verified main source tree passed backend, web, and isolated PostgreSQL QA checks. This local stabilization branch contains a Web dependency lockfile security fix and these verification reports; no application source or schema was changed. Flutter 3.47.1 was installed in an isolated temporary SDK after checking the official archive SHA-256. The shared Flutter 3.50.0 SDK was left unchanged.

## Executed checks

| Check | Status | Evidence |
| --- | --- | --- |
| Backend npm ci | PASS | 516 packages |
| Prisma validate/generate | PASS | Prisma 7.10.1; generated client using existing read-only engine override |
| Prisma migration status | PASS | 16 migrations; QA database up to date |
| Backend build/lint | PASS | Both exit 0 |
| Backend unit | PASS | 65 files passed, 7 skipped; 460 passed, 21 skipped |
| Backend HTTP/E2E | PASS | 10 files passed, 7 skipped; 79 passed, 57 skipped |
| PostgreSQL QA | PASS | 15/15 suites; 77 Vitest cases plus browser workflow |
| Web npm ci/build/lint | PASS | 166 packages; production build and lint exit 0 |
| Web tests | PASS | 55 passed, 0 failed, 0 skipped |
| Web dependency audit | PASS | `npm audit --audit-level=moderate`; 0 vulnerabilities |
| Flutter dependency resolution | PASS | Flutter 3.47.1; `pub get --enforce-lockfile` passed |
| Flutter analyze | PASS | Flutter 3.47.1; no issues found |
| Flutter tests | PASS | 8 passed |
| Android debug APK | PASS | `BUILD SUCCESSFUL`; `apps/mobile/build/app/outputs/flutter-apk/app-debug.apk` |
| Flutter emulator acceptance | BLOCKED | Existing read-only AVD launch remained ADB offline; no APK install or app workflow |
| GitHub Actions on latest main | NOT RUN | GitHub API reported zero workflow runs for latest main |

## Phase 2 recheck (2026-12-31)

- Backend unit was rerun: 460 passed, 21 skipped, 0 failed. Backend HTTP/E2E was rerun: 79 passed, 57 skipped, 0 failed. All 78 skips were enumerated in [SKIPPED_TESTS_ANALYSIS.md](SKIPPED_TESTS_ANALYSIS.md). Seventy-seven require the opt-in isolated PostgreSQL integration environment; one requires local OSRM. Docker Engine was unavailable in this execution, so those exact tests were not enabled against the existing QA database.
- Public GitHub Actions API reports successful workflow runs on `cc9b14b6ac84d3a62f83ab0c372ddf6327f64fc5` and `386f9da9529314785b9baabc4756fc53e229a9dc`. The current `main` SHA `91a1e0c740a70588a3fab3b5bd1a46b19c8528fb` has no run because the workflow only triggers on pull requests. The current local stabilization diff is not pushed and has no remote CI result.
- An existing Android 37 AVD was found, but read-only launch reported the device offline and did not reach ADB-ready state. No APK was installed. See [MOBILE_ACCEPTANCE_REPORT.md](MOBILE_ACCEPTANCE_REPORT.md).
- Fresh-database migration, seed, login, private-document browser acceptance, damage/waste browser acceptance, and the complete 36-step scenario remain unverified. Docker's default and Desktop Engine named pipes are absent from this session.
- The local workflow now includes a `push` trigger for `main`; it has not been pushed or run. PostgreSQL and HTTP/E2E jobs are still absent from CI.

PostgreSQL QA emitted pg deprecation warnings and expected injected audit-failure logs; no suite failed. The browser script reports its workflow success but does not emit a numeric assertion count.

## E2E limits

The browser scenario is a connected business workflow, not proof that every requested step was exercised. Live GPS hardware, camera scanning, external push delivery, external AI availability, and physical-device behavior were not verified. Mobile supports manual traceability lookup; camera scanning is not implemented.

No screenshots or browser traces are committed. Local traces can contain session data.
## Phase 4 execution addendum — 2027-01-01

A fresh isolated PostgreSQL 17 QA environment was created for this run: container `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port `55433`, role `rebuild_qa_app` (non-superuser, no database/role creation privileges). Sixteen migrations were deployed. The guarded runner checked container/image/state/loopback port/volume, database and role identity, and migration status for each suite database. The existing demo database and previous QA databases were not used for fixtures.

All 14 PostgreSQL Vitest groups passed (77 tests, 0 failures, 0 skips); the connected browser QA group also passed. A test-only wait for the Projects heading fixed the user-switch navigation race. Local OSRM integration passed (1 file, 9 tests) using the preserved local routing dataset. Flutter analyze passed; Flutter widget tests passed (9/9); the Android debug APK built and was exercised on a newly created isolated API 37 emulator. UI acceptance covered login, session restoration, scoped project visibility, inventory, materials, driver empty state, QR lookup, offline lookup error, and logout. The scan input enablement was fixed with a widget regression test.

The end-to-end 36-step scenario is still PARTIAL. Connected browser acceptance does not cover private-document upload/download/cross-project isolation/invalid-file handling or the complete damage → recovery approval → waste lifecycle. The Flutter driver screen had no assigned shipment, so mobile dispatch/receipt was not exercised; the separate browser logistics workflow passed. Physical GPS, external AI, push delivery, and paid routing providers remain unverified integrations. Forecasting correctly remains `INSUFFICIENT_DATA` without valid historical evidence. GitHub Actions have not yet run on this local revision, so no remote CI result is claimed.
