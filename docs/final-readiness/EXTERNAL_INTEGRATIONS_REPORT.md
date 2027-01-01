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

Current evidence update (2027-01-01): the connected PostgreSQL browser run passes synthetic BOQ PDF upload/list/download with byte integrity, invalid-file rejection, upload audit, cross-project denial, and no-read-role denial. Browser damage → recovery → waste remains NOT RUN. `apps/mobile` is present; Flutter 3.47.1 enforced-lockfile resolution and analysis passed, as did 9 tests. APK build is blocked because the isolated SDK lacks `windows-x64/vm_isolate_snapshot.bin`; ADB cannot initialize its `.android` directory, so mobile runtime/driver synchronization is NOT RUN. PostgreSQL QA passed 14 groups/77 tests plus browser; OSRM passed 9/9. Remote CI is green only on PR head `49c0743af6996faff9e31e571d85938f23d8e6db`; local uncommitted changes have no CI run. The complete 36-step scenario remains partial and PR #26 stays Draft. Physical GPS, external AI/push, paid routing and supplier integrations are unverified; forecasting remains `INSUFFICIENT_DATA` without valid history.
## Final execution recheck — 2027-01-01

The local OSRM service on loopback port 15006 returned one valid route (`Ok`; 986.7 m, 186.4 s) for synthetic Riyadh coordinates. The routing provider test file passed 17/17 tests. This verifies the local route service and provider tests only; paid routing, supplier APIs, external AI, physical GPS, and external push delivery remain unverified.
