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

The end-to-end 36-step scenario is still PARTIAL. Connected browser acceptance does not cover private-document upload/download/cross-project isolation/invalid-file handling or the complete damage → recovery approval → waste lifecycle. The Flutter driver screen had no assigned shipment, so mobile dispatch/receipt was not exercised; the separate browser logistics workflow passed. Physical GPS, external AI, push delivery, and paid routing providers remain unverified integrations. Forecasting correctly remains `INSUFFICIENT_DATA` without valid historical evidence. GitHub Actions have not yet run on this local revision, so no remote CI result is claimed.
