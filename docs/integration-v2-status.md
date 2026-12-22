# Integration V2 setup and acceptance status

## Current acceptance checkpoint — 2026-12-22

This section supersedes the historical test and delivery notes below. The integration merge remains open on `integration/jana-sally-v2`. No staging, commit, push or deployment was performed.

| Fresh run | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| PostgreSQL, 14 isolated suites | 76 | 0 | 0 |
| Backend Vitest | 431 | 0 | 19 |
| Backend HTTP/E2E | 79 | 0 | 57 |
| Web Node tests | 54 | 0 | 0 |
| Connected Playwright scenario covering both workflows | 1 | 0 | 0 |

The default backend runs report conditional skips separately. The isolated runner enables database suites explicitly. Do not add the default skips to the pass counts.

- Purchase. The UI created and approved a BOQ, submitted a request and obtained approval under a second login. The requester selected a persisted approved line, supplier commitment and batch, created and issued the order, and posted 2.000 kg including 0.250 damaged and 0.250 quarantined. A same-key replay preserved balances. An excess receipt of 2.501 returned 409. Final receipt of 2.500 brought the order to RECEIVED with 4.000 usable against 5.500 demand. The UI refreshed order status. After reload the Inventory table showed 4.500 physical and 4.000 usable. PostgreSQL verified the classifications and fulfillment. A receipt targeting a sibling project site returned 404 without a stock credit.
- Transfer. The UI created a material request, linked BOQ demand, matched warehouse stock, compared sources, simulated an alternative, returned to the recommendation and confirmed 3.500 kg. Optimization and simulation kept source stock at 6.000 with no reservation. Under the configured TRANSFER workflow, shipment preparation requires approval after reservation. A second login approved the shipment before driver dispatch. Two simulated GPS updates recorded arrival. Partial and final receipts left 2.500 kg at source, credited 3.000 usable and 0.500 damaged at destination and fulfilled 3.000 demand. The test checked the reservation split of 3.000 consumed and 0.500 cancelled, receipt count, notification, QR generation, manual QR lookup, unchanged stock and analytics rendering.
- Fixed a stale shipment form that could reuse a receipt key before the previous balance refresh completed. The UI uses the confirmed response while refreshing. Procurement loads company-scoped supplier options and batches for project records. Project context resets selections. Active approval steps load for authorized readers. Comparison results populate supplier choices and BOQ details populate demand choices.
- Security. Invalid login, unauthenticated API 401, denied order creation 403, negative quantity 400, excess receipt 409, foreign company denial, sibling project isolation, client session expiry, logout and role-based navigation were exercised. The browser checks page and console errors, unexpected HTTP failures, and horizontal overflow including analytics at 768 and 390 pixels.
- Environment. Prisma validate, generate and migrate status passed with 16 migrations on the local QA instance. Nest build, oxlint, TypeScript, Vite production build and ESLint passed. Both npm audits reported zero vulnerabilities. The pg concurrent query deprecation warning persists. The scenario uses a loopback OSRM-compatible fixture and simulated browser geolocation. Live OSRM, Transformers inference, push delivery, a physical camera and real GPS remain unverified. Use HTTPS, separate secrets, reviewed production migrations and configured providers before deployment.
- Remaining review. Browser evidence covers the connected paths above. Optional manual ID fallbacks remain in advanced scenario overrides, quotation documents and permission-limited workflows. The browser checks a local expired session and a missing bearer token separately. Coverage across every workspace, breakpoint and optional path remains incomplete. Complete manual review of the full merge before staging. The ignored local candidate manifest is `.qa-artifacts/proposed-files.txt`. Never stage that file or QA artifacts.
- Reproduction. From apps/backend run `npm run build`, `npm run test:postgres:qa`, `npm run lint`, `npm test`, `npm run test:e2e` and `npm audit`. From apps/web run `npm run build`, `npm run lint`, `npm test`, `npm run test:e2e:browser` and `npm audit`. Use the guarded QA configuration described below. Keep Prisma generation separate from builds and tests.

## Architecture

The integrated application has one React/Vite frontend in `apps/web` and one NestJS API in `apps/backend`. Prisma 7 provides PostgreSQL access. The browser application uses the shared session and API client in `apps/web/src/pages/Projects`; workspace visibility comes from `/auth/workspaces`, and the API remains responsible for authorization and tenant scope.

The operational workspaces include projects/sites, inventory, material matching, approvals, transfer logistics, damage and waste, traceability, and notifications. The Planning workspace calls the existing APIs for material demand and assessment, optimization, what-if, procurement, supplier intelligence, analytics, and predictive analytics. Its analytical example is explicitly marked as fictional and separate from saved operational data.

## Local development

Use a PostgreSQL database approved for development. Never point a test command at production or a shared database. The backend needs `DATABASE_URL` and the environment variables required by the enabled features; provide them through a local ignored environment file or process environment. Do not commit credentials. The web API proxy target can be set with `VITE_API_PROXY_TARGET`; otherwise Vite proxies `/api` to `http://localhost:3000`.

```powershell
cd apps/backend
npm ci
npm run build
npm run start:dev
```

In another terminal:

```powershell
cd apps/web
npm ci
npm run dev
```

Apply migrations only to an explicitly authorized development database, using the repository's Prisma 7 configuration. Required commands for the configured schema are:

```powershell
cd apps/backend
node_modules\.bin\prisma.cmd validate --config prisma7.config.ts
node_modules\.bin\prisma.cmd generate --config prisma7.config.ts
```

## Isolated QA

The PostgreSQL QA runner reads the ignored `apps/backend/.env.qa-local` configuration and accepts only the fixed allowlisted database names, role, loopback port, and verified Integration V2 container. It sets explicit process-only variables including `RUN_DATABASE_INTEGRATION`, `REBUILD_QA_DATABASE_URL`, `REBUILD_QA_DATABASE_NAME`, `REBUILD_QA_DATABASE_ROLE`, `REBUILD_QA_DATABASE_PORT`, and `REBUILD_QA_CONTAINER`. Missing or mismatched configuration fails closed.

Run all serial PostgreSQL suites from `apps/backend` with `npm run test:postgres:qa`. Run one fixed suite during development with `npm run test:postgres:qa -- --only=rebuild_qa_v2_features_4_6`. The browser workflow uses a separate allowlisted database and runs from `apps/web` with `npm run test:e2e:browser`; it requires the local Chrome or Edge executable and writes screenshots/traces under the ignored `.qa-artifacts` directory.

## API integration map

| Workspace | API contract used |
| --- | --- |
| Projects and sites | `/projects`, `/projects/companies`, `/projects/:id`, `/sites`, `/sites/:id` |
| Inventory | `/materials`, `/material-batches`, `/inventory/stock`, and existing stock movement routes |
| Material matching | `/material-matching/request-items/:id/run`, `/compare`, `/results/:id/confirm` |
| Assessments and demand | `/material-requests`; `/surplus-shortage/locations/:locationId/assessments` |
| Optimization | `POST/GET /material-request-items/:requestItemId/optimization-runs`, with explicit transfer confirmation under `/:runId/confirm-transfer` |
| What-if | `POST /material-request-items/:requestItemId/what-if-simulations`; results are in-memory and do not create simulation rows |
| Procurement | `/projects/:projectId/boqs`, `/purchase-requests`, `/purchase-orders`, and their explicit status/approval/receipt routes |
| Supplier intelligence | `/companies/:companyId/supplier-intelligence/compare`, `/projects/:projectId/suppliers/:supplierId/scorecard` |
| Analytics | `/projects/:projectId/analytics/{overview,materials,sustainability}` |
| Predictive analytics | `/projects/:projectId/predictive-analytics/{forecast,anomalies}` |
| Traceability and notifications | Existing `/traceability` and `/notifications` APIs, reached by their dedicated workspaces |

## Historical acceptance status before connected browser coverage (2026-12-22)

| Task | Status | Evidence and remaining gap |
| --- | --- | --- |
| 1. Preserve merge and work | Complete | Branch `integration/jana-sally-v2`; HEAD `bc5793e7fbb2e0f37c26ff8e1f032b01fed003f7`; MERGE_HEAD `daba9f2fd66117e47e117d4a7d71d6c31d5478bc`. Existing staged, unstaged, and untracked changes are preserved. |
| 2. Resume checklist | Complete | This checkpoint separates implemented/DB-verified work from browser and migration-runner gaps. |
| 3. Optimization and What-if | Complete for supported scenarios | PostgreSQL tests cover transfer-only, purchase-only, mixed plans, capacity limits, decimal cost/quantity, allocation and reservation state, supplier commitments, cross-company/project scope, insufficient source stock, persisted baseline and scenario comparisons, zero operational side effects, and stale recommendation rejection. Routing is deterministic/mocked; live OSRM is not verified. |
| 4. Connected transfer lifecycle | Complete in PostgreSQL; browser gap remains | Connected BOQ/demand/request/matching/optimization/what-if/approval/reservation/transfer/dispatch/partial and final receipt/inventory/QR scan/notification/analytics uses actual persisted IDs. Checks include source deduction, destination credit, exact fulfilled demand, damage, duplicate/idempotent receipt behavior, tenant scope, no negative inventory, and scan immutability. Not exercised through browser UI. |
| 5. Connected purchase lifecycle | Complete in PostgreSQL; browser gap remains | Connected BOQ/demand/shortage/supplier offer+commitment/optimization/what-if/request/approval/order/partial receipt/damaged+quarantined receipt/final receipt/inventory/QR/analytics. Existing database tests cover approval enforcement, concurrent order behavior, receipt idempotency, quantity and movement accounting; connected test rollback sentinel verifies fixture rollback. Not exercised through browser UI. |
| 6. Frontend integration | Partially complete | Real API-backed pages include projects/sites, inventory, material requests/matching, approvals, transfers/logistics, BOQ/procurement/suppliers, traceability, damage/waste, notifications, analytics, predictive analytics, optimization, and what-if. Planning actions can require IDs copied from prior results; no seamless browser task flow is verified. Endpoint map is above. |
| 7. Real browser E2E | Partial; acceptance gap | Playwright against real Nest/Vite/isolated PostgreSQL covers invalid/valid login, project/site, analytics, predictive analytics, denied inventory route, logout, console/network/server-response checks, and desktop/tablet/mobile overflow. Actual transfer and purchase workflows, multi-user approval, cross-company browser checks, and duplicate submission are not covered. |

### PostgreSQL lifecycle assertions

The Feature 5/6 database suite executed two tests. It exercises optimization and what-if plans and one connected transfer and purchase lifecycle in a PostgreSQL transaction, passing actual service outputs and IDs between operations. The transfer receive handler now increments linked material-demand fulfillment by accepted usable quantity and caps each demand at its remaining amount; the regression asserts the resulting demand and analytics totals. Purchase assertions include receipt lines, accepted/damaged/quarantined stock, movement counts, commitment balances, receipt notifications, QR scan non-mutation, and aggregate demand. A full runner pass executed 14 PostgreSQL suites / 76 individual tests. Its only console warnings were expected injected audit-failure cases and a `pg` client-query deprecation warning.

### Frontend API coverage matrix

| Area | Frontend/API coverage | Browser acceptance |
| --- | --- | --- |
| Projects and sites | Projects workspace; `/projects`, `/sites` | Read and selection passed |
| Inventory and reservations | Inventory workspace and stock/hold APIs | Denied-route authorization passed; operational mutations not browser-tested |
| Material requests and matching | Material Matching workspace; create/submit/run/compare/confirm | Not covered in browser |
| Assessments and demand | Material Demand and Planning; material request and surplus/shortage APIs | Not covered in browser |
| Optimization and What-if | Planning; optimization runs, transfer confirmation, simulation | Not covered in browser |
| Approvals and transfers | Approval and Transfer Logistics workspaces; request/decision/ready/dispatch/arrival/receipt | Not covered in browser |
| BOQ and procurement | Planning; BOQ, supplier comparison, purchase request/order/receipt APIs | Not covered in browser |
| Suppliers | Planning supplier intelligence endpoints | Not covered in browser |
| Traceability | Codes, scan, passport, history and alerts APIs | Connected DB scan passed; browser workflow not covered |
| Damage and waste | Damage workspace and existing routes | Not covered in browser |
| Notifications | Notification inbox and event APIs | Connected DB notifications asserted; browser workflow not covered |
| Analytics and predictive | Analytics and predictive pages/endpoints | Both page/API workflows passed in browser |

### Security and migrations

Backend dependency updates include Transformers.js 4.3.2 and compatible `effect` 3.22.6 / `mysql2` 3.27.0 overrides, plus audit-compatible lockfile changes. The semantic provider was adapted for the V4 tokenizer API. Frontend and backend bounded `npm audit --json --fetch-timeout=10000 --fetch-retries=0` runs both report 0 info/low/moderate/high/critical findings (0 total). Model inference with a downloaded Transformer model was not exercised.

Prisma 7.10.1 validate and generate passed. Direct `migrate status` checks against the fixed restricted QA targets `rebuild_qa_v2_fresh_migrations` and `rebuild_qa_v2_upgrade_path` both report all 16 migrations up to date; the synthetic upgrade path applied the final migration after its first 15. The serial runner does not include migration-only targets: asking it for `rebuild_qa_v2_fresh_migrations` fails before database access with “Requested PostgreSQL suite is not in the fixed QA suite list.” Direct migration checks passed separately; the runner registry remains a small tooling gap.

### Final regression executed in this continuation

- Prisma validate: pass; Prisma generate: pass.
- Backend build and lint: pass.
- Backend unit: 431 passed, 19 skipped (68 files: 61 passed, 7 skipped).
- Backend HTTP/E2E: 79 passed, 57 skipped (10 files passed, 7 skipped).
- Frontend TypeScript/build and lint: pass; frontend tests: 54 passed.
- PostgreSQL QA: 14 suites, 76 tests passed, 0 failed. Includes Feature 4/6 suite (2 tests), procurement, transfer/logistics, analytics, traceability, and other existing suites.
- Browser QA: pass, one real Playwright workflow. Screenshots and trace are under ignored `.qa-artifacts/browser/`.
- Fresh and synthetic-upgrade migration status: both report all 16 migrations up to date.
- Backend and frontend npm audits: zero advisories.
- Earlier checkpoint run (before latest changes): backend unit 430 passed/19 skipped; HTTP/E2E 79 passed/57 skipped; frontend 54 passed; builds, linters, PostgreSQL and browser passed. Current counts above supersede those checks where rerun.

### Remaining acceptance blockers and external limits

1. Browser E2E does not yet perform transfer or procurement, multi-role approval, browser tenant isolation, invalid business form, or duplicate-submission workflows. These are requested acceptance scenarios and remain open.
2. Planning and operational UI still passes IDs between some task stages manually; seamless task-level frontend integration is not established by browser evidence.
3. Live routing and external notification delivery were not tested; routing was deterministic/mocked and notification records were asserted in PostgreSQL.
4. The runner's fixed suite registry omits the two migration-only database names, although direct migration-status checks passed.
5. `pg` warns about `client.query()` while another query is executing; tests passed, but this should be addressed before a future pg 9 upgrade.

### Delivery state

Git staging from the original integration work is preserved. No staging, commit, or push was done in this continuation. `git ls-remote --heads origin refs/heads/integration/jana-sally-v2` returned no ref (exit 0), so that remote branch does not currently exist. Do not commit or push until the listed browser acceptance workflows are implemented and pass, remaining diff/secrets/conflict checks are complete, and the user explicitly approves the reviewed staged diff. Proposed commit: `feat: integrate Jana and Sally ReBuild features with full-stack verification`; proposed destination: create `origin/integration/jana-sally-v2`.

## Historical delivery gate

The merge is intentionally still open. Do not commit or push until connected transfer and purchase lifecycle tests and the broader supported browser workflows have passed, the final regression and security review are complete, and the user explicitly approves the reviewed staged diff.
