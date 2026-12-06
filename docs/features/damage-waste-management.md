# Damage & Waste Management

The workspace uses the existing inventory location scope and effective role grants. A central warehouse is company scoped. Project warehouses and sites inherit their verified project and site scope. The API derives company, project, material, batch, unit and actor from the stock and authenticated session.

## HTTP contract

All routes require the existing bearer session. Quantities are positive decimal strings with up to three places, except successful recovery quantity, which may be zero. Costs are optional decimal amounts with up to two places in one explicitly selected currency per operation. Mutation request keys are caller-supplied UUIDs. An identical retry returns the current case, and differing payloads with the same key conflict. Invalid input returns 400, inaccessible record IDs return 404, missing action authority returns 403 and stale states or unavailable quantities return 409.

| Method and path | Request and result |
| --- | --- |
| GET /damage-waste | Scoped case page, unit and currency summaries, operational alerts, and creation capabilities. Filters include company, project, location, material, batch, reason, status, date range, search and pagination. |
| GET /damage-waste/stock | Scoped searchable stock selector for reporters. Returns physical condition balances, eligible unclaimed stock and a reservation warning preview. |
| GET /damage-waste/reports/:id | Case, outcomes, technical findings, approval references, authorized evidence, reservation impacts, timeline and capabilities. |
| POST /damage-waste/reports | Stock, source (USABLE, QUARANTINED, DAMAGED), quantity, reason, description, optional verified inspection ID and request key. |
| POST /damage-waste/receipts/:id/report | Link an eligible historical physical damaged receipt once. |
| POST /damage-waste/reports/:id/actions | Request key, action and action-specific fields documented below. |
| POST /damage-waste/reports/:id/evidence | Multipart image with stage, optional operation ID and description, and request key. |
| GET /damage-waste/reports/:id/evidence/:evidenceId | Private validated PNG when the caller can access both the case and its evidence. |
| PATCH /damage-waste/companies/:id/alerts | Company-scoped alert policy with windowDays, repeatCount and assessmentHours. |
| POST /approvals/requests/:id/decisions, /cancel or /skip | Existing approval engine entry points for Damage Disposal requests. |


### Actions

| Action | Required data | Authority |
| --- | --- | --- |
| START_INSPECTION | Case in Reported | damage.assess |
| ASSESS | condition, quantity, findings, operations, optional recommendations, reuseCleared, restrictions and alternativeApplication | damage.assess |
| COMPARE | assessmentId, quantity, currency, estimates keyed by operation | damage.propose |
| PROPOSE_RECOVERY | assessmentId, type, quantity, currency, optional estimatedCost, notes, decisionRunId and selectionReason | damage.propose |
| PROPOSE_WASTE | assessmentId, type, quantity, currency, reason, optional estimatedCost, estimatedProceeds, handlingDetails, decisionRunId and selectionReason | damage.propose |
| APPROVE_RECOVERY / REJECT_RECOVERY | operationId, reason on rejection | damage.recovery.approve |
| START_RECOVERY | operationId | damage.recovery.complete |
| VERIFY_RECOVERY | operationId, successful quantity, verificationNotes, verification evidence for positive recovery | damage.recovery.verify |
| COMPLETE_RECOVERY | operationId, notes, optional actualCost | damage.recovery.complete |
| COMPLETE_WASTE | operationId, handlingDetails, waste completion evidence, optional actualCost and actualProceeds | damage.waste.complete |
| CANCEL_RECOVERY / CANCEL_WASTE | operationId and reason | damage.recovery.complete / damage.waste.complete |
| CANCEL_REPORT | Cancellation reason | damage.report |

All case actions also require damage.read in the location scope. Reading evidence requires damage.evidence in that scope. Upload additionally requires the authority for the stage. Each attachment uses one multipart request, with a request key, stage, optional description and the linked operation ID for stages other than INITIAL. The workspace accepts multiple selections and uploads each independently. Settings changes require damage.alerts.manage and damage.read at company scope. The seed provisions permission definitions. Assign them to company roles with the normal role assignment workflow.

## Inventory and lifecycle

ReBuild uses InventoryStock as the balance authority. A managed report owns a quantity in either quarantined or damaged stock. Reporting usable inventory writes a paired adjustment debit and credit and preserves total physical on-hand. Reporting existing affected inventory claims only its remaining unheld balance. Open historical reports without known condition ownership restrict generic claims from existing affected stock until the affected material is reconciled. An early manual cancellation releases report ownership and leaves the material in its current nonusable condition. An inspected case or an automatically linked receipt cannot be cancelled through the case API.

Report mutations share Serializable transactions and write-lock the existing stock row, even when a change only allocates assessment capacity. This forces simultaneous writers to re-read their inputs if the stock changed. The existing database balance revision advances when a physical balance changes. A PostgreSQL hold guard prevents reductions below report-owned condition balances. Stock adjustments and inspection reconciliation also check the hold before writing. Project lifecycle policy governs initiation and settlement, and the existing closure checker includes in-progress and verified recoveries. Immutable case events record each actor, quantity, related operation and movement references. Inventory movements also use the shared audit log.

One report can hold multiple immutable assessments. The sum of assessed quantities cannot exceed the report. Recovery and waste share each assessment’s available capacity. Pending or approved operations reserve their proposed quantity. Rejected and cancelled operations release their allocation. A completed partial recovery consumes only its verified successful portion and reopens assessment capacity for the remainder. A zero-success verification records the result and releases the proposed allocation. Report resolution requires documented completed outcomes covering the entire reported quantity.

| Condition | Permitted outcome categories |
| --- | --- |
| Usable | Return to stock, alternative use |
| Recoverable | Repair, reprocess, alternative use, recycling, disposal |
| Recyclable | Recycling, disposal |
| Unusable | Disposal |

The technician must explicitly authorize permitted options and clear reuse. Inactive catalog items and expired batches cannot enter usable stock through recovery. Put verification instructions in Recommendations and application limits in Restrictions. An existing note that only says technical verification is required before return to stock leaves authorized recovery options eligible. Other restriction text and an approved alternative application block unrestricted recovery. Alternative use requires a documented approved application. Verification and completion can record the restricted outcome while keeping it protected in its current condition. Applying, transferring or disposing of restricted material after that outcome requires a future restricted-stock execution workflow.

Recovery approval is a dedicated technical authorization with a separate permission and an approver other than the proposer. Starting processing or approving an operation leaves balances unchanged. Verification requires a technician and photographic evidence for positive quantities. A separately authorized completion posts only successful unrestricted quantities to usable inventory.

Waste requires an eligible assessment and an active DAMAGE_DISPOSAL workflow. The workflow accepts an immutable waste record and uses existing stages, approver permissions and separation of duties. Approval execution status records successful application of the authorization. Actual removal has its own endpoint, actor, evidence, costs, timestamp and single DISPOSAL ledger movement. Reject or cancel a pending request in Approvals, or cancel an approved operation before physical removal. Direct historical waste records without assessments remain historical. New standalone disposal is handled through a damage report and a technical assessment before proposing waste.

## Reservations and confirmed transport damage

The transaction preserves commitments that fit the post-quarantine usable balance. It reduces standalone holds first, then unreserved allocation capacity, then reservations backed by allocations if needed. Within eligible reservations it releases lower-priority demand first, starting with the newest reservation at the same priority. It retains full releases as RELEASED rows and records before and affected quantities for reductions. Allocation changes have individual audit events. Affected request owners and project managers receive scoped in-app notifications. The case links to the existing request and matching workspace for a new run. The matching confirmation route rechecks current stock and commitments. Transfer preparation and dispatch validate the backing reservation and transfer quantity with current data.

A physically confirmed damaged receipt automatically creates one linked case in the same transaction as the existing receipt and damaged stock addition. The case retains the transfer and receipt references, destination batch and stock, and the actual damaged quantity. Repeated HTTP receipt requests reuse the receipt key. Existing receipts can be linked through the historical endpoint when the batch, destination, receipt quantity and remaining damaged stock can be verified. Ambiguous claims or intervening damaged removals require reconciliation. GPS arrival and in-transit quantities produce no damage case.

## Decision support and metrics

The comparison is deterministic. It filters options by the assessment’s permitted operations, technical clearance, material expiry, restrictions, application, remaining capacity and operational scope. Estimates use user-entered inputs in a single currency and compatible quantity unit. Each option accepts estimated incremental cost, attributable total benefit and expected processed quantity. For recovery, the benefit is replacement or reuse value. For recycling, it is expected proceeds. Disposal has zero benefit. Net value equals benefit minus incremental processing and handling costs. An estimated repair value of 40 ILS and cost of 13 ILS yields 27 ILS net. A recycling estimate of 11 ILS proceeds and 5 ILS cost yields 6 ILS net.

Unknown inputs remain unavailable, and the comparison shows missing fields. A recommendation or tie appears only when every eligible option has its required estimates. A persisted run records inputs, results, exclusion reasons and the actor. If the eligibility rules produce a different result, the case marks the saved comparison as out of date and a linked proposal requires a fresh comparison. An authorized user may choose a different eligible option and explain the choice when it differs from the linked recommendation. Comparison does not change stock or authorize an outcome.

The overview counts open cases and cases with unassessed quantity. Quantities are grouped by the material base unit. Cancelled cases are omitted from impact totals. Quarantined and damaged cards show ownership associated with open cases, and the restricted outcome shows completed alternative-use stock separately. Diversion equals completed unrestricted recovery plus recycling divided by total completed processed quantity, including separately held restricted outcomes, multiplied by 100. The rate is unavailable when there is no documented completed quantity. Financial amounts aggregate by currency. Actual costs and proceeds are separate from the latest per-assessment recommended estimate and use recorded values only.

Default alerts flag three reports in 30 days by material/location or batch, assessment backlog after 48 hours, reservation impact and operations awaiting action. Alerts show supporting cases, threshold, observed value and review action. Company settings control the time window, repeat count and assessment age. Repeated-damage notifications deduplicate by scoped material/location or batch/location and time bucket. Historical exposure data is unavailable, so the historical damage-rate field returns INSUFFICIENT_DATA.

## Evidence and notifications

The local evidence store uses private PostgreSQL byte storage separate from metadata and is accessed through an injectable store. A failed transaction rolls back both metadata and image bytes. Attachment IDs are UUIDs and only authorized authenticated routes retrieve image content. Filenames are display metadata. Responses disable shared caching and MIME sniffing. Uploads accept validated noninterlaced 8-bit RGB/RGBA PNG originals at the API. The browser converts supported photos to PNG and strips camera metadata. The backend validates CRCs, dimensions and decoded scanlines, caps decompression, strips ancillary chunks and re-encodes the PNG. Defaults are 5 MiB, 4,096 pixels per dimension, 12 million pixels total and 30 photos per report. DAMAGE_EVIDENCE_BYTES, DAMAGE_EVIDENCE_DIMENSION and DAMAGE_EVIDENCE_COUNT allow smaller file limits and dimensions and a count up to 100. Production object storage can implement the same store boundary with private objects, transactionally recorded attachment metadata and an orphan cleanup policy.

The shared Notifications module delivers reports, technical work, reservation impacts, approval requests and decisions, verification, completions, resolution and repeat alerts. Recipients meet the relevant scope and permission checks. Transition keys deduplicate notifications inside the write transaction. Approval notifications land in the existing inbox, impact notifications link to the affected request, and other notifications link to case detail. Local QA uses persistent in-app notifications without Web Push setup.

## Isolated QA

From apps/backend, use the local launcher. It requires PostgreSQL on 127.0.0.1:15433 and verifies the database name before starting a command. The demo command creates a new isolated QA company and writes generated role credentials to the ignored .env.damage-demo.json file. Use a local editor to read them.

```powershell
node --env-file=.env tools/matching-database.mjs acceptance migrate
node --env-file=.env tools/matching-database.mjs acceptance damage-demo
npm run build
$env:PORT = '3018'
$env:TRANSFER_DEMO_ENABLED = 'true'
node --env-file=.env tools/matching-database.mjs acceptance serve
```

From apps/web, use the existing Vite proxy.

```powershell
$env:VITE_API_PROXY_TARGET = 'http://127.0.0.1:3018'
npm run dev -- --host 127.0.0.1 --port 5177 --strictPort
```

1. Sign in as **operator**. Open [Damage & Waste](http://127.0.0.1:5177/damage-waste). Find batch A-STEEL and report 20 kg. The balance should show 80 usable and 20 quarantined. Attach a local photo identified as demonstration evidence.
2. Sign in as **technician**. Start inspection and record 5 kg usable (return to stock), 8 kg recoverable (repair and recycling), 4 kg recyclable and 3 kg unusable (disposal). Explicitly clear technical reuse for the first two portions. Add assessment evidence.
3. As **operator**, compare the repair/recycling options with 40 ILS value, 13 ILS repair cost, 11 ILS proceeds and 5 ILS recycling cost. Supply each option's expected quantity. Submit the recovery and waste proposals.
4. As **approver**, approve recovery in the report and the two waste requests in [Approvals](http://127.0.0.1:5177/approvals). The authorization should leave stock balances unchanged. As **operator**, start processing. As **technician**, attach verification photos and verify the successful amounts. As **operator**, confirm both recoveries and attach waste completion evidence before confirming removal. Check that the final balance is 93 kg usable, zero quarantined and zero damaged. The case should be resolved with 7 kg removed.
5. On batch B-RESERVE, report 30 kg from 100 kg usable with an 80 kg reservation. Check that 70 kg usable remains, 10 kg is released, the request link opens the existing matching workflow, and the notification bell shows the impact.
6. Open the fixture's shipment using the `transport` request-item ID in `.env.damage-demo.json` at `/transfer-logistics/<request-item-id>`. As **operator**, select the C-TRANSFER hold and prepare the shipment. As **approver**, approve it. As **operator**, prepare for dispatch, dispatch, mark arrival and confirm a partial damaged receipt. The destination case is linked from the shipment. Retrying the same receipt key returns the existing receipt.
7. Sign in as **observer**, **other-site**, **outside-company**, or **restricted** to check the configured role and scope boundaries. Repeat reports for the same material at the staging yard to trigger the demo threshold of two cases.

Automated checks from apps/backend use the existing isolated test database. The damage HTTP fixture creates uniquely named disposable companies and synthetic PNGs. It does not use any development database.

```powershell
node --env-file=.env tools/matching-database.mjs test migrate
node --env-file=.env tools/matching-database.mjs test test --no-file-parallelism --testTimeout 25000
node --env-file=.env tools/matching-database.mjs test http --no-file-parallelism --testTimeout 30000 --exclude '**/app.e2e-spec.ts'
```

## Data contracts and limitations

The additive migrations introduce report ownership and origins, evidence metadata and private image bytes, technical constraints, approval and financial references, assessment comparison history, lifecycle events, reservation impacts, alert settings and user-facing case codes. Existing rows retain their prior identifiers and data. The migrations are `20261206100000_damage_waste_management`, `20261206101000_damage_stock_holds` and `20261206102000_damage_case_codes`. Inspection findings can originate a report independently of the count discrepancy workflow. Technical findings are immutable after creation, so assessment corrections require a future supersession workflow.

Future Analytics & Sustainability consumers can join Company and project/location scope to DamageReport, InventoryStock, MaterialBatch and Material. Use assessed condition and the completed MaterialRecovery or WasteRecord statuses with completedAt, verifiedQuantity, affected quantity and Material.baseUnit. Join ledger entries through StockMovement.referenceId and events by case or operation. Costs and proceeds are explicit nullable values by currency. Pending, rejected and cancelled outcomes must be excluded from confirmed impact. Restricted alternative-use quantities require their own category.

Future traceability lookups can use the stable inventory stock, batch, report, assessment and operation IDs. Use the same authenticated scoped evidence route and retain visibility checks for case history and image files. QR and ScanEvent identifiers can lead to a scoped lookup without publishing evidence references.
