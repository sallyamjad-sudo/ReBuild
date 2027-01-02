# Feature Verification Matrix

Source tree: 51163c94f2bfa4e00a9d2d3f06c19bd79d9dd98e. PASS applies to listed automated evidence and does not imply every manual, device, or external-provider path was exercised.

| # | Feature | Evidence | Status / limit |
| --- | --- | --- | --- |
| 1 | Multi-project and lifecycle | projects.e2e-spec.ts (14 passed); browser project/site and isolation checks | PASS covered APIs; full lifecycle UI not separately recorded |
| 2 | Multi-site inventory | inventory.e2e-spec.ts (10 passed); browser receipts and transfer persistence | PASS tested balances and invalid operations |
| 3 | Surplus, shortage, demand | PostgreSQL group (2 passed); browser assessment and BOQ demand | PASS tested calculations and persistence |
| 4 | Transfer and purchase optimization | transfer/logistics PostgreSQL groups; browser optimization and workflows; local OSRM integration (9/9) | PASS tested local OSRM and simulated workflows; physical routing integrations remain unverified |
| 5 | Intelligent material matching | material-matching and confirmation PostgreSQL groups; browser matching | PASS tested paths; no live AI provider call |
| 6 | What-If simulation | browser reports What-If passed; what-if-simulation E2E included in backend run | PASS tested read-only scenarios |
| 7 | BOQ, procurement, private documents | browser BOQ demand, purchase request and order; synthetic PDF upload, metadata listing, exact-byte download, invalid-file, audit and scope-denial checks | PASS for these browser paths; supplier-quotation/PO document variants and document revision workflow were not separately exercised |
| 8 | Reservation and transfer logistics | transfer-logistics PostgreSQL group (7 passed); browser reservation, dispatch, simulated arrival and receipts | PASS simulation; no real GPS or push delivery |
| 9 | Supplier intelligence | supplier-intelligence PostgreSQL group and E2E tests | PASS database/API coverage; no supplier system integration |
| 10 | Analytics and sustainability | project-analytics PostgreSQL group; browser analytics | PASS tested persisted calculations |
| 11 | Dynamic approvals | approvals database group (2 passed), HTTP group (11 passed), browser separate approver and denial | PASS covered transitions and role separation |
| 12 | Damage and waste recovery | damage-waste PostgreSQL group (6 passed), backend unit/E2E, and connected browser report → inspection → maker/checker recovery → waste completion | PASS for tested browser paths; broader sustainability history is not seeded in the graduation acceptance DB |
| 13 | Predictive analytics and anomalies | predictive PostgreSQL group; browser forecast checks | PASS tested fixtures; insufficient-history behavior remains intentional |
| 14 | QR/barcode traceability | traceability PostgreSQL group (5 passed); browser valid/invalid lookup | PASS server/manual lookup; mobile camera scanning not implemented |

## Connected browser evidence

The database browser workflow passed purchase receipts (partial/final classifications, replay and excess rejection), transfer matching and fulfillment, approval, driver dispatch, simulated GPS arrival, QR lookup, project/site access, analytics, predictive analytics, BOQ demand, purchase requests, damage reporting, independent inspection, maker/checker recovery approval, recovery verification/completion, waste completion, stock reconciliation, cross-company denial, role denial, logout, and responsive desktop/tablet/mobile checks.

Full physical-device acceptance, camera/GPS hardware, live routing, and external notification delivery are not claimed.

## Phase 2 completion status

The exact remaining gaps are mapped in [FULL_36_STEP_E2E_REPORT.md](FULL_36_STEP_E2E_REPORT.md). The entire 36-step cross-feature scenario was not run. Steps 24–27 and the synthetic BOQ PDF path in step 29 now have connected-browser evidence. Feature 14's Web camera scanner is implemented, while Flutter remains manual-entry only. The emulator remained ADB-offline, so mobile synchronization is unverified. Existing QA evidence is not promoted to a complete 36-step E2E result.
## Phase 4 execution addendum — 2027-01-01

A fresh isolated PostgreSQL 17 QA environment was created for this run: container `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port `55433`, role `rebuild_qa_app` (non-superuser, no database/role creation privileges). Sixteen migrations were deployed. The guarded runner checked container/image/state/loopback port/volume, database and role identity, and migration status for each suite database. The existing demo database and previous QA databases were not used for fixtures.

All 14 PostgreSQL Vitest groups passed (77 tests, 0 failures, 0 skips); the connected browser QA group also passed. A test-only wait for the Projects heading fixed the user-switch navigation race. Local OSRM integration passed (1 file, 9 tests) using the preserved local routing dataset. Flutter analyze passed; Flutter widget tests passed (9/9); the Android debug APK built and was exercised on a newly created isolated API 37 emulator. UI acceptance covered login, session restoration, scoped project visibility, inventory, materials, driver empty state, QR lookup, offline lookup error, and logout. The scan input enablement was fixed with a widget regression test.

Current evidence update (2027-01-01): the connected PostgreSQL browser run passes synthetic BOQ PDF upload/list/download with byte integrity, invalid-file rejection, upload audit, cross-project denial, and no-read-role denial. Browser damage → recovery → waste remains NOT RUN. `apps/mobile` is present; Flutter 3.47.1 enforced-lockfile resolution and analysis passed, as did 9 tests. APK build is blocked because the isolated SDK lacks `windows-x64/vm_isolate_snapshot.bin`; ADB cannot initialize its `.android` directory, so mobile runtime/driver synchronization is NOT RUN. PostgreSQL QA passed 14 groups/77 tests plus browser; OSRM passed 9/9. Remote CI is green only on PR head `49c0743af6996faff9e31e571d85938f23d8e6db`; local uncommitted changes have no CI run. The complete 36-step scenario remains partial and PR #26 stays Draft. Physical GPS, external AI/push, paid routing and supplier integrations are unverified; forecasting remains `INSUFFICIENT_DATA` without valid history.
## Final execution recheck — 2027-01-01

Current connected-browser evidence includes private PDF upload/download integrity and rejection/isolation checks, purchase receipt replay and excess rejection, transfer/driver flow with simulated GPS, and the damage → independent inspection → maker/checker recovery approval → recovery verification/completion → waste completion flow. The full 14-feature matrix remains partial where the 36-step shared scenario, sufficient forecasting evidence, or Flutter device runtime is required. Browser QA fixture records live in its dedicated QA suite database, not the graduation acceptance database.

## Latest continuation evidence (2027-01-01)

This update supersedes the earlier current-session note that the Android emulator was unavailable and forecasting had no valid demand evidence. It does not claim complete mobile acceptance or a complete 36-step run.

| Feature area | Latest result | Evidence and limit |
| --- | --- | --- |
| Transfer and inventory | Partial pass | One synthetic 100 kg `STEEL-REBAR-12` transfer completed from Commercial Building Warehouse to Residential Tower Site 1: 90 kg usable, 10 kg damaged, 0 kg quarantined. Source/destination quantities conserve the 800 kg batch. |
| Damage and waste | Partial; workflow open | The 10 kg damage report is assessed; its disposal request is pending. Maker self-approval was denied (403), and a project manager could not complete waste (404). Recovery remains blocked by `reuseCleared=false`; waste completion requires real stage evidence through the supported image endpoint. No disposal/recovery movement is claimed. |
| Forecasting | Demand estimate available | The idempotent fixture supplies 8 synthetic weekly demand events for Tower `STEEL-REBAR-16`; the API returns `ESTIMATED` for that demand series. Other demand/consumption/depletion outputs preserve `INSUFFICIENT_DATA`. No savings or prediction-accuracy claim is made. |
| Mobile | Driver read/start acceptance only | Flutter analysis passed and 9 widget tests passed. Android integration on `emulator-5556` passed 3 tests for authentication/session restoration, assigned shipment list/start, and project/inventory/material reads. Physical GPS, delivery/receipt, and post-receipt synchronization are not accepted. |
| Authorization | Verified for tested attempts | The Tower damage approver permission is project-scoped; the company's general approval role has no damage-disposal approval grant. The request maker received 403 on self-approval; the unrelated project manager received 404 on waste completion. |

The latest read-only acceptance database check confirmed PostgreSQL 17, `rebuild_graduation_acceptance` on `127.0.0.1:55435`, non-superuser application role, 16 migrations, and persisted synthetic counts recorded in [FULL_36_STEP_E2E_REPORT.md](FULL_36_STEP_E2E_REPORT.md). The complete 36-step connected scenario remains **NOT PASSED**. Previous PostgreSQL QA and GitHub CI results belong to earlier revisions; the current working diff has no CI result.

All 8 synthetic account logins returned successfully in the latest API check. Two operational-demo passwords had appeared in an earlier local tool output and were rotated; Jana and Sally administrator credentials were unchanged. No password or token is recorded here.

## Latest operational API continuation — 2027-01-01

This update supersedes the prior paragraph above that marked disposal and recovery open. Both synthetic workflows are now completed through authorized application APIs; their workflow images are non-photographic placeholders and do not represent physical work. Recovery was proposed by the inventory user and independently approved by the Tower-scoped approver. The exact permitted role codes and persisted records are documented in [FULL_36_STEP_E2E_REPORT.md](FULL_36_STEP_E2E_REPORT.md).

Eight weekly synthetic demand events and one final-week pulse produce an `ESTIMATED` Tower demand forecast and one `HIGH` request-volume spike. No prediction-accuracy claim is made. Consumption/depletion and unsupported sustainability outcomes remain `INSUFFICIENT_DATA` / `NOT_MEASURABLE`. The added operational API evidence is not a connected browser 36-step pass; Android driver receipt and cross-client synchronization are still unverified.
