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

## Latest continuation evidence (2027-01-01)

This addendum records the latest local continuation and supersedes older statements in this file about the acceptance database being unavailable, forecasting having no history, or the Android target remaining offline. It does not upgrade the result to a passed 36-step scenario.

### Acceptance database identity and persisted counts

The local acceptance target was checked read-only before further operational API checks. Docker inspect confirmed container `rebuild-graduation-acceptance-4c8861925a57`, image `postgres:17`, running state, loopback publication `127.0.0.1:55435 -> 5432/tcp`, and its dedicated named volume. PostgreSQL reported database `rebuild_graduation_acceptance`, role `rebuild_graduation_app` (not a superuser), PostgreSQL 17, and 16 applied migrations. No production or QA database was queried.

Exact persisted counts from a read-only transaction:

| Record type | Count | Record type | Count |
| --- | ---: | --- | ---: |
| Company | 1 | User | 8 |
| CompanyMember | 8 | Role | 9 |
| RoleAssignment | 15 | Project | 3 |
| Site | 5 | Warehouse | 3 |
| Material | 15 | Supplier | 5 |
| BOQ | 4 | BOQItem | 9 |
| MaterialRequest | 19 | MaterialRequestItem | 19 |
| MaterialDemand | 19 | InventoryStock | 17 |
| MaterialBatch | 16 | SupplierMaterialOffer | 15 |
| SupplierQuotation | 5 | SupplierQuantityCommitment | 5 |
| PurchaseRequest | 1 | PurchaseOrder | 1 |
| PurchaseReceiptLine | 2 | StockMovement | 7 |
| Reservation | 2 | Transfer | 1 |
| TransferItem | 1 | TransferLogistics | 1 |
| TransferLogisticsEvent | 8 | TransferReceipt | 1 |
| DamageReport | 1 | DamageAssessment | 1 |
| MaterialRecovery | 0 | WasteRecord | 1 |
| SustainabilityMetric | 0 | TraceabilityCode | 1 |
| AuditLog | 80 | ApprovalWorkflow | 3 |
| ApprovalRequest | 3 | ApprovalDecision | 2 |
| ApprovalStep | 3 | ApprovalStepInstance | 3 |

After the role-seed safety hardening, the operational preparation seed was run twice against this verified acceptance database with stable results (8 users, 9 roles, 15 active role assignments, 3 workflows). The forecasting fixture inserted 8 synthetic weekly demand records on its first run and reused all 8 on its second run; it created no stock movements.

### Purchase workflow

The existing synthetic Renovation purchase order SYN-ACCEPTANCE-PO-20270101-01 is RECEIVED: 120 m3 of CONC-C30 from synthetic Supplier 3, with 120 m3 recorded received (110 usable, 5 damaged, 5 quarantined). This is persisted state, not a purchase workflow rerun; do not replay it.

### Transfer, inventory and damage state

One synthetic transfer is persisted as `COMPLETED`: 100 kg of `STEEL-REBAR-12`, from the Commercial Building Warehouse to Residential Tower Site 1, assigned to `demo.driver@rebuild.demo`. Its receipt records 90 kg usable, 10 kg damaged, and 0 kg quarantined. The source has 700 kg usable and the destination has 90 kg usable plus 10 kg damaged, conserving the 800 kg batch total. A traceability code exists for destination stock; repeat creation returned the same code, and passport access remained denied to the inventory role while the authorized administrator could read it.

The 10 kg transfer-damage report is `ASSESSED`; the assessment is `RECOVERABLE` but has `reuseCleared=false`. A 10 kg disposal proposal is still `PENDING_APPROVAL` under a `DAMAGE_DISPOSAL` approval request. The inventory maker's attempt to approve its own request returned HTTP 403 and the request remained pending. A project-manager attempt to complete waste returned HTTP 404. No disposal movement or recovery movement was created. Recovery is correctly blocked until technical reuse clearance is documented. Waste completion is also blocked by the domain service until image evidence is attached at the `WASTE_COMPLETION` stage. No synthetic image was substituted for evidence of a physical operation.

The dedicated `DEMO_DAMAGE_APPROVER_TOWER` role has project-only scope `DEMO-TOWER` and permissions `approval.damage_disposal.approve` and `damage.recovery.approve`; it has no company-wide damage-disposal grant. The existing company-scoped `DEMO_APPROVAL_MANAGER` role does not contain `approval.damage_disposal.approve`.

### Forecasting and application evidence

Eight explicitly synthetic weekly demand records support an `ESTIMATED` demand result for Tower `STEEL-REBAR-16` (8 evidence events across 8 weeks). Other materials and consumption/depletion metrics remain `INSUFFICIENT_DATA`. This is demand history only; no prediction accuracy, measured savings, or environmental impact is claimed.

A real Web browser session authenticated as the synthetic project manager at `http://127.0.0.1:5174`; the dashboard showed only its two authorized projects and did not expose Renovation. The Flutter 3.47.1 analysis and 9 widget tests passed in the prior continuation. Android integration on `emulator-5556` passed 3 tests covering driver sign-in/session restoration, assigned shipment read/start, project listing, and inventory/material reads. This did not exercise physical GPS, destination receipt, delivery confirmation, stock synchronization after receipt, or passport updates from a driver session. A separate read-only `flutter devices` diagnostic in the current shell stalled during SDK/ADB initialization and was stopped; it did not invalidate the earlier completed integration run.

Prisma 7.10.1 schema validation and client generation passed; generated client output is ignored. Backend build and lint passed after the seed hardening, and `forecast-fixture-recovery.spec.ts` passed 3 tests. The previous isolated PostgreSQL QA evidence of 77/77 tests and the prior green GitHub Actions run apply to their recorded earlier revisions, not to the current uncommitted changes. No CI run includes the current local diff.

### Acceptance status

The connected 36-step scenario remains **NOT PASSED**. Steps involving an independently approved and evidence-backed waste completion, completed recovery, sustainability history, physical GPS/driver receiving, and end-to-end mobile/Web/database synchronization are not complete as one shared scenario. PR #26 remains Draft; the current local changes are uncommitted and unpushed, and a human review is still required. No merge or release was performed.

Security and account note: All 8 synthetic account logins returned successfully in the latest API check. Two operational-demo passwords had appeared in an earlier local tool output and were rotated; Jana and Sally administrator credentials were unchanged. No password or token is recorded here.

## Latest local operational continuation — 2027-01-01

This evidence supersedes the earlier acceptance-database statements above that waste completion and recovery were absent, and that forecasting had no history. These are synthetic records created through authorized application services on the already verified isolated acceptance database. The synthetic 1×1 PNG files are workflow fixtures, not photographs or proof of real-world work. No physical disposal or repair is asserted.

### Current database identity and counts

Read-only PostgreSQL verification after the workflow and anomaly fixture runs confirmed PostgreSQL 17.12, database `rebuild_graduation_acceptance`, application role `rebuild_graduation_app` (`superuser=false`). No QA, production, or shared database was queried for these counts.

| Record type | Count | Record type | Count |
| --- | ---: | --- | ---: |
| Company | 1 | User | 8 |
| CompanyMember | 8 | Role | 9 |
| Permission | 109 | RolePermission | 192 |
| RoleAssignment | 15 | Project | 3 |
| Site | 5 | Warehouse | 3 |
| Material | 15 | Supplier | 5 |
| BOQ | 4 | BOQItem | 9 |
| MaterialRequest | 20 | MaterialRequestItem | 20 |
| MaterialDemand | 19 | InventoryStock | 17 |
| MaterialBatch | 16 | SupplierMaterialOffer | 15 |
| SupplierQuotation | 5 | SupplierQuantityCommitment | 5 |
| PurchaseRequest | 1 | PurchaseOrder | 1 |
| PurchaseReceiptLine | 2 | StockMovement | 12 |
| Reservation | 2 | Transfer | 1 |
| TransferItem | 1 | TransferLogistics | 1 |
| TransferLogisticsEvent | 8 | TransferReceipt | 1 |
| DamageReport | 2 | DamageAssessment | 2 |
| MaterialRecovery | 1 | WasteRecord | 1 |
| SustainabilityMetric | 0 | TraceabilityCode | 1 |
| AuditLog | 90 | ApprovalWorkflow | 3 |
| ApprovalRequest | 3 | ApprovalDecision | 3 |
| ApprovalStep | 3 | ApprovalStepInstance | 3 |
| DamageEvidence | 3 | DamageEvent | 22 |
| DamageDecisionRun | 1 | | |

Counts are exact persisted table counts from a read-only query. The 20 requests and 19 demands are distinct model counts; no equality is assumed.

### Waste and recovery workflows

- Waste report `efb75475-5d5e-479b-be18-4d7b8eb0b319` / `DMG-8DF743C314FE` concerned a synthetic 10 kg damaged portion of Tower `STEEL-REBAR-12`. The independent Tower-scoped approver approved its disposal request through the application. Inventory completed the application workflow with a new request key and an idempotent retry. Persisted state is waste `COMPLETED`, report `RESOLVED`, and one corresponding disposal movement/event. The record has no actual cost or proceeds. The fixture text states that no physical disposal occurred.
- Recovery report `3d369a16-a823-41c1-80f6-9ab9793ef5ae` concerned a separate synthetic 5 kg portion from remaining usable Tower stock. The application recorded report, inspection, assessment, eligible `REPAIR` option, comparison, proposal, independent maker/checker approval, start, evidence-backed workflow verification, and completion. Inventory reads 90 kg usable, 0 quarantined, and 0 damaged for the checked stock row after the completed workflows. Recovery completion used two paired 5 kg adjustment legs; the reused completion request key did not produce a second completion event. Actual cost remains null; no physical repair or cost is asserted.
- The damage approver has only `damage.read`, `damage.recovery.approve`, and `approval.damage_disposal.approve` on project `DEMO-TOWER`. The proposer and approver are different accounts. A warehouse account without damage completion permission received a hidden 404; the inventory maker's self-approval attempt received 403 and did not change state.

### Forecasting, anomaly, sustainability, and browser evidence

- The guarded forecasting seed was run twice. The second run reused all eight synthetic weekly 2 kg Tower `STEEL-REBAR-16` requests and the one distinct 6 kg final-week pulse; it created no stock movement. The API returned an `ESTIMATED` demand forecast (median 2 kg/week; 8.571 kg projected for 30 days) and classified the pulse as one `HIGH` request-volume spike at 3× the prior weekly median. The nine events span eight observed weeks. This is synthetic holdout evidence, not a model-accuracy claim. Consumption and depletion remain `INSUFFICIENT_DATA` because there are no corresponding issued-material events.
- Sustainability API returned evidence for 5 kg recovery and 10 kg waste. Avoided procurement, surplus diversion, transport emissions, and carbon savings remained `NOT_MEASURABLE` because their required linked operational evidence/factors are absent. The `SustainabilityMetric` table remains empty; no savings or carbon reductions were fabricated.
- A real Edge browser session authenticated as the synthetic project manager and loaded `/projects`; it showed only the manager's two authorized projects. Backend health and the Web root returned HTTP 200. This did not execute the full 36-step workflow through the browser.

### Current acceptance decision

The operational waste/recovery and forecast/anomaly fixtures now have persisted, service-driven API evidence, and the guarded seed reruns were idempotent. The connected 36-step scenario is still **NOT PASSED**: these new operations were not executed as one browser-connected scenario, the full driver delivery/receiving and cross-client synchronization remain unverified on a current Android target, and the dedicated PostgreSQL QA/browser suite was not rerun against this final local diff. Historical PostgreSQL QA results (14 groups, 77 tests plus the separate browser group) do not cover this local diff. GitHub connectivity is currently unavailable, so PR #26 state, current CI, merge, and release cannot be verified or completed.
