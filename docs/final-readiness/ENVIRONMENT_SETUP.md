# Environment Setup

Windows PowerShell commands below use placeholders. Replace them locally and do not commit generated environment files.

## Tooling

- Node.js in this environment: 26.13.1; repository CI uses Node 24.
- Backend and Web have separate npm lockfiles and use npm ci.
- Backend uses Prisma 7.10.1.
- Mobile declares Dart SDK constraint ^3.13.1. Flutter 3.47.1 is the locked-tool baseline.
- No root npm package exists.

## Backend

Create ignored apps/backend/.env with DATABASE_URL for a dedicated local PostgreSQL database and a long random JWT_SECRET. Do not use a shared or production database.

~~~powershell
Set-Location 'C:\Users\A\Desktop\ReBuild\apps\backend'
npm ci
npx prisma validate --config prisma7.config.ts
npx prisma generate --config prisma7.config.ts
npm run start:dev
~~~

Nest defaults to port 3000; PORT can override it. Keep the service bound to localhost.

## Web

~~~powershell
Set-Location 'C:\Users\A\Desktop\ReBuild\apps\web'
npm ci
$env:VITE_API_PROXY_TARGET = 'http://localhost:3000'
npm run dev -- --host 127.0.0.1
~~~

Vite's proxy defaults to http://localhost:3000. Its usual local URL is http://127.0.0.1:5173.

## Flutter

Use dedicated Flutter 3.47.1 and isolated Pub/Gradle/Android user caches. The Android emulator uses http://10.0.2.2:3000 for the host backend. Physical devices require an authorized HTTPS host.

~~~powershell
Set-Location 'C:\Users\A\Desktop\ReBuild\apps\mobile'
flutter pub get --enforce-lockfile
flutter analyze
flutter test
flutter run --dart-define=REBUILD_API_BASE_URL=http://10.0.2.2:3000
~~~

## Isolated PostgreSQL QA

The fixed runner requires ignored apps/backend/.env.qa-local and validates the exact container, loopback host, port, role, volume, and migration state before each suite.

~~~powershell
Set-Location 'C:\Users\A\Desktop\ReBuild\apps\backend'
npm run test:postgres:qa
~~~

Do not alter the runner allowlist to make another database pass.

## Phase 2 environment findings

The isolated Flutter 3.47.1 SDK passed enforced dependency resolution, analysis, 8 tests, and Android debug APK build. The existing Android API 37 AVD did not become ADB-ready under a read-only launch. The current execution could not access Docker Engine, and no PostgreSQL listener was present. Thus the fresh-database migration/seed and full connected Web+mobile run require Docker Engine access from the Windows user session.

The repository's `.github/workflows/ci.yml` runs on `pull_request` to `main`, not on `push`. Two public PR runs have all configured jobs successful, but the current main SHA and current unpushed stabilization changes do not have a CI result. See [CI_VERIFICATION_REPORT.md](CI_VERIFICATION_REPORT.md).
## Phase 4 execution addendum — 2027-01-01

A fresh isolated PostgreSQL 17 QA environment was created for this run: container `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port `55433`, role `rebuild_qa_app` (non-superuser, no database/role creation privileges). Sixteen migrations were deployed. The guarded runner checked container/image/state/loopback port/volume, database and role identity, and migration status for each suite database. The existing demo database and previous QA databases were not used for fixtures.

All 14 PostgreSQL Vitest groups passed (77 tests, 0 failures, 0 skips); the connected browser QA group also passed. A test-only wait for the Projects heading fixed the user-switch navigation race. Local OSRM integration passed (1 file, 9 tests) using the preserved local routing dataset. Flutter analyze passed; Flutter widget tests passed (9/9); the Android debug APK built and was exercised on a newly created isolated API 37 emulator. UI acceptance covered login, session restoration, scoped project visibility, inventory, materials, driver empty state, QR lookup, offline lookup error, and logout. The scan input enablement was fixed with a widget regression test.

Current evidence update (2027-01-01): the connected PostgreSQL browser run passes synthetic BOQ PDF upload/list/download with byte integrity, invalid-file rejection, upload audit, cross-project denial, and no-read-role denial. Browser damage → recovery → waste remains NOT RUN. `apps/mobile` is present; Flutter 3.47.1 enforced-lockfile resolution and analysis passed, as did 9 tests. APK build is blocked because the isolated SDK lacks `windows-x64/vm_isolate_snapshot.bin`; ADB cannot initialize its `.android` directory, so mobile runtime/driver synchronization is NOT RUN. PostgreSQL QA passed 14 groups/77 tests plus browser; OSRM passed 9/9. Remote CI is green only on PR head `49c0743af6996faff9e31e571d85938f23d8e6db`; local uncommitted changes have no CI run. The complete 36-step scenario remains partial and PR #26 stays Draft. Physical GPS, external AI/push, paid routing and supplier integrations are unverified; forecasting remains `INSUFFICIENT_DATA` without valid history.

Flutter dependency-resolution note: the Phase 4 environment had the lockfile-compatible packages available locally. lutter pub get --enforce-lockfile --offline could not complete its cache-root write because Windows returned Access denied; runtime verification used --no-pub with the existing resolved package cache. Analyze, all 9 widget tests, APK build, and the described temporary emulator acceptance did complete.
## Final execution recheck — 2027-01-01

The host Docker Engine is available (29.9.3); the demo, QA, acceptance, and OSRM containers and their volumes were inspected and preserved. GitHub HTTPS, the public npm registry, and pub.dev were reachable from the host. Flutter 3.47.1 was run from the isolated temporary SDK with process-scoped Git trust and an isolated pub cache; enforced lockfile resolution, analysis, tests, and debug APK build passed. The existing API 37 AVD cold boot remains ADB-offline, so mobile runtime acceptance is still blocked.
