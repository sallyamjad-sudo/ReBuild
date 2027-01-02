# Database Verification Report

Date: 2026-12-31
Engine: PostgreSQL 17.12
QA container: rebuild-qa-v2-b148e6acb629
Image: postgres:17
Binding: 127.0.0.1:51994 to container port 5432
Volume: rebuild-qa-v2-b148e6acb629-data
Database: rebuild_qa_v2
Role: rebuild_qa_app, not a superuser

The ignored QA configuration was inspected without printing its password. The repository runner checks container identity, image, running state, loopback port, volume, database URL allowlist, and migration status before each suite.

## Migration and client checks

- Prisma schema validation: PASS, Prisma 7.10.1.
- Prisma Client generation: PASS. An existing read-only schema engine was selected because the shared Prisma cache denied timestamp updates.
- Migration status: PASS; all 16 migrations are applied and the QA database is up to date.
- PostgreSQL QA: 15/15 suites passed.
- No reset, truncation, volume deletion, or production/shared DB access occurred.

## Suite results

Fourteen database-backed Vitest suites passed: 77 tests, zero skipped and zero failed. The fifteenth suite, browser workflow, passed. It used application operations for purchase/receipt and transfer paths, authorization, analytics, forecasting, traceability, and responsive views.

The browser runner does not emit a numeric assertion total. The QA role is not a superuser.

## Limits

This verifies existing migrated QA databases, not migration application against a brand-new empty database. A fresh-database migration test was not run. Demo seed accounts were not recreated or changed. The separate rebuild-demo container is stopped and was not modified; the QA container remained available.

## Phase 2 recheck

The current execution could not reach Docker Engine or any PostgreSQL listener. No container/database identity could be checked, and no migration, seed, seed rerun, QA suite, or application startup was attempted. The previous QA results above remain historical and unchanged. See [FRESH_DATABASE_AND_SEED_REPORT.md](FRESH_DATABASE_AND_SEED_REPORT.md) for the exact session blocker and safe recovery gate.
## Phase 4 execution addendum — 2027-01-01

A fresh isolated PostgreSQL 17 QA environment was created for this run: container `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port `55433`, role `rebuild_qa_app` (non-superuser, no database/role creation privileges). Sixteen migrations were deployed. The guarded runner checked container/image/state/loopback port/volume, database and role identity, and migration status for each suite database. The existing demo database and previous QA databases were not used for fixtures.

All 14 PostgreSQL Vitest groups passed (77 tests, 0 failures, 0 skips); the connected browser QA group also passed. A test-only wait for the Projects heading fixed the user-switch navigation race. Local OSRM integration passed (1 file, 9 tests) using the preserved local routing dataset. Flutter analyze passed; Flutter widget tests passed (9/9); the Android debug APK built and was exercised on a newly created isolated API 37 emulator. UI acceptance covered login, session restoration, scoped project visibility, inventory, materials, driver empty state, QR lookup, offline lookup error, and logout. The scan input enablement was fixed with a widget regression test.

Current evidence update (2027-01-01): the connected PostgreSQL browser run passes synthetic BOQ PDF upload/list/download with byte integrity, invalid-file rejection, upload audit, cross-project denial, and no-read-role denial. Browser damage → recovery → waste remains NOT RUN. `apps/mobile` is present; Flutter 3.47.1 enforced-lockfile resolution and analysis passed, as did 9 tests. APK build is blocked because the isolated SDK lacks `windows-x64/vm_isolate_snapshot.bin`; ADB cannot initialize its `.android` directory, so mobile runtime/driver synchronization is NOT RUN. PostgreSQL QA passed 14 groups/77 tests plus browser; OSRM passed 9/9. Remote CI is green only on PR head `49c0743af6996faff9e31e571d85938f23d8e6db`; local uncommitted changes have no CI run. The complete 36-step scenario remains partial and PR #26 stays Draft. Physical GPS, external AI/push, paid routing and supplier integrations are unverified; forecasting remains `INSUFFICIENT_DATA` without valid history.


## Latest sandbox recheck - 2027-01-01

Prisma 7.10.1 schema validation and client generation passed. A current npm run test:postgres:qa attempt stopped at docker inspect with QA container inspection failed; the Docker CLI separately reported access denied to npipe:////./pipe/docker_engine. The runner stopped before checking database identity or starting suites, and this attempt performed no database writes. TCP reachability on the former local ports is not treated as database identity. The earlier 14-group / 77-test plus browser pass remains the last successful PostgreSQL evidence, not a pass from this recheck.
## Final execution recheck — 2027-01-01

The app-role connection independently verified the isolated acceptance target: PostgreSQL 17.12 in `rebuild-graduation-acceptance-4c8861925a57` (`127.0.0.1:55435`), database `rebuild_graduation_acceptance`, role `rebuild_graduation_app` (non-superuser), and 16 applied migrations. Persisted counts: 1 company, 8 users, 8 roles, 109 permissions, 183 role-permission links, 14 assignments, 3 projects, 5 sites, 3 warehouses, 15 materials, 5 suppliers, 4 BOQs, 10 material requests, 19 demands, 16 inventory stocks, 15 offers, 5 quotations, 5 commitments, 1 purchase request, 1 purchase order, 2 receipt lines, and 4 stock movements. Foreign-key constraints are all validated. This database currently has 0 transfers, 0 damage reports, 0 recoveries, and 0 waste records; forecasting remains `INSUFFICIENT_DATA`.

The current guarded PostgreSQL run passed all 14 database groups (77 tests, 0 failures, 0 skips) and the connected browser group. It used only the separately identified QA container `rebuild-qa-v2-a49ffb3d335b` on port 55433 and its suite databases; acceptance/demo transactions were not used as QA fixtures.

## Latest acceptance target verification (2027-01-01)

This verified non-empty graduation acceptance database supersedes older statements in this report that its container or persisted operational records were unavailable. Read-only Docker inspection confirmed `rebuild-graduation-acceptance-4c8861925a57`, image `postgres:17`, running, loopback port 55435, and the matching dedicated volume. A read-only PostgreSQL transaction confirmed `rebuild_graduation_acceptance`, application role `rebuild_graduation_app` (not superuser), PostgreSQL 17, and 16 applied migrations. No QA or production database was accessed.

After seed safety hardening, `prepare-operational-demo.ts` completed twice with unchanged counts: 8 users, 9 roles, 15 active role assignments, and 3 active workflows. Exact application record counts and the outstanding damage, waste, recovery, sustainability, driver and 36-step limitations are in [FULL_36_STEP_E2E_REPORT.md](FULL_36_STEP_E2E_REPORT.md).

## Latest read-only count verification — 2027-01-01

After the synthetic waste, recovery, and anomaly workflows, an additional read-only connection verified the same isolated target: PostgreSQL 17.12, `rebuild_graduation_acceptance`, role `rebuild_graduation_app`, non-superuser. Exact current counts are documented in [FULL_36_STEP_E2E_REPORT.md](FULL_36_STEP_E2E_REPORT.md). Notable current counts are 20 material requests, 19 material demands, 12 stock movements, 2 damage reports, 1 completed recovery, 1 completed waste record, 90 audit logs, and 0 persisted sustainability metric rows. API sustainability output derives evidence from completed domain records and correctly returns `NOT_MEASURABLE` for unsupported savings/emissions measures. No QA suite was run against this acceptance database.
