# Mobile Acceptance Report

Date: 2026-12-31  
Branch: `feature/final-e2e-stabilization`  
Flutter: 3.47.1 / Dart 3.13.1

## Local checks

- `flutter pub get --enforce-lockfile`: PASS (previous verified run; lockfile unchanged).
- `flutter analyze`: PASS, no issues found (rerun in this phase).
- `flutter test --no-pub`: PASS, 8 tests (rerun in this phase).
- `flutter build apk --debug --no-pub`: PASS, Gradle `BUILD SUCCESSFUL`.
- APK: `apps/mobile/build/app/outputs/flutter-apk/app-debug.apk`, 150,539,425 bytes, SHA-256 `AB14784BC218ECC67130CF4C74715ABEC0CC0F52353AB5A78BAC93F63E8A03AF`. It is ignored by Git.

## Runtime attempt

`flutter doctor -v` identified Flutter 3.47.1, Android SDK 36/37 tooling, Java 25, and Chrome. It reported unknown Android license status and network checks blocked by the isolated session. `flutter emulators` found `Medium_Phone_API_37.0`.

ADB initially failed to create its default `.android` directory in the restricted profile. An elevated read-only ADB query succeeded but listed no devices. The existing AVD was launched with `-read-only -no-snapshot-load -no-snapshot-save`; it reported `emulator-5554 offline`, did not become ADB-ready, and exited. No APK was installed. The emulator log also shows a Windows layered-window failure. Since the AVD was read-only, no virtual disk was wiped; the emulator did log saving its small `emulator-user.ini` configuration under the existing AVD directory.

The backend and Web were not started for mobile acceptance because this session could not access Docker/PostgreSQL and no database/API listener was available. Therefore app installation, real login, session persistence on emulator, project/inventory/driver screens, transfer, QR lookup, logout, and network/session expiry on a device are **NOT VERIFIED**.

## QR/camera scope

The accepted traceability feature supports QR and Code 128 labels, image decoding, and scan sources including `CAMERA`. The Web scanner implements camera access and image/manual fallback. Flutter explicitly implements manual identifier lookup only, does not request camera permission, and documents camera scanning as unavailable. The mobile companion's documented implemented scope is the manual lookup fallback; camera parity is not stated as a Flutter requirement, so this report classifies Flutter camera capture as an optional enhancement rather than claiming it is implemented. The broader feature's Web camera path is also not hardware-tested in this execution.

## GPS

Flutter does not report device location. The driver screen only invokes the backend's authorized shipment start action. Prior PostgreSQL QA used simulated route/arrival behavior; emulator and physical GPS acceptance were not performed.
## Phase 4 execution addendum — 2027-01-01

A fresh isolated PostgreSQL 17 QA environment was created for this run: container `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port `55433`, role `rebuild_qa_app` (non-superuser, no database/role creation privileges). Sixteen migrations were deployed. The guarded runner checked container/image/state/loopback port/volume, database and role identity, and migration status for each suite database. The existing demo database and previous QA databases were not used for fixtures.

All 14 PostgreSQL Vitest groups passed (77 tests, 0 failures, 0 skips); the connected browser QA group also passed. A test-only wait for the Projects heading fixed the user-switch navigation race. Local OSRM integration passed (1 file, 9 tests) using the preserved local routing dataset. Flutter analyze passed; Flutter widget tests passed (9/9); the Android debug APK built and was exercised on a newly created isolated API 37 emulator. UI acceptance covered login, session restoration, scoped project visibility, inventory, materials, driver empty state, QR lookup, offline lookup error, and logout. The scan input enablement was fixed with a widget regression test.

The end-to-end 36-step scenario is still PARTIAL. Connected browser acceptance does not cover private-document upload/download/cross-project isolation/invalid-file handling or the complete damage → recovery approval → waste lifecycle. The Flutter driver screen had no assigned shipment, so mobile dispatch/receipt was not exercised; the separate browser logistics workflow passed. Physical GPS, external AI, push delivery, and paid routing providers remain unverified integrations. Forecasting correctly remains `INSUFFICIENT_DATA` without valid historical evidence. GitHub Actions have not yet run on this local revision, so no remote CI result is claimed.

Flutter dependency-resolution note: the Phase 4 environment had the lockfile-compatible packages available locally. lutter pub get --enforce-lockfile --offline could not complete its cache-root write because Windows returned Access denied; runtime verification used --no-pub with the existing resolved package cache. Analyze, all 9 widget tests, APK build, and the described temporary emulator acceptance did complete.

