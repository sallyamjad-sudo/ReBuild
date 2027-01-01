# CI Verification Report

Latest remote main at review: 91a1e0c740a70588a3fab3b5bd1a46b19c8528fb. GitHub API reported 25 total PRs, all merged, no open PRs, and zero workflow runs on main. Remote CI has no result to mark passed for this commit.

The repository workflow .github/workflows/ci.yml runs on PRs targeting main. It uses read-only repository permissions and pinned checkout/setup action commits. It runs:

- Backend npm ci, Prisma validate/generate, build, lint, and unit tests.
- Web npm ci, build, lint, and tests.
- Flutter 3.47.1 locked dependency resolution, analyze, and tests.
- Git diff hygiene and obvious secret/path checks.

The workflow does not run PostgreSQL QA or backend HTTP/E2E. PostgreSQL QA passed locally against the allowlisted isolated container. Main has no push trigger; history-only main merges did not trigger Actions.

## Local results

Backend and Web equivalents passed on the verified main source tree. Backend unit totals: 460 passed, 21 skipped. HTTP/E2E totals: 79 passed, 57 skipped. Web: 55 passed. Flutter 3.47.1 enforced lockfile resolution, analysis, and tests passed locally (8 tests); the Android debug APK also built.

## Phase 2 GitHub API check

The unauthenticated public Actions API returned two successful PR workflow runs:

| Run | Commit | Jobs |
| --- | --- | --- |
| [51442170256](https://github.com/sallyamjad-sudo/ReBuild/actions/runs/51442170256) | `cc9b14b6ac84d3a62f83ab0c372ddf6327f64fc5` | Backend, Web, Flutter, and Git/secret hygiene: all success |
| [51445491949](https://github.com/sallyamjad-sudo/ReBuild/actions/runs/51445491949) | `386f9da9529314785b9baabc4756fc53e229a9dc` | Backend, Web, Flutter, and Git/secret hygiene: all success |

Neither run targets current `main` (`91a1e0c740a70588a3fab3b5bd1a46b19c8528fb`). The workflow has only a `pull_request` trigger, no `push` trigger. Thus absence of a `main` run is explained by event configuration; those two successful runs do not verify the current local stabilization diff. The read-only repository Actions-settings API returned HTTP 401, so repository-level enablement and branch-protection requirements could not be inspected. No authenticated GitHub session was available. The stabilization branch remains local and unpushed.

## Phase 3 local CI change

Added a `push` trigger for `main` and made the hygiene job choose the PR base SHA or push `before` SHA, with a parent-commit fallback for a zero/empty before value. Prettier parsed and checked the workflow successfully; `git diff --check` passed. `actionlint` and a YAML module were not installed. This local workflow change has not been pushed and therefore has no GitHub run.

The requested PostgreSQL service, migration/seed, DB integration, and HTTP/E2E jobs were **not added**. The current guard binds tests to Docker-inspected names, loopback ports, volumes, database names, and a restricted role. Adding a hosted service requires a separate CI identity path and per-suite databases; changing that without a runnable Docker/PostgreSQL test environment would leave the safety-sensitive runner unverified. The 77 database tests therefore remain outside configured remote CI.
## Phase 4 execution addendum — 2027-01-01

A fresh isolated PostgreSQL 17 QA environment was created for this run: container `rebuild-qa-v2-a49ffb3d335b`, database `rebuild_qa_v2`, loopback port `55433`, role `rebuild_qa_app` (non-superuser, no database/role creation privileges). Sixteen migrations were deployed. The guarded runner checked container/image/state/loopback port/volume, database and role identity, and migration status for each suite database. The existing demo database and previous QA databases were not used for fixtures.

All 14 PostgreSQL Vitest groups passed (77 tests, 0 failures, 0 skips); the connected browser QA group also passed. A test-only wait for the Projects heading fixed the user-switch navigation race. Local OSRM integration passed (1 file, 9 tests) using the preserved local routing dataset. Flutter analyze passed; Flutter widget tests passed (9/9); the Android debug APK built and was exercised on a newly created isolated API 37 emulator. UI acceptance covered login, session restoration, scoped project visibility, inventory, materials, driver empty state, QR lookup, offline lookup error, and logout. The scan input enablement was fixed with a widget regression test.

Current evidence update (2027-01-01): the connected PostgreSQL browser run passes synthetic BOQ PDF upload/list/download with byte integrity, invalid-file rejection, upload audit, cross-project denial, and no-read-role denial. Browser damage → recovery → waste remains NOT RUN. `apps/mobile` is present; Flutter 3.47.1 enforced-lockfile resolution and analysis passed, as did 9 tests. APK build is blocked because the isolated SDK lacks `windows-x64/vm_isolate_snapshot.bin`; ADB cannot initialize its `.android` directory, so mobile runtime/driver synchronization is NOT RUN. PostgreSQL QA passed 14 groups/77 tests plus browser; OSRM passed 9/9. Remote CI is green only on PR head `49c0743af6996faff9e31e571d85938f23d8e6db`; local uncommitted changes have no CI run. The complete 36-step scenario remains partial and PR #26 stays Draft. Physical GPS, external AI/push, paid routing and supplier integrations are unverified; forecasting remains `INSUFFICIENT_DATA` without valid history.
Current Phase 4 audit attempt: `npm.cmd --cache <temporary-cache> audit --audit-level=low --registry=https://registry.npmjs.org` failed because this execution session could not reach the npm audit endpoint. The earlier zero-vulnerability result is historical and is not a current audit result.
Remote CI evidence: an earlier PostgreSQL job failed with Prisma P1000 because the bootstrap SQL was sent to `docker exec` without interactive stdin, so the SQL here-document was not consumed and the application role was never created. The workflow now uses `docker exec -i` and verifies the restricted role both inside PostgreSQL and through the exact URL handed to subsequent steps. A later run failed earlier during `npm ci`: `onnxruntime-node` attempted to fetch optional CUDA provider packages from NuGet and timed out on an Ubuntu runner with no CUDA device. Backend dependency installation now sets `ONNXRUNTIME_NODE_INSTALL=skip`; the npm package bundles the CPU runtime and hosted jobs do not use CUDA. These corrections are committed but their remote checks are not yet complete.
Remote CI success: PR #26 head `65fc9bae4f8e6b4067b9f7ddb9b35ddb2394c979`, workflow run `53049455129`. All five checks completed successfully: Backend checks, Web checks, Isolated PostgreSQL and browser acceptance, Flutter analysis and widget tests, and Git and secret hygiene. The PostgreSQL job applied migrations, ran all 14 DB Vitest groups (77 passed, 0 skipped), then passed the connected browser workflow. The PR remains a draft because the separate 36-step acceptance is still partial.

## Current PR #26 API check — 2027-01-01

The public GitHub API reports PR #26 open and Draft, base `main` at `91a1e0c740a70588a3fab3b5bd1a46b19c8528fb`, source head `49c0743af6996faff9e31e571d85938f23d8e6db`, and `mergeable=true`. Five checks succeeded on that exact remote head in [workflow run 53051079155](https://github.com/sallyamjad-sudo/ReBuild/actions/runs/53051079155): Backend checks, Web checks, Isolated PostgreSQL and browser acceptance, Flutter analysis and widget tests, and Git and secret hygiene. The PR had zero reviews and zero review comments. The unauthenticated branch-protection endpoint returned HTTP 401, so its required-review settings could not be inspected.

Local seed and browser-QA modifications described in the current execution report are uncommitted and are not included in that remote run. They require a reviewed commit, push, and new exact-head CI results. PR #26 remains Draft; do not merge or release based on the prior run.


## Latest sandbox recheck - 2027-01-01

Local checks passed: backend unit 471/21 skipped, backend HTTP/E2E 79/57 skipped, backend build/lint, Prisma validate/generate, 26 seed/database guard tests, and Web 55 tests plus lint/build. These local results are for the current uncommitted tree and have no remote CI run. A direct git ls-remote and unauthenticated GitHub API request both failed to connect to GitHub port 443, so PR #26 state, current remote refs, and current CI could not be refreshed in this session. The last verified PR head and Actions run documented above remain historical.
## Final execution recheck — 2027-01-01

At the time of this recheck, PR #26 is open and Draft at head `49c0743af6996faff9e31e571d85938f23d8e6db`, targeting main `91a1e0c740a70588a3fab3b5bd1a46b19c8528fb`. GitHub reports it mergeable, with zero reviews. Five checks passed on that older head; no CI result exists yet for the local uncommitted changes. Keep the PR Draft until the new head has passing checks and required human review.

## Latest verified PR #26 run — 2027-01-01

The browser QA check was corrected after Actions run `53161691659` exposed a Playwright response-body race during approver login navigation. The UI login and cross-project 403 assertion remain; the test now obtains a fresh token through the real auth API instead of reading a response body after navigation.

Commit `0d54e2443e8ada6994734268114b5d88aaca03e8` (parent `b1f26319fb255340c20e2680cf726b6829346d1f`) is pushed to `feature/final-e2e-stabilization`. PR #26 remains open and Draft, targets main `91a1e0c740a70588a3fab3b5bd1a46b19c8528fb`, and has zero reviews. Exact-head GitHub Actions run [53165466923](https://github.com/sallyamjad-sudo/ReBuild/actions/runs/53165466923) completed successfully on this commit: Backend, Web, Git and secret hygiene, isolated PostgreSQL/browser, and Flutter analysis/widget tests all passed. The Flutter job also built the Android debug APK; it did not test an emulator.

The guarded local QA runner verified the isolated PostgreSQL 17 target before tests, then passed all 14 PostgreSQL Vitest groups (77 passed, 0 failed, 0 skipped) and the connected browser workflow. The full 36-step scenario remains partial because mobile synchronization was not run on an ADB-ready device and forecasting correctly reports `INSUFFICIENT_DATA`. Keep the PR Draft and do not merge or publish a stable release until the remaining acceptance and approval gates are satisfied.

The documentation follow-up commit `847f69cb88c343f404cf6b8c0db38a482e9a7273` also passed all five CI jobs in [run 53166383814](https://github.com/sallyamjad-sudo/ReBuild/actions/runs/53166383814). The refreshed feature and 36-step matrices now record the connected-browser damage/recovery/waste results while retaining the mobile-runtime and full-scenario blockers.
