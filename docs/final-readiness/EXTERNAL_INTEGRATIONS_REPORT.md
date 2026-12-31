# External Integrations Report

Date: 2026-12-31  
Scope: routing, GPS, AI-assisted matching, and notifications

| Integration | Actual implementation/evidence | Result and limit |
| --- | --- | --- |
| Routing | Configurable backend routing provider; unit tests cover invalid coordinates/profile, network failure, configured timeout, route geometry, and out-of-coverage snapping. One opt-in local OSRM test is gated by `RUN_LOCAL_OSRM_INTEGRATION=1`. | Local OSRM integration not run in this session. No live paid provider or external route service acceptance. Previous QA tested simulated route optimization/arrival. |
| GPS | Backend supports authorized location updates and logistics state; Flutter driver UI does not send device GPS. | Simulated coordinates only in previous QA. No emulator location or physical GPS acceptance. |
| AI/material matching | Material matching has deterministic compatibility logic and optional semantic provider code. Unit tests cover inference failure fallback and controlled embedding comparison; existing DB/browser QA exercised matching fixtures. | Live model/provider credentials and live response behavior not tested. Deterministic fixture behavior only is evidenced. |
| Notifications | Backend stores scoped in-app notifications and has Web Push subscription/ownership logic. Unit tests cover invalid provider endpoints and provider-failure isolation; DB/HTTP QA covers records and ownership. | Internal records are covered by backend/DB evidence. No external push provider delivery acceptance. |

The current sandbox reports network sockets disallowed for Flutter's doctor checks; public dependency downloads required elevated access in the preceding build. No external service credentials were inspected or used, and no paid request was made.

The preserved `.local-demo-routing/` directory contains a small Riyadh OSM extract and prepared OSRM MLD files. No `osrm-routed` executable/service was found, and no listener was present on the test endpoint port 15006. The opt-in local OSRM test could not be run because the Docker Engine was unavailable; the routing data was not modified.

No claims are made about production reliability, physical GPS, live AI output, real push delivery, or live provider timeout behavior beyond existing unit tests.
## Phase 4 execution addendum — 2027-01-01

A fresh isolated PostgreSQL 17 QA environment was created for this run: container `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port `55433`, role `rebuild_qa_app` (non-superuser, no database/role creation privileges). Sixteen migrations were deployed. The guarded runner checked container/image/state/loopback port/volume, database and role identity, and migration status for each suite database. The existing demo database and previous QA databases were not used for fixtures.

All 14 PostgreSQL Vitest groups passed (77 tests, 0 failures, 0 skips); the connected browser QA group also passed. A test-only wait for the Projects heading fixed the user-switch navigation race. Local OSRM integration passed (1 file, 9 tests) using the preserved local routing dataset. Flutter analyze passed; Flutter widget tests passed (9/9); the Android debug APK built and was exercised on a newly created isolated API 37 emulator. UI acceptance covered login, session restoration, scoped project visibility, inventory, materials, driver empty state, QR lookup, offline lookup error, and logout. The scan input enablement was fixed with a widget regression test.

The end-to-end 36-step scenario is still PARTIAL. Connected browser acceptance does not cover private-document upload/download/cross-project isolation/invalid-file handling or the complete damage → recovery approval → waste lifecycle. The Flutter driver screen had no assigned shipment, so mobile dispatch/receipt was not exercised; the separate browser logistics workflow passed. Physical GPS, external AI, push delivery, and paid routing providers remain unverified integrations. Forecasting correctly remains `INSUFFICIENT_DATA` without valid historical evidence. GitHub Actions have not yet run on this local revision, so no remote CI result is claimed.
