# ReBuild Android companion

The mobile app uses the existing NestJS APIs and the signed-in user's current RBAC grants. It does not create permissions or demo data locally.

## API URL

The Android emulator defaults to the backend on the host at `http://10.0.2.2:3004`:

```powershell
Set-Location 'C:\Users\A\Desktop\ReBuild\.final-graduation-readiness\apps\mobile'
$env:REBUILD_API_BASE_URL = 'http://10.0.2.2:3004'
flutter run --dart-define=REBUILD_API_BASE_URL=$env:REBUILD_API_BASE_URL
```

For a physical device, pass the authorized development host using HTTPS. Plain HTTP is accepted only for Android emulator/loopback addresses. Do not bind or expose NestJS publicly. The app source contains no account credentials or real LAN address.

## Implemented screens

- Login, logout, current profile, and the server-returned authorized workspace names.
- Project list and project-scoped site selection.
- Authorized inventory stock and the backend material catalog.
- Driver-assigned shipments and the backend's permitted `startTrip` action for ready shipments.
- The user's notification inbox.
- Manual traceability identifier entry through `POST /traceability/scans`; the backend still validates the identifier and RBAC.

Navigation is built from the grants returned by `/auth/workspaces`. HTTP 401 clears the encrypted session and returns the user to login. Empty, loading, network and server error states are visible. Long lists scroll on narrow screens. The driver view does not report device GPS and does not claim a real arrival. Camera scanning is not implemented; manual traceability lookup remains available.

## Session protection

On Android, the session JSON is encrypted with AES-GCM and an AES key held in Android Keystore. Only ciphertext is stored in app-private SharedPreferences. The token expiry is tracked from the login response and expired sessions are removed. No camera or location permission is requested.

## Current tooling and acceptance

Verified with isolated Flutter 3.47.1 / Dart 3.13.1, an isolated Android SDK and temporary Gradle/Pub caches. The shared Flutter SDK and its locks were left untouched. `flutter pub get --enforce-lockfile` passed without changing `pubspec.lock`; `flutter analyze` reported no issues; `flutter test` passed all 8 tests; and `flutter build apk --debug` succeeded. The generated ignored APK is `build/app/outputs/flutter-apk/app-debug.apk` (SHA-256 `336D3F5508B1D645E1539D5C78D45A1FAA1D67EDE1AC42959150D12032C0E4E0`). Android package metadata was verified with `aapt` as `com.rebuild.mobile`, min SDK 24, target SDK 36.

The cloned `Medium_Phone_API_37.0` AVD did not reach an ADB-ready state: ADB first showed `emulator-5554 offline`, then no attached device, and the emulator process exited. An unprivileged ADB attempt also failed with `Cannot mkdir '\.android': Permission denied`. No AVD data was wiped and no unrelated process or shared SDK lock was touched. Therefore emulator login, project, inventory and driver screen acceptance remains unverified. Unit/widget/API-client tests are not a substitute for that acceptance.

To repeat Flutter checks with the isolated tools created for this verification (PowerShell):

```powershell
$env:ANDROID_HOME = Join-Path $env:TEMP 'rebuild-android-sdk-isolated'
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:ANDROID_USER_HOME = Join-Path $env:TEMP 'rebuild-android-user-home'
$env:GRADLE_USER_HOME = Join-Path $env:TEMP 'rebuild-gradle-home'
$env:PUB_CACHE = Join-Path $env:TEMP 'rebuild-flutter-3.47.1-pub-cache'
$env:APPDATA = Join-Path $env:TEMP 'rebuild-appdata'
$env:LOCALAPPDATA = Join-Path $env:TEMP 'rebuild-localappdata'
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
$flutter = Join-Path $env:TEMP 'rebuild-flutter-3.47.1-isolated\extract-tar\flutter\bin\flutter.bat'
Set-Location 'C:\Users\A\Desktop\ReBuild\.final-graduation-readiness\apps\mobile'
& $flutter pub get --enforce-lockfile
& $flutter analyze
& $flutter test
& $flutter build apk --debug
```

## API behavior used

| Purpose | NestJS route |
| --- | --- |
| Login and grants | `POST /auth/login`, `GET /auth/workspaces` |
| Projects and sites | `GET /projects`, `GET /sites?projectId=...` |
| Inventory and materials | `GET /inventory/stock`, `GET /materials` |
| Driver operations | `GET /transfer-logistics/driver/shipments`, `POST /transfer-logistics/driver/shipments/:id/start` |
| Notifications | `GET /notifications` |
| Manual QR/barcode lookup | `POST /traceability/scans` |
