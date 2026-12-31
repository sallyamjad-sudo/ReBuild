# ReBuild Graduation Demo Runbook

## Before starting

Use only the disposable local demo database and synthetic accounts in ignored local configuration. Never paste environment-file contents into source control, screenshots, reports, or chat. Verify the database/container identity before writes.

## Suggested scenario

1. Sign in with a synthetic role account.
2. Review project/site access and project-scoped inventory.
3. Open the BOQ and generated material demand.
4. Review shortage/surplus assessment and material-match explanation.
5. Compare supported transfer and purchase choices; run a read-only What-If scenario.
6. Submit an operation and demonstrate maker/checker approval with a separate authorized account.
7. Show transfer assignment and the driver's supported trip action.
8. Demonstrate classified purchase receipt and resulting stock/demand updates when the demo fixture is configured.
9. Show analytics, forecast evidence labels, notifications, and manual QR/barcode passport lookup.

Do not present estimated savings or forecasts as guarantees. Mobile driver UI does not report real GPS arrival; browser QA uses simulated route/location data.

## Acceptance limits

- Connected browser QA passed purchase, receipts, transfer, approvals, traceability, analytics and related authorization checks.
- Camera scanning is not implemented; manual identifier lookup is supported.
- A temporary API 37 emulator verified login, secure session restoration, scoped project, inventory, material, manual QR lookup, network error handling, and logout. Mobile dispatch/receipt was not exercised because the synthetic driver had no assigned shipment. Physical GPS hardware and external push delivery remain unverified.
- Commercial forecast remains INSUFFICIENT_DATA until supported history exists.
- Current read-only verification shows `rebuild-demo` running PostgreSQL 17 at 127.0.0.1:55432 with database `rebuild_demo`; the local socket identity query reported user `rebuild`. No writes were made to it.
- The full graduation demo seed was not run in the new QA database. A permission seed and synthetic mobile QA fixture were used there; this does not replace the persisted graduation demo dataset. See [FRESH_DATABASE_AND_SEED_REPORT.md](FRESH_DATABASE_AND_SEED_REPORT.md).

## Phase 2 preflight before any database write

```powershell
docker version
docker ps --all --no-trunc --filter "name=rebuild-demo"
```

If these commands cannot report a running Engine, stop before migrations or seed writes. Inspect the existing container and its volume read-only first; do not remove, recreate, or reset it. Use a newly named disposable database only after independently verifying its identity and role. The prior `rebuild_qa_v2` database is not a target for fixture-writing integration tests.

During Phase 3 the local Docker client could not open either the Desktop Engine pipe or the default Engine pipe, and no Docker Desktop process/service was visible. Old Docker Desktop host logs contain November cache-access errors, but they do not establish why `rebuild-demo` exited with 255. Current container logs and volume identity could not be read.

See ENVIRONMENT_SETUP.md for safe startup and QA commands.
## Phase 4 execution addendum — 2027-01-01

A fresh isolated PostgreSQL 17 QA environment was created for this run: container `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port `55433`, role `rebuild_qa_app` (non-superuser, no database/role creation privileges). Sixteen migrations were deployed. The guarded runner checked container/image/state/loopback port/volume, database and role identity, and migration status for each suite database. The existing demo database and previous QA databases were not used for fixtures.

All 14 PostgreSQL Vitest groups passed (77 tests, 0 failures, 0 skips); the connected browser QA group also passed. A test-only wait for the Projects heading fixed the user-switch navigation race. Local OSRM integration passed (1 file, 9 tests) using the preserved local routing dataset. Flutter analyze passed; Flutter widget tests passed (9/9); the Android debug APK built and was exercised on a newly created isolated API 37 emulator. UI acceptance covered login, session restoration, scoped project visibility, inventory, materials, driver empty state, QR lookup, offline lookup error, and logout. The scan input enablement was fixed with a widget regression test.

The end-to-end 36-step scenario is still PARTIAL. Connected browser acceptance does not cover private-document upload/download/cross-project isolation/invalid-file handling or the complete damage → recovery approval → waste lifecycle. The Flutter driver screen had no assigned shipment, so mobile dispatch/receipt was not exercised; the separate browser logistics workflow passed. Physical GPS, external AI, push delivery, and paid routing providers remain unverified integrations. Forecasting correctly remains `INSUFFICIENT_DATA` without valid historical evidence. GitHub Actions have not yet run on this local revision, so no remote CI result is claimed.
