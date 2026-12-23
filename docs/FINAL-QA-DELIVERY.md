# Final QA and delivery checkpoint

Date: 23 December 2026. Worktree `.final-graduation-readiness`, branch `feature/final-graduation-readiness`, HEAD `e5ce1d5`.

## Fresh results from this execution session

- Backend unit: 61 files passed, 7 skipped; 435 tests passed, 20 skipped.
- Backend HTTP/E2E: 10 files passed, 7 skipped; 79 passed, 57 skipped.
- Backend build and lint: passed.
- Web: build and lint passed; 55 tests passed.
- Prisma 7 schema validation and Client generation: passed.
- `git diff --check`: passed before the latest credential/document edits; rerun in final review.
- PostgreSQL QA retry: blocked before test execution at the runner's read-only `docker inspect` step (`QA container inspection failed`). No database was reset or touched by this failed QA attempt. Earlier 15-suite and browser results remain historical, not a fresh pass in this session. The exact local failure was `permission denied while trying to connect to the docker API at npipe:////./pipe/docker_engine`, preceded by denied access to `C:\Users\A\.docker\config.json`.
- Backend `npm audit --audit-level=high`: passed with 0 vulnerabilities. Web `npm audit --audit-level=high` also passed with 0 vulnerabilities against `https://registry.npmjs.org/`, using separate empty temporary user/global npm config files. No `.npmrc`, auth token, private registry, or private package metadata was used.
- Flutter 3.47.1 / Dart 3.13.1 in an isolated SDK: lockfile-enforced dependency resolution passed without changing `pubspec.lock`; analyze passed with no issues; all 8 tests passed; debug APK build passed. APK SHA-256: `336D3F5508B1D645E1539D5C78D45A1FAA1D67EDE1AC42959150D12032C0E4E0`. The cloned AVD showed `emulator-5554 offline`, then disappeared from ADB, so real emulator login and screen acceptance remain unverified. See `apps/mobile/README.md` for details and exact commands.

## Later PostgreSQL QA result reported from Windows PowerShell

After the Docker API failure recorded above, the user reports a later local PowerShell run passed all 15 PostgreSQL QA groups, including the connected browser workflow. This result supersedes the earlier blocked attempt for current readiness. The raw command output was not available in this workspace and this agent did not rerun the suite, so this report attributes the 15-group result to the user's latest PowerShell run rather than claiming independent execution here.

## Fresh blocker-fix verification in this execution

- Prisma validate: passed.
- Backend build and lint: passed.
- Focused backend regression set: 8 files passed, 1 integration file skipped; 93 tests passed, 1 skipped. This includes the new demo-seed preservation tests, forecast recovery classification tests, quotation approval tests, fulfillment configuration tests, existing purchase authorization tests, routing tests, and optimizer rate eligibility assertions.
- Isolated PostgreSQL QA: Supplier Intelligence 2/2 tests passed; project fulfillment 5/5 passed; surplus/shortage transfer-demand group 2/2 passed. The new quotation/fulfillment database test used the verified `rebuild-qa-v2-b148e6acb629` container and transaction savepoints; all synthetic records rolled back and the database snapshot remained unchanged.
- No seed was run against `rebuild_demo`; no demo account, purchase, receipt, transfer, or forecast row was changed by this verification.

## Forecast and protected data

Database identity was checked in the prior verified app/Prisma session: PostgreSQL 17.12 in `rebuild-demo`, `127.0.0.1:55432`, `rebuild_demo`, role `rebuild`, 16 migrations. Eight synthetic submitted Tower steel requests were inserted through MaterialRequestsService; repeat execution reused all 8 with no additional records or stock movements. The restricted `rebuild_forecast_fixture` role has no elevated role flags, no schema creation, no sequence rights, and only listed table/column privileges. Read-only checks confirmed `AuditLog` SELECT is denied. It inherits the database's pre-existing PUBLIC TEMP right; no direct TEMP grant or PUBLIC change was made. This session could not rerun the fixture because its Docker identity guard could not access Docker API; the prior execution and idempotency evidence remain valid.

Real API evidence: Tower requested demand `ESTIMATED` (8/8 weekly buckets, 8 samples, median 2 kg/week; 8.571 kg / 30 days); Commercial demand `INSUFFICIENT_DATA` (0/8); Tower anomaly API `EVALUATED` (2 comparable series, 0 anomalies); Renovation forecast request denied with HTTP 404 to the PM. Forecast data is synthetic and does not support real-world savings or accuracy claims.

The existing purchase remains received (120 `BLOCK-200` each: 118 usable, 1 damaged, 1 quarantined; demand 118/120). The existing transfer remains completed. Earlier actual UI evidence confirmed receipt idempotency, over-receipt rejection and cross-project denial. The forecast fixture created no stock movement and changed neither completed transaction.

## Mobile delivery state

The starter counter was replaced with a ReBuild companion: login/logout, Keystore-backed Android AES-GCM session storage, profile/workspaces, grant-aware project/site/inventory/material screens, driver assigned shipment and start-trip view, notifications and manual traceability lookup. It uses existing NestJS APIs, supports an emulator bridge URL at build/run time, requires HTTPS for non-loopback hosts, and requests no camera/location permission. Camera scanning and real GPS are not implemented; no emulator/device acceptance is claimed. Details and commands are in `apps/mobile/README.md`.

## Git review and approval gate

`origin/main` was queried read-only and is `e5ce1d5facb585d7e92c730385fa9e550281777f`, equal to local HEAD. No files were staged and no commit, push, PR, merge or deployment was performed. Untracked `.local-demo-routing/`, local `.env*`, build output, SDK output and test artifacts must be excluded from any delivery.

Suggested PR title: `feat: finalize ReBuild graduation demo, demand forecasting and Flutter companion`
Target: `main`.

No files were staged. Final hygiene passed before the latest blocker fixes; rerun it as part of the final gate. Administrator passwords were removed from tracked docs and demo seed source; the seed now reads ignored `.env.demo-users.json` only when it must create a missing administrator and never updates existing passwords, memberships, roles or scope assignments. The exact candidate manifest follows below. Stop here for explicit approval before staging, commit, push, or PR creation.
## Open PR overlap and candidate manifest

Read-only GitHub comparison on 23 December 2026 found these open PRs against current `main`:

- PR #7 (`feature/transfer-purchase-optimization`) and PR #9 (`feature/boq-procurement-documents`) have 0 commits ahead of main and are fully superseded by main. They remain open; no PR was closed.
- PR #8 has 1 commit ahead; PR #10 has 2 commits ahead. PR #19, #21 and #22 are backup branches with 1 commit ahead each. They remain open and were not changed.

Candidate files for a future reviewed stage (exclude `.local-demo-routing/`, all `.env*`, generated output and artifacts):

```text
README.md
apps/backend/.gitignore
apps/backend/package.json
apps/backend/prisma/seed-demo.ts
apps/backend/prisma/seed.ts
apps/backend/prisma/apply-demo-blocker-permissions.ts
apps/backend/prisma/prepare-operational-demo.ts
apps/backend/prisma/seed-graduation-demo.ts
apps/backend/prisma/seed-synthetic-demand-forecast.ts
apps/backend/prisma/seed-demo-accounts.ts
apps/backend/prisma/seed-demo-accounts.spec.ts
apps/backend/prisma/forecast-fixture-recovery.ts
apps/backend/prisma/forecast-fixture-recovery.spec.ts
apps/backend/src/material-requests/material-requests.service.ts
apps/backend/src/project-fulfillment/procurement.service.ts
apps/backend/src/project-fulfillment/project-fulfillment.database.spec.ts
apps/backend/src/project-fulfillment/project-fulfillment.spec.ts
apps/backend/src/supplier-intelligence/supplier-intelligence.controller.ts
apps/backend/src/supplier-intelligence/supplier-intelligence.dto.ts
apps/backend/src/supplier-intelligence/supplier-intelligence.service.ts
apps/backend/src/supplier-intelligence/supplier-intelligence.approval.spec.ts
apps/backend/src/supplier-intelligence/supplier-intelligence.database.spec.ts
apps/backend/src/surplus-shortage-demand/surplus-shortage.database.spec.ts
apps/backend/src/transfer-logistics/transfer-logistics.service.ts
apps/backend/src/transfer-purchase-optimization/fulfillment-configuration.controller.ts
apps/backend/src/transfer-purchase-optimization/fulfillment-configuration.dto.ts
apps/backend/src/transfer-purchase-optimization/fulfillment-configuration.service.ts
apps/backend/src/transfer-purchase-optimization/fulfillment-configuration.service.spec.ts
apps/backend/src/transfer-purchase-optimization/routing.provider.spec.ts
apps/backend/src/transfer-purchase-optimization/routing.provider.ts
apps/backend/src/transfer-purchase-optimization/transfer-purchase-optimization.module.ts
apps/backend/src/transfer-purchase-optimization/transfer-purchase-optimization.service.spec.ts
apps/backend/test/browser-qa.mjs
apps/backend/test/qa-database-safety.spec.ts
apps/backend/tools/run-postgres-qa.mjs
apps/backend/tools/start-demo-osrm.ps1
apps/mobile/README.md
apps/mobile/android/app/build.gradle.kts
apps/mobile/android/app/src/main/AndroidManifest.xml
apps/mobile/android/app/src/main/kotlin/com/example/rebuild_mobile/MainActivity.kt
apps/mobile/android/app/src/main/res/xml/network_security_config.xml
apps/mobile/lib/main.dart
apps/mobile/pubspec.yaml
apps/mobile/test/api_client_test.dart
apps/mobile/test/widget_test.dart
apps/web/src/pages/Planning/contracts.ts
apps/web/test/planning.test.mjs
docs/DEMO-ACCOUNTS.md
docs/DEMO-DATA-VERIFICATION.md
docs/FINAL-QA-DELIVERY.md
docs/GRADUATION-DEMO-GUIDE.md
docs/current-readiness-review-ar.md
```

There are no Prisma migrations in this candidate set. `git status` still shows the whole candidate set as unstaged worktree changes; the manifest is for review only.
