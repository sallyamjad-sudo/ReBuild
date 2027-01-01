# Full 36-Step Cross-Feature E2E Report

Date: 2026-12-31
Branch: `feature/final-e2e-stabilization`
Baseline HEAD: `91a1e0c740a70588a3fab3b5bd1a46b19c8528fb`

This is a step-by-step evidence map, not a claim that the entire 36-step flow passed. The prior isolated PostgreSQL QA browser run passed its connected scenario. A fresh isolated database could not be started in this execution because the Docker Engine named pipe was absent. Database-writing fixtures were not run against the existing QA database.

| Step | Action | Feature | Expected | Actual result | Status / evidence |
| ---: | --- | --- | --- | --- | --- |
| 1 | Authenticate as an authorized administrator | Auth/RBAC | Valid login and grants | Prior browser QA login/workspace checks passed | PASS, prior browser QA |
| 2 | Create or load two projects | Project lifecycle | Two scoped projects | Project and isolation APIs have test coverage; no fresh scenario setup | PARTIAL, backend E2E evidence only |
| 3 | Create multiple sites | Sites | Sites scoped to projects | Site listing and lifecycle API tests passed; not created in one cross-feature run | PARTIAL |
| 4 | Register construction materials | Catalog | Valid catalog rows | Materials API and database coverage; no end-to-end setup in this run | PARTIAL |
| 5 | Populate stock at each site | Inventory | Valid balances and batches | Inventory QA and browser receipt/transfer checks passed previously | PASS, prior QA paths |
| 6 | Create BOQ demand | Procurement/BOQ | Demand linked to project and site | Browser BOQ demand path passed | PASS, prior browser QA |
| 7 | Detect shortage | Demand | Shortage derived from demand and available stock | Browser assessment and database QA passed | PASS, prior QA |
| 8 | Detect surplus | Demand | Transferable surplus identified | Browser surplus/shortage and database QA paths passed | PASS, prior QA |
| 9 | Match materials | Matching | Compatible source candidates | Browser material matching passed | PASS, prior browser QA |
| 10 | Evaluate alternatives | Matching | Alternatives satisfy technical constraints | Matching tests cover compatibility; full alternate choice not separately evidenced in the browser scenario | PARTIAL |
| 11 | Compare transfer and purchase | Optimization | Read-only eligible options | Browser optimization path passed | PASS, prior browser QA |
| 12 | Run What-If simulation | Optimization | Scenario result returned | What-If browser/database path passed | PASS, prior QA |
| 13 | Confirm simulation does not mutate inventory | Optimization | No stock or reservation changes | Read-only scenario tests passed | PASS, prior QA |
| 14 | Select fulfillment option | Fulfillment | Eligible transfer or purchase path | Purchase and transfer workflow paths passed in QA | PASS, prior QA |
| 15 | Submit approval request | Approvals | Pending scoped request | Browser approval path passed | PASS, prior browser QA |
| 16 | Approve or reject as a separate authorized user | RBAC/Approvals | Maker/checker and scope enforced | Separate approver and denied-role checks passed | PASS, prior browser QA |
| 17 | Reserve selected material | Inventory | Reservation reflected in available balance | Browser reservation path passed | PASS, prior browser QA |
| 18 | Process transfer | Logistics | Approved shipment operations | Transfer match/fulfillment paths passed | PASS, prior QA; full newly seeded flow not run |
| 19 | Retrieve QR/barcode and passport history | Traceability | Authorized code and scoped passport | QR lookup passed; full passport history in the same flow was not separately recorded | PARTIAL |
| 20 | Process shipment and GPS updates | Logistics | Supported shipment state | Simulated route/arrival passed; no device GPS | PASS for simulation only |
| 21 | Verify notifications | Notifications | Internal record/read state | Notification behavior has database/API tests; browser delivery was not separately evidenced | PARTIAL; no external delivery |
| 22 | Confirm delivery | Receipt | Receipt classifications and state | Partial/final receipt, replay, and excess rejection passed in browser QA | PASS, prior browser QA |
| 23 | Reconcile source and destination stock | Inventory | Movements and balances conserved | QA receipt and transfer assertions passed; no new fresh DB check | PASS, prior QA |
| 24 | Report damaged material | Damage/Waste | Correct classification and quarantine | Connected browser QA submitted a synthetic damage report with evidence and rejected an excessive quantity | PASS in isolated browser QA |
| 25 | Generate recovery recommendation | Damage/Waste | Recommendation from assessment | Browser QA completed an independent inspection and recovery assessment | PASS in isolated browser QA |
| 26 | Make authorized recovery decision | Damage/Waste/Approvals | Scoped approval and execution | A separate authorized approver completed maker/checker recovery approval; recovery was then verified and completed | PASS in isolated browser QA |
| 27 | Verify waste outcome | Sustainability | Waste/recovery totals consistent | Browser QA completed the waste proposal and completion path, followed by stock reconciliation | PASS in isolated browser QA |
| 28 | Procure remaining shortage from supplier | Procurement | Eligible comparison and purchase workflow | Purchase request/receipt and supplier API/DB paths passed in QA | PASS, prior QA paths |
| 29 | Upload/retrieve private procurement document | Documents | Authorized download; foreign/unauthorized denial | Current browser run uploaded a synthetic PDF through the BOQ UI, listed metadata without bytes/storage key, verified exact download bytes, rejected invalid content, checked audit history, and denied foreign-project and no-read-role access | PASS for this document path |
| 30 | Verify analytics and sustainability | Analytics | Persisted scoped calculations | Browser analytics and database checks passed | PASS, prior QA |
| 31 | Generate prediction with adequate evidence | Forecasting | Reproducible result or correct insufficient-data status | Forecast fixtures and browser forecasting checks passed; no fresh database run | PASS for historical fixture path |
| 32 | Verify anomaly classification | Analytics | Scoped anomaly result | Database/API coverage exists; browser anomaly evidence not separately captured | PARTIAL |
| 33 | Inspect complete material passport timeline | Traceability | Authorized linked source history | Traceability API and QR lookup passed; full end-to-end timeline not recorded | PARTIAL |
| 34 | Verify audit history | Audit | Critical transitions are audited | Failure rollback and audit behavior covered by DB/API tests | PASS for tested backend paths |
| 35 | Verify project and role isolation | Security | Foreign scope denied throughout | Browser cross-company and role-denial checks passed | PASS, prior browser QA |
| 36 | Confirm Flutter reflects same backend state | Mobile | Live login and synchronized data | Flutter 3.47.1 analysis, 9 widget/API tests, and Android debug APK build passed; the emulator remained ADB-offline, so no install or backend synchronization was run | BLOCKED for device runtime |

## Result

The prior connected browser QA is meaningful evidence for the listed paths, but the complete 36-step connected scenario is **not passed**. Fresh PostgreSQL setup, browser coverage for private documents and damage/waste, and mobile synchronization remain open. No fake transactions or database-side bypasses were used.
## Phase 4 execution addendum — 2027-01-01

A fresh isolated PostgreSQL 17 QA environment was created for this run: container `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port `55433`, role `rebuild_qa_app` (non-superuser, no database/role creation privileges). Sixteen migrations were deployed. The guarded runner checked container/image/state/loopback port/volume, database and role identity, and migration status for each suite database. The existing demo database and previous QA databases were not used for fixtures.

All 14 PostgreSQL Vitest groups passed (77 tests, 0 failures, 0 skips); the connected browser QA group also passed. A test-only wait for the Projects heading fixed the user-switch navigation race. Local OSRM integration passed (1 file, 9 tests) using the preserved local routing dataset. Flutter analyze passed; Flutter widget tests passed (9/9); the Android debug APK built and was exercised on a newly created isolated API 37 emulator. UI acceptance covered login, session restoration, scoped project visibility, inventory, materials, driver empty state, QR lookup, offline lookup error, and logout. The scan input enablement was fixed with a widget regression test.

Current evidence update (2027-01-01): the connected PostgreSQL browser run passes synthetic BOQ PDF upload/list/download with byte integrity, invalid-file rejection, upload audit, cross-project denial, and no-read-role denial. Browser damage → recovery → waste remains NOT RUN. `apps/mobile` is present; Flutter 3.47.1 enforced-lockfile resolution and analysis passed, as did 9 tests. APK build is blocked because the isolated SDK lacks `windows-x64/vm_isolate_snapshot.bin`; ADB cannot initialize its `.android` directory, so mobile runtime/driver synchronization is NOT RUN. PostgreSQL QA passed 14 groups/77 tests plus browser; OSRM passed 9/9. Remote CI is green only on PR head `49c0743af6996faff9e31e571d85938f23d8e6db`; local uncommitted changes have no CI run. The complete 36-step scenario remains partial and PR #26 stays Draft. Physical GPS, external AI/push, paid routing and supplier integrations are unverified; forecasting remains `INSUFFICIENT_DATA` without valid history.

## Current session addendum — 2027-01-01

Step 29 now has passing connected browser evidence for the BOQ-linked PDF workflow. Steps 24–27 still lack a browser-executed damage report → technical assessment → maker/checker recovery → waste reconciliation flow; backend damage/waste PostgreSQL HTTP tests passed but are separate evidence. Step 36 remains blocked: `apps/mobile` exists and its 9 widget/API tests pass, but APK build is blocked by the missing Flutter host snapshot, ADB cannot initialize its user directory, and no mobile synchronization scenario ran. The graduation acceptance database seed also lacks operational transfer, damage, waste, document, history and sustainability records. Therefore this is still not a complete 36-step connected run.


## Latest sandbox recheck - 2027-01-01

No connected 36-step flow was executed in this session. The PostgreSQL runner stopped before identity validation because Docker named-pipe access was denied. Steps 24-27 (damage, recovery, waste) and step 36 (Flutter/backend/Web synchronization) therefore remain open; local unit/widget/browser-history evidence does not combine into one scenario. The latest local non-database checks passed as recorded in the final readiness checklist.
## Final execution recheck — 2027-01-01

The latest connected browser suite passed on its isolated QA database. It exercised steps 24–27 through the real UI/API: damage report and quantity validation, independent inspection, maker/checker recovery proposal/approval, recovery verification/completion, waste completion, and stock reconciliation. Purchase receipts, transfer logistics, documents, authorization isolation, QR lookup, and analytics were also exercised. This does not upgrade the report to 36/36: the shared acceptance database has no persisted transfer/damage/waste records, predictive analytics returns `INSUFFICIENT_DATA` because all requested weekly buckets and six valid events are not present, and Flutter/driver mobile synchronization is blocked by the offline emulator. The connected 36-step scenario remains partial.
