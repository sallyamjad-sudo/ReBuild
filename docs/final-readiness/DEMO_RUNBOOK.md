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

Current evidence update (2027-01-01): the connected PostgreSQL browser run passes synthetic BOQ PDF upload/list/download with byte integrity, invalid-file rejection, upload audit, cross-project denial, and no-read-role denial. Browser damage → recovery → waste remains NOT RUN. `apps/mobile` is present; Flutter 3.47.1 enforced-lockfile resolution and analysis passed, as did 9 tests. APK build is blocked because the isolated SDK lacks `windows-x64/vm_isolate_snapshot.bin`; ADB cannot initialize its `.android` directory, so mobile runtime/driver synchronization is NOT RUN. PostgreSQL QA passed 14 groups/77 tests plus browser; OSRM passed 9/9. Remote CI is green only on PR head `49c0743af6996faff9e31e571d85938f23d8e6db`; local uncommitted changes have no CI run. The complete 36-step scenario remains partial and PR #26 stays Draft. Physical GPS, external AI/push, paid routing and supplier integrations are unverified; forecasting remains `INSUFFICIENT_DATA` without valid history.
## Final execution recheck — 2027-01-01

The live local Web UI at `http://127.0.0.1:5173/` accepted all eight synthetic demo accounts and retained sessions after reload. API project scopes were verified: the project manager sees Commercial and Tower, procurement sees Renovation only, the approval manager sees all three, inventory and warehouse roles see all three, and the driver opens its driver dashboard. Invalid credentials returned 401. The local password configuration remains ignored and is not documented here.

The existing synthetic Renovation purchase order `SYN-ACCEPTANCE-PO-20270101-01` is already fully received: 120 m³ ordered, 120 m³ received in two receipts, 110 m³ usable, 5 m³ damaged, and 5 m³ quarantined. Do not create a duplicate order or replay a new receipt. The demo database does not currently contain a transfer, damage report, recovery, or waste record; use the connected QA browser workflow as acceptance evidence, not as persisted demo data.
