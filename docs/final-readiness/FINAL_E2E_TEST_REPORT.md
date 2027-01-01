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

## Current execution update — 2027-01-01

On the local stabilization worktree, Prisma validate and client generation passed, backend build and lint passed, backend unit tests passed (471 passed, 21 skipped), backend HTTP/E2E tests passed (79 passed, 57 skipped), and Web lint/build/tests passed (55 tests). The public Web npm audit reported 0 vulnerabilities. Backend npm audit reported 3 moderate affected dependency nodes and 0 high/critical findings; see the security report. Live local OSRM integration passed 9/9.

The verified isolated QA runner completed its 14 PostgreSQL Vitest groups (77 passed, 0 skipped, 0 failed) and connected browser group. The browser group was then rerun after adding private-document UI checks and passed. Those checks uploaded a synthetic PDF to a BOQ from the browser, listed metadata without exposing content/storage keys, downloaded matching bytes, rejected invalid PDF content, recorded the upload audit event, and denied a foreign-project request and a role without document-read permission. The browser group does not emit a numeric assertion count.

The graduation acceptance database has its 16 migrations and repeatable foundation/operational-account seed counts documented in [FRESH_DATABASE_AND_SEED_REPORT.md](FRESH_DATABASE_AND_SEED_REPORT.md), but its transfer, reservation, approval, purchase, damage, recovery, waste, traceability, forecasting, and sustainability tables were empty at the read-only check. Thus the full graduation seed and a single connected 36-step scenario remain incomplete. Browser damage/recovery/waste lifecycle and Flutter driver dispatch remain unverified.

The current PR worktree includes the Flutter application under `apps/mobile`. An isolated Flutter 3.47.1 SDK resolved dependencies offline with the lockfile enforced; `flutter analyze` reported no issues and `flutter test --no-pub` passed 9 tests. APK build remains blocked: after using isolated Gradle and Android SDK directories and downloading the official Android and Windows Flutter artifacts, Flutter still could not find its required `windows-x64/vm_isolate_snapshot.bin`. ADB could not initialize because this session cannot create its default `\\.android` directory, so no device list or driver runtime was verified. The shared Flutter SDK and its existing Dart processes were left untouched.

PR #26 remains Draft at remote head `49c0743af6996faff9e31e571d85938f23d8e6db`, based on main `91a1e0c740a70588a3fab3b5bd1a46b19c8528fb`. Its five checks passed on that remote head, but the new local seed/browser changes are uncommitted and were not included in those checks. The API showed no reviews; branch protection details returned HTTP 401. Do not mark the PR ready or merge it until the missing acceptance paths are closed, the local changes are reviewed and pushed, exact-head CI passes, and repository approval requirements are confirmed.
## Phase 4 execution addendum — 2027-01-01

A fresh isolated PostgreSQL 17 QA environment was created for this run: container `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port `55433`, role `rebuild_qa_app` (non-superuser, no database/role creation privileges). Sixteen migrations were deployed. The guarded runner checked container/image/state/loopback port/volume, database and role identity, and migration status for each suite database. The existing demo database and previous QA databases were not used for fixtures.

All 14 PostgreSQL Vitest groups passed (77 tests, 0 failures, 0 skips); the connected browser QA group also passed. A test-only wait for the Projects heading fixed the user-switch navigation race. Local OSRM integration passed (1 file, 9 tests) using the preserved local routing dataset. Flutter analyze passed; Flutter widget tests passed (9/9); the Android debug APK built and was exercised on a newly created isolated API 37 emulator. UI acceptance covered login, session restoration, scoped project visibility, inventory, materials, driver empty state, QR lookup, offline lookup error, and logout. The scan input enablement was fixed with a widget regression test.

Current evidence update (2027-01-01): the connected PostgreSQL browser run passes synthetic BOQ PDF upload/list/download with byte integrity, invalid-file rejection, upload audit, cross-project denial, and no-read-role denial. Browser damage → recovery → waste remains NOT RUN. `apps/mobile` is present; Flutter 3.47.1 enforced-lockfile resolution and analysis passed, as did 9 tests. APK build is blocked because the isolated SDK lacks `windows-x64/vm_isolate_snapshot.bin`; ADB cannot initialize its `.android` directory, so mobile runtime/driver synchronization is NOT RUN. PostgreSQL QA passed 14 groups/77 tests plus browser; OSRM passed 9/9. Remote CI is green only on PR head `49c0743af6996faff9e31e571d85938f23d8e6db`; local uncommitted changes have no CI run. The complete 36-step scenario remains partial and PR #26 stays Draft. Physical GPS, external AI/push, paid routing and supplier integrations are unverified; forecasting remains `INSUFFICIENT_DATA` without valid history.


## Latest sandbox recheck - 2027-01-01

Current local non-database results: backend 471 unit tests passed and 21 skipped; HTTP/E2E 79 passed and 57 skipped; backend build/lint passed; Web 55 tests passed with lint/build; Prisma validate/generate passed; seed/database guard tests 26/26 passed; Flutter analysis clean and 9 tests passed. PostgreSQL/browser acceptance did not execute because the guarded runner could not inspect Docker. npm audit and current GitHub/remote checks were blocked by network access. No aggregate of these separate local runs is claimed as the full graduation scenario.
## Final execution recheck — 2027-01-01

Current regression results: backend unit 471 passed / 21 skipped; backend HTTP/E2E 79 passed / 57 skipped; PostgreSQL 14 groups and 77 database tests passed with no skips, plus the connected browser group; Web 55 passed, lint and production build passed; Prisma 7.10.1 validate/generate passed; Flutter 3.47.1 analysis passed, 9 tests passed, and debug APK built. Backend lint/build and the 11 graduation target tests passed. These separate suites are not a claim that the entire 36-step scenario passed in one run.
