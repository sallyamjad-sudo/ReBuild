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

Current evidence update (2027-01-01): the connected PostgreSQL browser run passes synthetic BOQ PDF upload/list/download with byte integrity, invalid-file rejection, upload audit, cross-project denial, and no-read-role denial. Browser damage → recovery → waste remains NOT RUN. `apps/mobile` is present; Flutter 3.47.1 enforced-lockfile resolution and analysis passed, as did 9 tests. APK build is blocked because the isolated SDK lacks `windows-x64/vm_isolate_snapshot.bin`; ADB cannot initialize its `.android` directory, so mobile runtime/driver synchronization is NOT RUN. PostgreSQL QA passed 14 groups/77 tests plus browser; OSRM passed 9/9. Remote CI is green only on PR head `49c0743af6996faff9e31e571d85938f23d8e6db`; local uncommitted changes have no CI run. The complete 36-step scenario remains partial and PR #26 stays Draft. Physical GPS, external AI/push, paid routing and supplier integrations are unverified; forecasting remains `INSUFFICIENT_DATA` without valid history.
## Phase 4 correction — actual environment results

The earlier BLOCKED status above describes the prior Phase 2 attempt and is superseded for Phase 4. A new disposable PostgreSQL 17 QA container was created: `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port 55433, role `rebuild_qa_app` with no superuser, CREATEDB, or CREATEROLE privileges. All 16 migrations were deployed and checked for each suite database. The permission seed ran twice and persisted 109 permissions on each run. The isolated NestJS health endpoint reported a connected database. PostgreSQL QA and connected browser suites passed.

The existing `rebuild-demo` container was independently inspected read-only and is running PostgreSQL 17 on 127.0.0.1:55432. A read-only query verified `current_database()=rebuild_demo` and `current_user=rebuild`. No writes were made to it.

The full graduation demo account/data seed was not run on the new QA database. Synthetic least-privilege mobile QA accounts and fixture data were created in the disposable QA database; UI login and scoped project/inventory/material/traceability checks passed on the temporary API 37 emulator. Do not present this as the seeded graduation demo dataset.

## Current execution update — 2027-01-01

The graduation seed was run against a separate disposable PostgreSQL 17 container, `rebuild-graduation-acceptance-1dff05d7bfee`, bound only to `127.0.0.1:55434` and using its own named volume. Read-only inspection verified container ID prefix `e982a3cb5afd`, the exact database `rebuild_graduation_acceptance`, and the bootstrap identity. The app role `rebuild_graduation_app` is not a superuser and has neither `CREATEDB` nor `CREATEROLE`. Sixteen applied migration rows were verified. No writes were made to `rebuild-demo` or either QA container as part of this seed run.

`seed-demo.ts`, `seed-graduation-demo.ts`, and `prepare-operational-demo.ts` completed twice. Read-only persisted counts after the second run were: 1 company; 8 users; 8 roles; 109 permissions; 180 role-permission links; 14 role assignments; 3 projects; 5 sites; 3 warehouses; 15 materials; 5 suppliers; 3 BOQs; 10 material requests; 18 material demands; 15 inventory stocks; 15 supplier offers; 5 supplier quotations; and 5 supplier commitments. The counts remained stable across the repeated seed output.

This is not yet the complete graduation dataset requested for release. The same database had zero rows in StockMovement, Reservation, Transfer, TransferLogistics, TransferReceipt, ApprovalWorkflow, ApprovalRequest, ApprovalDecision, DamageReport, MaterialRecovery, WasteRecord, TraceabilityCode, DocumentRecord, PurchaseRequest, PurchaseOrder, PurchaseReceiptLine, PredictionRun, AnomalyRecord, and SustainabilityMetric. Seeded administrator login against this acceptance database and a single connected 36-step flow were not verified. Keep the acceptance container and its data intact; no reset or cleanup was performed.


## Latest sandbox recheck - 2027-01-01

No seed was rerun in this session because Docker container identity could not be independently verified: the Docker named pipe returned access denied and the guarded QA runner stopped before database identity checks. The previously verified 16-migration acceptance database and repeated seed counts remain unchanged historical evidence. The persisted dataset still lacks the operational transfer, reservation, approval, receipt, damage/recovery/waste, document, forecast and sustainability rows noted above; a complete graduation seed and demo-login verification remain open.
## Final execution recheck — 2027-01-01

The verified dedicated acceptance database is already migrated and seeded; this execution did not create an empty replacement or rerun the seed after the issued purchase order and its receipts existed. The app role confirmed the database and migration count. Current database counts and the distinction between persisted demo records versus QA-browser fixture records are recorded in `DATABASE_VERIFICATION_REPORT.md`. Earlier idempotency runs were stable; do not use a seed rerun as a substitute for a fresh-database verification or as a way to create historical forecast evidence. There are no persisted transfer, damage, recovery, waste, or sufficient forecast-history records in this acceptance database.

## Latest acceptance seed and operational state (2027-01-01)

This update supersedes the earlier statement in this file that the acceptance database had no operational records. It remains true that a migration/seed run against a completely empty database was not performed in this phase. The existing dedicated, non-empty acceptance database was independently verified before operations: PostgreSQL 17 at `127.0.0.1:55435`, database `rebuild_graduation_acceptance`, role `rebuild_graduation_app` (non-superuser), 16 applied migrations.

The guarded operational preparation seed was hardened to fail closed for inactive existing users/memberships/roles, extra permissions, inactive or duplicate role assignments, and unexpected scopes. It then ran twice with stable counts: 8 users, 9 roles, 15 active role assignments, and 3 active workflows. The forecasting fixture has 8 synthetic weekly demand requests and its second run reused those records with no stock movements. One transfer and its receipt, one damage report/assessment, and one pending disposal request are persisted. Disposal completion still requires the service's `WASTE_COMPLETION` image evidence; recovery remains blocked by missing technical reuse clearance. No physical operation, completed recovery, sustainability metric, or measured savings is claimed.

## Latest operational fixture continuation — 2027-01-01

`prepare-operational-demo.ts` was run twice against the verified existing acceptance database. Both runs preserved 8 users, 9 roles, 15 active assignments, and 3 workflows; the new Tower damage approver remains project-scoped and least-privileged. Its read dependency plus recovery/disposal approval permissions are exact. Existing account credentials and administrator accounts were preserved.

`seed-graduation-forecast.ts` was run twice: the first run added the missing anomaly request; the second reused the eight weekly history records and that anomaly request without duplicates. The fixture uses the material-request service for creation/submission, timestamps only the explicitly synthetic fixture as required for deterministic history, records an audit marker, and created zero stock movements. Existing non-fixture records were not reset or truncated. The isolated acceptance target was not a fresh database: a repeatable migration-and-seed run on a new empty database remains unverified.

The waste and recovery workflows were then completed through the authorized application APIs. Their records are synthetic operational workflow fixtures; evidence images are 1×1 placeholders explicitly marked as non-photographic and do not claim real-world disposal or repair. Idempotent completion retries created no duplicate completion events. Current database counts and remaining acceptance gates are in [FULL_36_STEP_E2E_REPORT.md](FULL_36_STEP_E2E_REPORT.md).
