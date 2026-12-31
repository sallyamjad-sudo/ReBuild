# Fresh Database and Seed Report

Date: 2026-12-31
Branch: `feature/final-e2e-stabilization`
Baseline HEAD: `91a1e0c740a70588a3fab3b5bd1a46b19c8528fb`

## Fresh database gate

Fresh-database migration application, seed execution, seed rerun, tenant/account queries, and fresh-database application startup were **BLOCKED** in this execution. The Docker client is installed (29.9.3), but the Docker Engine server named pipes are absent (`dockerDesktopLinuxEngine` and the default `docker_engine` pipe). The Docker Desktop service/process and standard install path were not found by read-only inspection. No local PostgreSQL service, `psql` command, or listener on the known QA/demo/application ports was found.

The session could not inspect the existing `rebuild-demo` container's current state, logs, or volumes. A prior session recorded it exited with status 255; that historic result is not a current inspection. No container was started, stopped, removed, recreated, or reset, and no database writes were performed.

## Historical verified QA evidence

The earlier isolated QA run remains historical: PostgreSQL 17.12, container `rebuild-qa-v2-b148e6acb629`, database `rebuild_qa_v2`, role `rebuild_qa_app` (non-superuser), 16 migrations applied, and 15/15 PostgreSQL QA groups passed (77 database-backed Vitest tests plus the browser workflow). These results do not satisfy the new requirement to apply migrations to a completely empty database or execute all 78 opt-in tests.

## Prisma and seed

Previous Prisma validation and client generation passed on the existing QA environment. The seed implementation and seed unit tests were previously included in the successful backend suite. No seed was executed in this phase because a new isolated database could not be verified. Existing QA/demo accounts and data were not modified. Seed completeness, actual account login, and idempotent persisted counts on a fresh database remain unverified.

## Safe continuation

User action required: start Docker Desktop in the Windows user session and allow this execution environment to access its Docker Engine named pipe. Then independently verify a newly created, uniquely named disposable PostgreSQL container/database, image, loopback mapping, volume, role, and database identity before migrations or writes. Do not target `rebuild_qa_v2`, an existing demo database, or any unidentified database.
## Phase 4 execution addendum — 2027-01-01

A fresh isolated PostgreSQL 17 QA environment was created for this run: container `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port `55433`, role `rebuild_qa_app` (non-superuser, no database/role creation privileges). Sixteen migrations were deployed. The guarded runner checked container/image/state/loopback port/volume, database and role identity, and migration status for each suite database. The existing demo database and previous QA databases were not used for fixtures.

All 14 PostgreSQL Vitest groups passed (77 tests, 0 failures, 0 skips); the connected browser QA group also passed. A test-only wait for the Projects heading fixed the user-switch navigation race. Local OSRM integration passed (1 file, 9 tests) using the preserved local routing dataset. Flutter analyze passed; Flutter widget tests passed (9/9); the Android debug APK built and was exercised on a newly created isolated API 37 emulator. UI acceptance covered login, session restoration, scoped project visibility, inventory, materials, driver empty state, QR lookup, offline lookup error, and logout. The scan input enablement was fixed with a widget regression test.

The end-to-end 36-step scenario is still PARTIAL. Connected browser acceptance does not cover private-document upload/download/cross-project isolation/invalid-file handling or the complete damage → recovery approval → waste lifecycle. The Flutter driver screen had no assigned shipment, so mobile dispatch/receipt was not exercised; the separate browser logistics workflow passed. Physical GPS, external AI, push delivery, and paid routing providers remain unverified integrations. Forecasting correctly remains `INSUFFICIENT_DATA` without valid historical evidence. GitHub Actions have not yet run on this local revision, so no remote CI result is claimed.
## Phase 4 correction — actual environment results

The earlier BLOCKED status above describes the prior Phase 2 attempt and is superseded for Phase 4. A new disposable PostgreSQL 17 QA container was created: `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port 55433, role `rebuild_qa_app` with no superuser, CREATEDB, or CREATEROLE privileges. All 16 migrations were deployed and checked for each suite database. The permission seed ran twice and persisted 109 permissions on each run. The isolated NestJS health endpoint reported a connected database. PostgreSQL QA and connected browser suites passed.

The existing `rebuild-demo` container was independently inspected read-only and is running PostgreSQL 17 on 127.0.0.1:55432. A read-only query verified `current_database()=rebuild_demo` and `current_user=rebuild`. No writes were made to it.

The full graduation demo account/data seed was not run on the new QA database. Synthetic least-privilege mobile QA accounts and fixture data were created in the disposable QA database; UI login and scoped project/inventory/material/traceability checks passed on the temporary API 37 emulator. Do not present this as the seeded graduation demo dataset.
