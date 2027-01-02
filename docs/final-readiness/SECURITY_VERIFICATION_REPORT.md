# Security Verification Report

## Verified controls

- PostgreSQL QA used an allowlisted loopback host, exact QA database, expected container/image/volume, and non-superuser application role.
- Backend and PostgreSQL tests covered project/company scoped authorization and maker/checker behavior.
- Browser QA passed cross-company denial, role-based assessment denial, separate approver, invalid/valid login, and logout checks.
- Private PDF validation and document-target isolation have backend unit coverage. A separate live document upload/access browser run was not recorded.
- No credentials or environment-file contents were added to the stabilization branch.
- Android session storage is documented as AES-GCM encrypted with an Android Keystore key. The mobile app does not request camera or location permissions.

## Dependency audit

Initial Web audit found two moderate transitive advisories in minimatch and @isaacs/nonrecursive-glob-match. On the isolated stabilization branch, npm audit fix changed only apps/web/package-lock.json:

- @isaacs/nonrecursive-glob-match: 1.1.9 to 1.1.14
- minimatch: 11.0.21 to 11.0.31

The Web manifest was unchanged. The final standard `npm audit --audit-level=moderate` completed against the configured public npm registry and reported zero vulnerabilities. Web build, lint, and all 55 tests passed after the lockfile update.

## Not verified

No live external AI, push provider, GPS device, camera scanner, physical Android device, or production penetration test was exercised.

## Current execution update — 2027-01-01

Public-registry audits were rerun with empty temporary npm user/global configuration and no auth token variables. Web reported 0 vulnerabilities. Backend reported 3 moderate affected dependency nodes, 0 high, and 0 critical; the affected graph includes `minimatch`, `@nestjs/cli`, and `@isaacs/nonrecursive-glob-match`, and npm reports fixes available. No lockfile was changed during this audit. Treat these as documented moderate dependency findings, not a zero-vulnerability result.

Graduation seed scripts now share an explicit target guard: default behavior retains the original local demo allowlist, while acceptance mode requires a non-production URL for the exact fresh acceptance database, expected application role, loopback port, uniquely named running PostgreSQL 17 container, and its unique volume. The seed role was read-only verified as non-superuser with neither `CREATEDB` nor `CREATEROLE`. No real demo/admin credentials were printed or placed in the repository.

Private-document browser evidence is now present: synthetic upload, metadata listing, exact download-byte comparison, invalid-file rejection, audit event, cross-project denial, and denial for a separate role without document permission all passed. This does not cover damage/recovery/waste in the browser. The PostgreSQL browser fixtures left synthetic records in the isolated QA database; no cleanup/reset was run. No demo, shared, or production database was targeted by the acceptance seed.

## Phase 2 recheck

- `npm audit --audit-level=moderate` completed with zero vulnerabilities.
- Secret-pattern scan over the proposed lockfile and all readiness reports found no matches. No environment files, credentials, generated APK, or local routing data are part of this worktree diff.
- No new authorization or business-logic code was changed. Existing authorization evidence remains the prior local backend/QA evidence; the skipped integration inventory is listed separately, without treating unrun checks as passed.
- The emulator was started in read-only mode for diagnosis. It reported ADB offline and exited; no APK was installed and no virtual disk was wiped. Its log records saving the small `emulator-user.ini` configuration under the existing AVD directory.
## Phase 4 execution addendum — 2027-01-01

A fresh isolated PostgreSQL 17 QA environment was created for this run: container `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port `55433`, role `rebuild_qa_app` (non-superuser, no database/role creation privileges). Sixteen migrations were deployed. The guarded runner checked container/image/state/loopback port/volume, database and role identity, and migration status for each suite database. The existing demo database and previous QA databases were not used for fixtures.

All 14 PostgreSQL Vitest groups passed (77 tests, 0 failures, 0 skips); the connected browser QA group also passed. A test-only wait for the Projects heading fixed the user-switch navigation race. Local OSRM integration passed (1 file, 9 tests) using the preserved local routing dataset. Flutter analyze passed; Flutter widget tests passed (9/9); the Android debug APK built and was exercised on a newly created isolated API 37 emulator. UI acceptance covered login, session restoration, scoped project visibility, inventory, materials, driver empty state, QR lookup, offline lookup error, and logout. The scan input enablement was fixed with a widget regression test.

Current evidence update (2027-01-01): the connected PostgreSQL browser run passes synthetic BOQ PDF upload/list/download with byte integrity, invalid-file rejection, upload audit, cross-project denial, and no-read-role denial. Browser damage → recovery → waste remains NOT RUN. `apps/mobile` is present; Flutter 3.47.1 enforced-lockfile resolution and analysis passed, as did 9 tests. APK build is blocked because the isolated SDK lacks `windows-x64/vm_isolate_snapshot.bin`; ADB cannot initialize its `.android` directory, so mobile runtime/driver synchronization is NOT RUN. PostgreSQL QA passed 14 groups/77 tests plus browser; OSRM passed 9/9. Remote CI is green only on PR head `49c0743af6996faff9e31e571d85938f23d8e6db`; local uncommitted changes have no CI run. The complete 36-step scenario remains partial and PR #26 stays Draft. Physical GPS, external AI/push, paid routing and supplier integrations are unverified; forecasting remains `INSUFFICIENT_DATA` without valid history.

Current Phase 4 audit attempt:
pm.cmd --cache <temporary-cache> audit --audit-level=low --registry=https://registry.npmjs.org failed because this execution session could not reach the npm audit endpoint. The earlier zero-vulnerability result is historical and is not a current audit result.


## Latest sandbox recheck - 2027-01-01

The current backend and Web npm audit --json --registry=https://registry.npmjs.org requests both failed before receiving audit data because this session could not reach the public registry endpoint. No current vulnerability conclusion can be made from those attempts. The previous audit report remains historical. A regex-based scan of all 20 changed/untracked candidates found zero high-risk credential/token patterns; no environment or generated artifact path was among the candidates. No credentials were printed.
## Final execution recheck — 2027-01-01

Backend and Web `npm audit --audit-level=moderate` against `https://registry.npmjs.org` each reported 0 vulnerabilities. The acceptance and QA application roles are non-superusers with neither `CREATEDB` nor `CREATEROLE`. The seed-target suite passed 11/11; operational procurement and inventory grants remain project-scoped. Demo passwords and DB URLs were not added to tracked files. This is a dependency audit and scoped-access recheck, not a claim of a complete production security certification.
