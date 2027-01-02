# ReBuild demo data verification

## Authoritative state — 23 December 2026

Target was verified in the preceding database session before forecast writes: container `rebuild-demo` (PostgreSQL 17.12), loopback `127.0.0.1:55432`, database `rebuild_demo`, application role `rebuild`, 16 migrations. This session did not write to PostgreSQL. Its PostgreSQL QA retry stopped at the runner's read-only Docker identity inspection because Docker API access is denied to this execution session.

All fixture records and coordinates are explicitly synthetic. The demo company and administrator accounts were reused. Existing purchase and completed transfer records were preserved.

| Persisted record | Count |
| --- | ---: |
| Companies | 1 |
| Users | 8 |
| Roles | 9 |
| Projects | 3 |
| Sites | 5 |
| Warehouses | 3 |
| Materials | 15 |
| Suppliers | 5 |
| BOQs | 5 |
| Material requests | 20 |
| Material demands | 20 |
| Inventory stocks | 17 |
| Supplier material offers | 15 |
| Supplier quantity commitments | 5 |
| Transfers | 1 |
| Purchase orders | 1 |
| Purchase receipts | 2 |
| Purchase receipt lines | 2 |

The purchase order `SYN-PROJECT-PO-20261223-01` remains `RECEIVED`, with 120 `BLOCK-200` each recorded as 118 usable, 1 damaged, and 1 quarantined. Its linked demand is 118/120 and `PARTIALLY_FULFILLED`. The existing transfer `6deb3305-2a78-46b9-b5a4-23e3ed14ecd8` remains `COMPLETED` (300 kg dispatched; 290 kg usable and 10 kg damaged received). Do not replay either operation.

## Forecast fixture and database role

The fixture `prisma/seed-synthetic-demand-forecast.ts` uses the supported Material Requests service to insert eight synthetic submitted Tower requests, each for 2 kg of `STEEL-REBAR-16`, one per complete UTC week. The first execution inserted 8; a later execution inserted 0 and reused all 8 (`idempotent=true`). There were 0 fixture stock movements. The fixture role is limited to `rebuild_demo`, has no superuser/CREATEDB/CREATEROLE/REPLICATION/BYPASSRLS flags, no schema CREATE, no sequence grants, and no default privileges. Its explicit table/column grants follow the inspected service call chain. PostgreSQL's pre-existing PUBLIC TEMP privilege is inherited; this fixture role was not directly granted TEMP and PUBLIC was not changed.

The real Predictive Analytics API, signed in as the synthetic Project Manager, returned:

- Tower steel requested demand: `ESTIMATED`, 8 samples over 8/8 weeks, median 2 kg/week, 8.571 kg for 30 days.
- Tower steel consumption: `ESTIMATED`, 8 observations. Existing consumption history was not changed by the demand fixture.
- Commercial steel demand: `INSUFFICIENT_DATA`, 0/8 weeks.
- Tower anomaly check: `EVALUATED`, 2 comparable series, 0 anomalies.
- Renovation forecast for that PM: HTTP 404; the PM's project list contained only its two authorized projects.

The estimate is a historical synthetic-data demonstration, not evidence of real consumption, savings, forecast accuracy, or confidence.

## Purchase and transfer verification evidence

Earlier connected application verification read the existing order and used the real React UI to record receipts of 58 usable + 1 damaged + 1 quarantined and then 60 usable. The same request key returned the original receipt without another movement; a new-key 61-unit over-receipt returned HTTP 409; a Tower cross-project receipt returned HTTP 403. Read-only DB verification found two receipt records and four receipt stock movements. No purchase/transfer record was modified by the forecast fixture.

The pre-existing transfer is completed. Its route estimate was produced by local OSRM for the synthetic coordinates using a car profile; truck-specific routing constraints are not verified. This document makes no claim of a new linked-demand transfer in the persistent demo database.

## QA and current-session results

Historical connected PostgreSQL QA completed the 15 allowlisted suites, including browser purchase/transfer acceptance and linked-demand transfer assertions. A later Windows PowerShell run reported by the user passed all 15 PostgreSQL QA groups, including the connected browser workflow. The raw output was not available in this workspace and this agent did not rerun the suite. An earlier attempt in this execution session did not start because `npm.cmd run test:postgres:qa` failed at `docker inspect` with `QA container inspection failed`; that failure preceded any QA test or database write and is superseded by the later user-reported run.

Fresh non-PostgreSQL checks in this session: backend unit 435 passed / 20 skipped; backend E2E 79 passed / 57 skipped; web tests 55 passed; backend and web build/lint passed; Prisma validate and generate passed. Backend and Web `npm audit --audit-level=high` each reported 0 vulnerabilities. The Web audit used the public npm registry with separate empty temporary npm config files and no credentials or private package metadata.

Flutter 3.47.1 / Dart 3.13.1 checks passed with the lockfile enforced: analyze reported no issues, all 8 tests passed, and a debug APK built successfully. The isolated Android AVD was detected as `emulator-5554 offline`, then disappeared from ADB; mobile emulator login and screen acceptance therefore remain unverified. The ignored APK SHA-256 is `336D3F5508B1D645E1539D5C78D45A1FAA1D67EDE1AC42959150D12032C0E4E0`. See `apps/mobile/README.md` for repeatable commands and environment details.

After the earlier worktree review, targeted blocker-fix verification passed: Prisma validate, backend build/lint, 93 focused backend tests (1 skipped), and isolated PostgreSQL groups for supplier intelligence (2 tests), project fulfillment (5 tests), and surplus/shortage transfer-demand (2 tests). The database tests used synthetic records in rollback transactions and the isolated QA database snapshot remained unchanged. No forecast fixture rerun or write was made to `rebuild_demo`; recovery behavior was tested through its isolated classification helper, while prior persisted counts/idempotency evidence remain unchanged.

## Relationships checked

- Company ownership and project/site/warehouse relationships were checked for the synthetic fixture.
- BOQ items link to demands; requests have items and demands; inventory rows link to the company and location; supplier offers link to suppliers/materials; commitments link to offers.
- Purchase order links to Renovation, Supplier 5, `BLOCK-200` (`each`), purchase request, receipts, stock movements and demand.
- Forecast requests/items belong to Tower and its site/material/company; all are submitted, occupy eight distinct weekly buckets and caused no inventory mutation.

## Safe commands

Fixture command (local demo only; it contains identity guards and reads the restricted ignored credentials from `.env.forecast-fixture`):

```powershell
Set-Location 'C:\Users\A\Desktop\ReBuild\.final-graduation-readiness\apps\backend'
$line = Get-Content .env.forecast-fixture | Where-Object { $_.StartsWith('DATABASE_URL=') } | Select-Object -First 1
$env:DATABASE_URL = $line.Substring('DATABASE_URL='.Length)
$preload = Join-Path $env:TEMP 'rebuild-forecast-os-userinfo.cjs'
Set-Content -LiteralPath $preload -Value "const os=require('node:os'); os.userInfo=()=>({username:'local',uid:-1,gid:-1,shell:'',homedir:process.env.USERPROFILE||'C:/'});"
try { node --require $preload --import tsx prisma/seed-synthetic-demand-forecast.ts } finally { Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue; Remove-Item -LiteralPath $preload -Force -ErrorAction SilentlyContinue }
```

Run PostgreSQL QA only when this session can inspect the fixed disposable QA container and verifies its allowlisted database identity:

```powershell
Set-Location 'C:\Users\A\Desktop\ReBuild\.final-graduation-readiness\apps\backend'
npm.cmd run test:postgres:qa
```

## Separate fresh acceptance database — 2027-01-02

This is a separate disposable acceptance target, not `rebuild_demo` and not any QA/shared database. Before writes, Docker inspection and PostgreSQL identity checks confirmed PostgreSQL 17.12 container `rebuild-graduation-acceptance-3b225ebe73f8` (ID `7ce8eb770f21ab22f8499af214fe0e31c633f9dab420b1fdd85d06e049abf268`), publication `127.0.0.1:55436`, database `rebuild_graduation_acceptance`, app role `rebuild_graduation_app` (`superuser=false`), and its dedicated volume. Sixteen migrations were applied.

Persisted post-seed counts were: Company 1; Users 8; CompanyMembers 8; Roles 9; RoleAssignments 15; Projects 3; Sites 5; Warehouses 3; Materials 15; Suppliers 5; BOQs 3; MaterialRequests 19; MaterialDemands 10; InventoryStocks 15; SupplierMaterialOffers 15; SupplierQuantityCommitments 5. Forecast fixture repeat was idempotent: eight weekly request rows reused, one anomaly fixture reused, zero new stock movements. The operational flow added one approved quotation, a transfer canceled before dispatch with no movements, one completed transfer, one receipt, and two movement legs.

The final transfer moved 120 kg of synthetic `STEEL-REBAR-16`: 120 kg outbound and 120 kg inbound, source 680 kg plus destination 120 kg, conserving the 800 kg pre-transfer total. Same-request-key receipt retry returned the existing receipt and did not add a second receipt/movement. The request had no linked MaterialDemand; demand fulfillment was not claimed. Role/project relationship checks found no cross-tenant links.

The PM dashboard and Inventory Manager receipt were verified through the real Web UI. One synthetic supplier quotation was approved by a separate Approval Manager and compared by Procurement Officer. Driver start and two GPS positions were sent through the real API; GPS was simulated, not collected from Android. Sustainability returned `INSUFFICIENT_DATA` for recovery/waste and `NOT_MEASURABLE` for avoided procurement, surplus diversion, transport emissions, and carbon savings. Forecast was `ESTIMATED` on synthetic history; no accuracy, savings, or environmental impact was asserted.

At the end of this run, Docker named-pipe access was denied and the fresh API on port 3002 returned HTTP 500. A separate API on port 3003 connected to the older database on port 55435; it was not used to validate this fresh target. Read-only passport checks and any further writes stopped. Do not treat the older database's traceability state as a result for this target. Complete identity, idempotency and acceptance evidence is in [FULL_36_STEP_E2E_REPORT.md](final-readiness/FULL_36_STEP_E2E_REPORT.md).
