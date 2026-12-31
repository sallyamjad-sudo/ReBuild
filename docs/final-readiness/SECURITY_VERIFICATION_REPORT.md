# Security Verification Report

## Verified controls

- PostgreSQL QA used an allowlisted loopback host, exact QA database, expected container/image/volume, and non-superuser application role.
- Backend and PostgreSQL tests covered project/company scoped authorization and maker/checker behavior.
- Browser QA passed cross-company denial, role-based assessment denial, separate approver, invalid/valid login, and logout checks.
- Private PDF validation and document-target isolation have backend unit coverage. A separate live document upload/access browser run was not recorded.
- No credentials or environment-file contents were added to the stabilization branch.
- Android session storage is documented as AES-GCM encrypted with an Android Keystore key. The mobile app does not request camera or location permissions.

## Dependency audit

Initial Web audit found two moderate transitive advisories in minimatch and @isaacs/nonrecursive-glob-match. On the isolated stabilization branch, npm audit fix changed only apps/web/package-lock.json:

- @isaacs/nonrecursive-glob-match: 1.1.9 to 1.1.14
- minimatch: 11.0.21 to 11.0.31

The Web manifest was unchanged. The final standard `npm audit --audit-level=moderate` completed against the configured public npm registry and reported zero vulnerabilities. Web build, lint, and all 55 tests passed after the lockfile update.

## Not verified

No live external AI, push provider, GPS device, camera scanner, physical Android device, or production penetration test was exercised.

## Phase 2 recheck

- `npm audit --audit-level=moderate` completed with zero vulnerabilities.
- Secret-pattern scan over the proposed lockfile and all readiness reports found no matches. No environment files, credentials, generated APK, or local routing data are part of this worktree diff.
- No new authorization or business-logic code was changed. Existing authorization evidence remains the prior local backend/QA evidence; the skipped integration inventory is listed separately, without treating unrun checks as passed.
- The emulator was started in read-only mode for diagnosis. It reported ADB offline and exited; no APK was installed and no virtual disk was wiped. Its log records saving the small `emulator-user.ini` configuration under the existing AVD directory.
## Phase 4 execution addendum — 2027-01-01

A fresh isolated PostgreSQL 17 QA environment was created for this run: container `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port `55433`, role `rebuild_qa_app` (non-superuser, no database/role creation privileges). Sixteen migrations were deployed. The guarded runner checked container/image/state/loopback port/volume, database and role identity, and migration status for each suite database. The existing demo database and previous QA databases were not used for fixtures.

All 14 PostgreSQL Vitest groups passed (77 tests, 0 failures, 0 skips); the connected browser QA group also passed. A test-only wait for the Projects heading fixed the user-switch navigation race. Local OSRM integration passed (1 file, 9 tests) using the preserved local routing dataset. Flutter analyze passed; Flutter widget tests passed (9/9); the Android debug APK built and was exercised on a newly created isolated API 37 emulator. UI acceptance covered login, session restoration, scoped project visibility, inventory, materials, driver empty state, QR lookup, offline lookup error, and logout. The scan input enablement was fixed with a widget regression test.

The end-to-end 36-step scenario is still PARTIAL. Connected browser acceptance does not cover private-document upload/download/cross-project isolation/invalid-file handling or the complete damage → recovery approval → waste lifecycle. The Flutter driver screen had no assigned shipment, so mobile dispatch/receipt was not exercised; the separate browser logistics workflow passed. Physical GPS, external AI, push delivery, and paid routing providers remain unverified integrations. Forecasting correctly remains `INSUFFICIENT_DATA` without valid historical evidence. GitHub Actions have not yet run on this local revision, so no remote CI result is claimed.

Current Phase 4 audit attempt: 
pm.cmd --cache <temporary-cache> audit --audit-level=low --registry=https://registry.npmjs.org failed because this execution session could not reach the npm audit endpoint. The earlier zero-vulnerability result is historical and is not a current audit result.

