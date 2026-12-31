# Feature Verification Matrix

Source tree: 51163c94f2bfa4e00a9d2d3f06c19bd79d9dd98e. PASS applies to listed automated evidence and does not imply every manual, device, or external-provider path was exercised.

| # | Feature | Evidence | Status / limit |
| --- | --- | --- | --- |
| 1 | Multi-project and lifecycle | projects.e2e-spec.ts (14 passed); browser project/site and isolation checks | PASS covered APIs; full lifecycle UI not separately recorded |
| 2 | Multi-site inventory | inventory.e2e-spec.ts (10 passed); browser receipts and transfer persistence | PASS tested balances and invalid operations |
| 3 | Surplus, shortage, demand | PostgreSQL group (2 passed); browser assessment and BOQ demand | PASS tested calculations and persistence |
| 4 | Transfer and purchase optimization | transfer/logistics PostgreSQL groups; browser optimization and workflows | PASS tested paths; external routing provider not live-tested |
| 5 | Intelligent material matching | material-matching and confirmation PostgreSQL groups; browser matching | PASS tested paths; no live AI provider call |
| 6 | What-If simulation | browser reports What-If passed; what-if-simulation E2E included in backend run | PASS tested read-only scenarios |
| 7 | BOQ, procurement, private documents | browser BOQ demand and purchase request; project-fulfillment unit coverage | PARTIAL: PDF validation/access unit coverage; no separate live upload/retrieval browser evidence |
| 8 | Reservation and transfer logistics | transfer-logistics PostgreSQL group (7 passed); browser reservation, dispatch, simulated arrival and receipts | PASS simulation; no real GPS or push delivery |
| 9 | Supplier intelligence | supplier-intelligence PostgreSQL group and E2E tests | PASS database/API coverage; no supplier system integration |
| 10 | Analytics and sustainability | project-analytics PostgreSQL group; browser analytics | PASS tested persisted calculations |
| 11 | Dynamic approvals | approvals database group (2 passed), HTTP group (11 passed), browser separate approver and denial | PASS covered transitions and role separation |
| 12 | Damage and waste recovery | damage-waste PostgreSQL group (6 passed), backend unit/E2E | PASS backend coverage; not run as a full browser workflow |
| 13 | Predictive analytics and anomalies | predictive PostgreSQL group; browser forecast checks | PASS tested fixtures; insufficient-history behavior remains intentional |
| 14 | QR/barcode traceability | traceability PostgreSQL group (5 passed); browser valid/invalid lookup | PASS server/manual lookup; mobile camera scanning not implemented |

## Connected browser evidence

The database browser workflow passed purchase receipts (partial/final classifications, replay and excess rejection), transfer matching and fulfillment, approval, driver dispatch, simulated GPS arrival, QR lookup, project/site access, analytics, predictive analytics, BOQ demand, purchase requests, cross-company denial, role denial, logout, and responsive desktop/tablet/mobile checks.

Full physical-device acceptance, camera/GPS hardware, live routing, and external notification delivery are not claimed.

## Phase 2 completion status

The exact missing browser steps are mapped in [FULL_36_STEP_E2E_REPORT.md](FULL_36_STEP_E2E_REPORT.md). The entire 36-step cross-feature scenario was not run. In particular, private document upload/download and browser damage-to-recovery-to-waste remain unverified; feature 14's Web camera scanner is implemented, while Flutter remains manual-entry only. The emulator attempt stayed offline. Existing QA evidence is retained as historical evidence, not promoted to a complete E2E result.
## Phase 4 execution addendum — 2027-01-01

A fresh isolated PostgreSQL 17 QA environment was created for this run: container `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port `55433`, role `rebuild_qa_app` (non-superuser, no database/role creation privileges). Sixteen migrations were deployed. The guarded runner checked container/image/state/loopback port/volume, database and role identity, and migration status for each suite database. The existing demo database and previous QA databases were not used for fixtures.

All 14 PostgreSQL Vitest groups passed (77 tests, 0 failures, 0 skips); the connected browser QA group also passed. A test-only wait for the Projects heading fixed the user-switch navigation race. Local OSRM integration passed (1 file, 9 tests) using the preserved local routing dataset. Flutter analyze passed; Flutter widget tests passed (9/9); the Android debug APK built and was exercised on a newly created isolated API 37 emulator. UI acceptance covered login, session restoration, scoped project visibility, inventory, materials, driver empty state, QR lookup, offline lookup error, and logout. The scan input enablement was fixed with a widget regression test.

The end-to-end 36-step scenario is still PARTIAL. Connected browser acceptance does not cover private-document upload/download/cross-project isolation/invalid-file handling or the complete damage → recovery approval → waste lifecycle. The Flutter driver screen had no assigned shipment, so mobile dispatch/receipt was not exercised; the separate browser logistics workflow passed. Physical GPS, external AI, push delivery, and paid routing providers remain unverified integrations. Forecasting correctly remains `INSUFFICIENT_DATA` without valid historical evidence. GitHub Actions have not yet run on this local revision, so no remote CI result is claimed.
