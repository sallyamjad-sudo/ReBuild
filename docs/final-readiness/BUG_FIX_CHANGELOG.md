# Stabilization Changelog

Branch: feature/final-e2e-stabilization
Base: 91a1e0c740a70588a3fab3b5bd1a46b19c8528fb

## Web dependency advisories

Root cause: the Web lockfile selected vulnerable transitive versions of minimatch and @isaacs/nonrecursive-glob-match.

Fix: npm audit fix changed only apps/web/package-lock.json, moving those packages to 11.0.31 and 1.1.14. The package manifest was unchanged. The final standard `npm audit --audit-level=moderate` completed and reported zero vulnerabilities.

Regression checks after the lock update: Web build PASS, lint PASS, tests PASS (55/55).

## Environment friction resolved without application changes

- Prisma attempted to update the shared schema-engine cache timestamp and received EPERM. Selecting the existing engine through PRISMA_SCHEMA_ENGINE_BINARY allowed validate and generate to pass without changing shared cache.
- Historically, Docker Desktop startup restored access to the allowlisted QA container for the 15-suite run. In Phase 2 the Docker Engine pipes were absent; no current container state or logs could be inspected.
- The shared Flutter 3.50.0 SDK is used by VS Code and was left untouched. An official Flutter 3.47.1 archive was checksum-verified and extracted into an isolated temporary directory; analyze, 8 tests, and Android debug build passed.

No application logic, Prisma schema, or migrations changed.

## Phase 2 acceptance gaps

No further application code fix was made without a working isolated database and browser/backend environment. The complete skip list and remaining behavior gaps are documented in the phase 2 reports. The exact isolated DB tests were not falsely counted as passed based on related historical QA groups.

## Phase 3 CI change

Added a `push` event for `main` and updated the hygiene job to compare against the event's prior SHA. Prettier syntax/format validation passed. This only fixes missing main-push validation; PostgreSQL and HTTP/E2E jobs remain unconfigured because the current local safety guard requires Docker-verified per-suite database identities and the fresh service runner could not be safely executed here.
## Phase 4 execution addendum — 2027-01-01

A fresh isolated PostgreSQL 17 QA environment was created for this run: container `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port `55433`, role `rebuild_qa_app` (non-superuser, no database/role creation privileges). Sixteen migrations were deployed. The guarded runner checked container/image/state/loopback port/volume, database and role identity, and migration status for each suite database. The existing demo database and previous QA databases were not used for fixtures.

All 14 PostgreSQL Vitest groups passed (77 tests, 0 failures, 0 skips); the connected browser QA group also passed. A test-only wait for the Projects heading fixed the user-switch navigation race. Local OSRM integration passed (1 file, 9 tests) using the preserved local routing dataset. Flutter analyze passed; Flutter widget tests passed (9/9); the Android debug APK built and was exercised on a newly created isolated API 37 emulator. UI acceptance covered login, session restoration, scoped project visibility, inventory, materials, driver empty state, QR lookup, offline lookup error, and logout. The scan input enablement was fixed with a widget regression test.

Current evidence update (2027-01-01): the connected PostgreSQL browser run passes synthetic BOQ PDF upload/list/download with byte integrity, invalid-file rejection, upload audit, cross-project denial, and no-read-role denial. Browser damage → recovery → waste remains NOT RUN. `apps/mobile` is present; Flutter 3.47.1 enforced-lockfile resolution and analysis passed, as did 9 tests. APK build is blocked because the isolated SDK lacks `windows-x64/vm_isolate_snapshot.bin`; ADB cannot initialize its `.android` directory, so mobile runtime/driver synchronization is NOT RUN. PostgreSQL QA passed 14 groups/77 tests plus browser; OSRM passed 9/9. Remote CI is green only on PR head `49c0743af6996faff9e31e571d85938f23d8e6db`; local uncommitted changes have no CI run. The complete 36-step scenario remains partial and PR #26 stays Draft. Physical GPS, external AI/push, paid routing and supplier integrations are unverified; forecasting remains `INSUFFICIENT_DATA` without valid history.
## Final execution recheck — 2027-01-01

The graduation seed target guard was verified by 11 targeted tests. Admin seed updates preserve existing credentials and role/scope assignments; procurement issue and inventory create/receive grants remain project-scoped. The connected PostgreSQL browser suite now reports its executed damage report, independent inspection, maker/checker recovery, recovery verification/completion, waste completion, and stock reconciliation steps explicitly.
