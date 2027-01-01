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

## Current worktree check — 2027-01-01

The current `feature/final-e2e-stabilization` tree includes `apps/mobile` and its Dart sources, tests, and `pubspec.yaml`. Using the isolated Flutter 3.47.1 SDK, `flutter pub get --enforce-lockfile --offline` passed, analysis reported no issues, and all 9 API/widget tests passed. An APK build was attempted with an isolated Gradle home and Android SDK. The first attempt hit the restricted default `C:\.gradle`; later attempts avoided that path but stopped because Flutter could not locate `bin/cache/artifacts/engine/windows-x64/vm_isolate_snapshot.bin`, even after Android and Windows artifacts were fetched to the isolated SDK. The isolated Android SDK variant with the required NDK metadata was used; the malformed alternate NDK directory was preserved and not deleted.

ADB exists in the shared Android SDK but cannot initialize in this session because it cannot create its default `\\.android` directory. Setting Android-specific home variables did not change that failure. No emulator/device runtime, APK installation, shipment dispatch/receipt, or cross-client synchronization was verified. Four pre-existing Dart processes remained running; process ownership inspection via CIM returned Access Denied, so no process or SDK lock was terminated or removed. Physical GPS and external push remain unverified.
## Phase 4 execution addendum — 2027-01-01

A fresh isolated PostgreSQL 17 QA environment was created for this run: container `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port `55433`, role `rebuild_qa_app` (non-superuser, no database/role creation privileges). Sixteen migrations were deployed. The guarded runner checked container/image/state/loopback port/volume, database and role identity, and migration status for each suite database. The existing demo database and previous QA databases were not used for fixtures.

All 14 PostgreSQL Vitest groups passed (77 tests, 0 failures, 0 skips); the connected browser QA group also passed. A test-only wait for the Projects heading fixed the user-switch navigation race. Local OSRM integration passed (1 file, 9 tests) using the preserved local routing dataset. Flutter analyze passed; Flutter widget tests passed (9/9); the Android debug APK built and was exercised on a newly created isolated API 37 emulator. UI acceptance covered login, session restoration, scoped project visibility, inventory, materials, driver empty state, QR lookup, offline lookup error, and logout. The scan input enablement was fixed with a widget regression test.

Current evidence update (2027-01-01): the connected PostgreSQL browser run passes synthetic BOQ PDF upload/list/download with byte integrity, invalid-file rejection, upload audit, cross-project denial, and no-read-role denial. Browser damage → recovery → waste remains NOT RUN. `apps/mobile` is present; Flutter 3.47.1 enforced-lockfile resolution and analysis passed, as did 9 tests. APK build is blocked because the isolated SDK lacks `windows-x64/vm_isolate_snapshot.bin`; ADB cannot initialize its `.android` directory, so mobile runtime/driver synchronization is NOT RUN. PostgreSQL QA passed 14 groups/77 tests plus browser; OSRM passed 9/9. Remote CI is green only on PR head `49c0743af6996faff9e31e571d85938f23d8e6db`; local uncommitted changes have no CI run. The complete 36-step scenario remains partial and PR #26 stays Draft. Physical GPS, external AI/push, paid routing and supplier integrations are unverified; forecasting remains `INSUFFICIENT_DATA` without valid history.

Flutter dependency-resolution note: the Phase 4 environment had the lockfile-compatible packages available locally. lutter pub get --enforce-lockfile --offline could not complete its cache-root write because Windows returned Access denied; runtime verification used --no-pub with the existing resolved package cache. Analyze, all 9 widget tests, APK build, and the described temporary emulator acceptance did complete.


## Latest sandbox recheck - 2027-01-01

Using the isolated Flutter 3.47.1 SDK with the existing resolved package cache, flutter analyze --no-pub passed with no issues and flutter test --no-pub passed 9 tests. A normal analyzer invocation attempted online dependency resolution and failed because pub.dev was unreachable; the offline no-pub verification succeeded. This session did not build an APK or run a device workflow. The AVD name is present, but no emulator process is running; the Android SDK tools remain unable to initialize ADB storage in this restricted profile. Login, shipment and driver synchronization remain unverified.
## Final execution recheck — 2027-01-01

Using isolated Flutter 3.47.1, `flutter pub get --enforce-lockfile`, `flutter analyze --no-pub`, and `flutter test --no-pub` passed; the test count was 9. `flutter build apk --debug --no-pub` succeeded. The ignored debug artifact SHA-256 is `BE3E34302B40839B4C12A8D158A0D5066131CF2970B9BBDD3413BBCC757E8C3A`. A no-wipe cold boot of `Medium_Phone_API_37.0` still reports `emulator-5554 offline`; no Flutter install, driver shipment runtime, GPS-device behavior, or mobile/backend synchronization was verified. Web driver browser acceptance and simulated GPS are separate evidence.

## Latest Android driver integration continuation (2027-01-01)

The earlier ADB-offline notes above are historical. A later actual integration run used booted Android emulator `emulator-5556` with Flutter 3.47.1. `flutter analyze` passed with no issues; `flutter test --no-pub` passed 9/9; the Android integration command passed 3 tests. The driver test authenticated with the synthetic driver account, exercised secure session restore, read the assigned shipment, started it when it was `READY_TO_DISPATCH` (and verified `IN_TRANSIT` on subsequent run), checked unauthorized shipment access (404), logout and expired-session clearing. A separate test exercised the inventory account's authorized project, site, stock and material screens. The debug APK had also built successfully in the prior run.

This is partial mobile acceptance. The app has no verified physical-GPS collection, driver delivery confirmation, destination receipt, post-receipt inventory reconciliation, or driver passport update. The connected demo transfer is now already `COMPLETED`; the driver trip test cannot be replayed against that record without preparing a new valid shipment. The latest local shell's separate `flutter devices` command stalled during SDK/ADB initialization and was stopped without changing device state. No production mobile acceptance is claimed.

## Current release-gate recheck — 2027-01-01

The current continuation did not rerun Flutter because the shared Flutter SDK remained locked by pre-existing Dart processes and the isolated SDK was incomplete; no process or lock was terminated or removed. No currently connected Android target was verified in this session. The previously reported three integration tests on `emulator-5556`, nine widget tests, analysis, and APK build remain historical evidence for their recorded source/runtime and are not promoted to current driver acceptance. Driver arrival/delivery, destination receipt, stock reconciliation from that receipt, and Web/Backend/Flutter synchronization remain unverified. Phase 2 acceptance is therefore **BLOCKED**.
