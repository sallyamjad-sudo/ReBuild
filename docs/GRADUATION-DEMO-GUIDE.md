# ReBuild Graduation Demo Guide

Verified state: 23 December 2026. All projects, coordinates and activity described here are synthetic. Do not replay the completed purchase or transfer operations.

## Current data and workflows

The isolated database is PostgreSQL 17.12, `rebuild_demo` on `127.0.0.1:55432`. Full counts and fixture evidence are in [DEMO-DATA-VERIFICATION.md](DEMO-DATA-VERIFICATION.md).

- **Renovation Project (`DEMO-RENOV`)**: order `SYN-PROJECT-PO-20261223-01` is already `RECEIVED`, 120 `BLOCK-200` each from synthetic Supplier 5. Receipts total 118 usable, 1 damaged and 1 quarantined. Linked demand is `PARTIALLY_FULFILLED` at 118/120.
- **Residential Tower (`DEMO-TOWER`)**: synthetic weekly requests for 2 kg of `STEEL-REBAR-16` give requested demand `ESTIMATED`, 8 samples over 8/8 weeks; median 2 kg/week and 8.571 kg over 30 days. Consumption is also `ESTIMATED` from 8 existing events. These are demo statistics only.
- **Commercial Building (`DEMO-COMM`)**: demand forecast remains `INSUFFICIENT_DATA`, 0/8 weeks.
- **Transfer** `6deb3305-2a78-46b9-b5a4-23e3ed14ecd8` is already `COMPLETED`: 300 kg dispatched, 290 kg usable and 10 kg damaged received. It has no linked MaterialDemand. Do not describe it as demand fulfillment.

Earlier real React UI verification confirmed duplicate receipt-key retry returns the original receipt, an over-receipt is rejected with HTTP 409, and a Tower cross-project receipt is denied with HTTP 403. The existing PO and transfer are not live actions for the presentation.

## Accounts and scope

| Role | Email | Scope |
| --- | --- | --- |
| Demo Administrator | `jana@rebuild.demo` | Local demo administration |
| Demo Administrator | `sally@rebuild.demo` | Local demo administration |
| Project Manager | `demo.pm@rebuild.demo` | Tower and Commercial |
| Procurement Officer | `demo.procurement@rebuild.demo` | Renovation purchase/receipt |
| Approval Manager | `demo.approver@rebuild.demo` | Separate approval decisions |
| Inventory Manager | `demo.inventory@rebuild.demo` | Project inventory/logistics |
| Warehouse Operator | `demo.warehouse@rebuild.demo` | Warehouse/receiving operations |
| Driver | `demo.driver@rebuild.demo` | Driver shipment actions only |

Passwords live only in ignored `apps/backend/.env.demo-users.json`. The seed loads admin credentials from that local file and does not store them in tracked source. The forecast fixture's separate restricted PostgreSQL role credential is in ignored `.env.forecast-fixture`. Keep both files private.

## Start the web demo

Start Docker Desktop, then start only the existing local demo database (do not reset it):

```powershell
docker start rebuild-demo
```

Backend terminal:

```powershell
Set-Location 'C:\Users\A\Desktop\ReBuild\.final-graduation-readiness\apps\backend'
.\tools\start-demo-osrm.ps1
$env:PORT = '3004'
npm.cmd run start:dev
```

Frontend terminal:

```powershell
Set-Location 'C:\Users\A\Desktop\ReBuild\.final-graduation-readiness\apps\web'
$env:VITE_API_PROXY_TARGET = 'http://127.0.0.1:3004'
npm.cmd run dev -- --host 127.0.0.1 --port 5176 --strictPort
```

Open <http://127.0.0.1:5176/>. If a service port is occupied, identify its owner and stop only a known ReBuild process.

## Live walkthrough

1. Sign in as the Project Manager. Show Tower and Commercial project scope, inventory and analytics. Tower demand has synthetic historical evidence; Commercial correctly reports insufficient history.
2. Open Renovation procurement as Procurement Officer and show the existing received order and condition split. Explain that damaged/quarantined goods do not fulfill demand.
3. Show the maker/checker role separation. The Procurement Officer cannot approve its own request. Use the Approval Manager only for a suitable pending scenario; do not invent or replay a completed order.
4. Show the completed transfer and identify it as synthetic, completed, and not linked to a MaterialDemand. OSRM's 2.8137 km / 247.5 s estimate used a car profile; truck-specific routing is not verified.
5. Show forecast and anomaly endpoints as analytics examples. Do not claim real-world savings, prediction accuracy, or operational history.

## Flutter companion

Implementation and repeatable commands are in [apps/mobile/README.md](../apps/mobile/README.md). Flutter 3.47.1 analysis is clean, all 8 tests pass, and the debug APK builds from the enforced lockfile. The cloned AVD did not remain ADB-ready, so do not claim mobile emulator acceptance. The app has no camera scanner or GPS tracking.

## QA and limits

This session's fresh backend unit/E2E, web tests/build/lint and Prisma validate/generate passed. Backend and Web npm audits both passed with 0 vulnerabilities; the Web audit used the approved public npm registry and empty temporary npm configs. The user reports a later Windows PowerShell PostgreSQL QA run passed all 15 groups, including connected browser workflow; this agent did not rerun or inspect its raw output. See [FINAL-QA-DELIVERY.md](FINAL-QA-DELIVERY.md) for result provenance and the earlier Docker inspection failure.

Subsequent focused blocker-fix verification also passed Prisma validate, backend build/lint, 93 tests with 1 skipped, plus PostgreSQL Supplier Intelligence (2), project fulfillment (5), and surplus/shortage transfer-demand (2) tests on the isolated QA databases. These synthetic test records rolled back; the demo database was not touched.

## Latest acceptance worktree (2027-01-01)

This section records the separately verified graduation acceptance worktree. It supersedes the older startup ports above for this worktree only. PostgreSQL 17 is the existing container `rebuild-graduation-acceptance-4c8861925a57` on `127.0.0.1:55435`, database `rebuild_graduation_acceptance`, role `rebuild_graduation_app`, with 16 migrations. Do not run reset, migration, or seed commands during routine startup. Current verified URLs are backend health `http://127.0.0.1:3001/health/db` and Web `http://127.0.0.1:5174`.

The local credential file `apps/backend/.env.graduation-acceptance` is ignored. These commands import its values into the current PowerShell process without printing them, create a fresh process-local JWT secret, then start the backend:

```powershell
Set-Location 'C:\Users\A\Desktop\ReBuild\.local-main-sync-2026-12-24\apps\backend'
$docker = 'C:\Users\A\AppData\Local\Programs\DockerDesktop\resources\bin\docker.exe'
& $docker start rebuild-graduation-acceptance-4c8861925a57
foreach ($line in Get-Content -LiteralPath '.env.graduation-acceptance') {
  if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') {
    $name = $Matches[1]
    $value = $Matches[2].Trim()
    if ($value.Length -ge 2 -and (($value[0] -eq '"' -and $value[-1] -eq '"') -or ($value[0] -eq "'" -and $value[-1] -eq "'"))) {
      $value = $value.Substring(1, $value.Length - 2)
    }
    $null = Set-Item -Path "Env:$name" -Value $value
  }
}
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$bytes = New-Object byte[] 48
$rng.GetBytes($bytes)
$rng.Dispose()
$env:JWT_SECRET = [Convert]::ToBase64String($bytes)
$env:PORT = '3001'
npm.cmd run start:dev
```

In a second terminal, start Web against that API:

```powershell
Set-Location 'C:\Users\A\Desktop\ReBuild\.local-main-sync-2026-12-24\apps\web'
$env:VITE_API_PROXY_TARGET = 'http://127.0.0.1:3001'
npm.cmd run dev -- --host 127.0.0.1 --port 5174 --strictPort
```

The acceptance database already contains purchase order `SYN-ACCEPTANCE-PO-20270101-01` in `RECEIVED` status: 120 m3 of `CONC-C30`, with 110 usable, 5 damaged and 5 quarantined. Do not replay it. The eight synthetic emails and role scopes are listed above; passwords remain in the ignored local user file. The current 100 kg synthetic transfer is already completed, so do not replay it. The 10 kg damage report remains assessed with reuse clearance absent; disposal is pending a separate approval and evidence image. The current 36-step connected scenario and complete driver delivery flow are not accepted.

### Latest local operational continuation — 2027-01-01

The preceding paragraph describes the earlier state and is superseded for the damage and forecast records below. The existing purchase order and completed 100 kg transfer remain preserved; do not replay either transaction.

- The synthetic Tower 10 kg disposal request is now `APPROVED` and `COMPLETED` through the application, with a separate authorized Tower approver and an idempotent retry. Its 1×1 PNG is explicitly a workflow placeholder, not a site photograph or proof of physical disposal. No actual cost or proceeds are recorded.
- A separate synthetic 5 kg Tower recovery scenario is now `COMPLETED` through report, inspection, assessment, proposal, independent approval, start, evidence upload, verification, and completion. It used remaining usable stock and does not represent a real repair. Inventory conservation and one completion event were verified; actual cost remains null.
- The Tower `STEEL-REBAR-16` forecast has eight synthetic 2 kg weekly requests plus a separate 6 kg synthetic pulse. The repeatable seed was run twice and created no stock movements on its idempotent run. Demand is `ESTIMATED`; one request-volume anomaly is `HIGH`. Consumption/depletion remain `INSUFFICIENT_DATA` because issue history is absent.
- Sustainability results include evidence for 5 kg recovery and 10 kg waste. Avoided procurement, surplus diversion, transport emissions, and carbon savings remain `NOT_MEASURABLE`; no savings or emissions values are invented.

These are API-verified synthetic fixtures, not one completed end-to-end browser demonstration. The browser login/project-list check passed for a synthetic project manager, but the full 36-step browser sequence and mobile driver delivery/receipt acceptance remain incomplete. Exact database counts and record IDs are in [FULL_36_STEP_E2E_REPORT.md](final-readiness/FULL_36_STEP_E2E_REPORT.md).

### Fresh isolated acceptance run — 2027-01-02

The separate disposable PostgreSQL target `rebuild_graduation_acceptance` used container `rebuild-graduation-acceptance-3b225ebe73f8` and loopback port `55436`; its app role is non-superuser and its 16 migrations were applied after identity verification. The repeatable seed produced 3 projects, 5 sites, 3 warehouses, 15 materials, 5 suppliers, 3 BOQs, 19 material requests, 10 material demands, 15 inventory rows, 15 supplier offers and 5 commitments. The repeated seed preserved those counts.

The connected demonstration exercised scoped PM login, one eligible supplier comparison and approval, then an approved synthetic 120 kg transfer with reservation, driver API dispatch, simulated GPS arrival, and authorized Web receiving. The final receipt was 120 kg usable; replaying its request key did not duplicate the receipt. Source/destination stock remained 680 kg + 120 kg from 800 kg before transfer. This request has no linked MaterialDemand. Do not present it as demand fulfillment. The alternate route that was canceled before dispatch has no inventory movement.

The fresh run's forecasting result was `ESTIMATED` from synthetic weekly demand, while unsupported sustainability fields remained `NOT_MEASURABLE` and recovery/waste reported `INSUFFICIENT_DATA`. Do not claim prediction accuracy, savings, emissions reductions, physical GPS, or a physical delivery.

The 36-step run is not accepted. Passport verification was blocked during final recheck because Docker access was denied and the fresh API returned HTTP 500. A distinct older API/database was available on port 3003/55435 and was not substituted. Mobile integration returned 1 pass and 1 failure; the failed driver case's assertion detail was not retained. Do not replay the completed 120 kg transfer. The current debug APK artifact is local and unsigned; its SHA-256 is documented in the E2E report.
