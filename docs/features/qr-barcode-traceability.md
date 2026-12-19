# QR & Barcode Traceability

Traceability identifies a material batch or a single inventory stock record. A batch can span multiple locations. Each stock label stays with its stock record after a split or transfer. Individual physical items are outside the identification model. Codes identify recorded entities and do not independently prove authenticity, physical location, ownership, or structural safety.

## HTTP contract

All endpoints use bearer authentication and verified scope grants.

| Method and route | Purpose |
| --- | --- |
| GET /traceability/targets | Search authorized batches and stock by material, batch, company, project and location |
| GET /traceability/codes | Filtered, paginated code register |
| POST /traceability/codes | Issue one to twenty identifiers for batch or stock targets. Reuses the active code for the same type and target |
| GET /traceability/codes/:id | Scoped identifier detail and replacement references |
| POST /traceability/codes/:id/revoke | Revoke with a reason and preserve history |
| POST /traceability/codes/:id/replace | Issue a linked successor for the same target and type |
| GET /traceability/codes/:id/label | Download an authorized single or combined label |
| POST /traceability/scans | Resolve a code or validate a shipment context without inventory writes |
| GET /traceability/scans | Filtered recorded scan history |
| GET /traceability/passports/:kind/:id | Scoped material and operational history |
| GET /traceability/dashboard | Coverage, recent attempts and operational alerts |

Identifiers use opaque `RB1` payloads. The same format drives QR, Code 128, image decoding and manual entry. The local authenticated workspace can carry a payload in `?code=` through sign-in. Scanned text is never treated as a navigation URL.

Issue codes with an `items` array of `{ kind, targetId, type }`. Kinds are `BATCH` and `STOCK`. Types are `QR` and `BARCODE`. Revoke and replace take `{ reason }`. Labels return SVG by default. `combined=true` requires both active formats for the target. `symbol=true` returns the selected symbol as PNG.

Submit scans with `{ payload, requestKey, source, scanType, shipmentId?, locationId? }`. `requestKey` is a caller-generated UUID. Sources are `CAMERA`, `IMAGE`, `MANUAL`, `WEDGE` and `LINK`. Scan types are `LOOKUP`, `INVENTORY_CHECK`, `INSPECTION`, `DISPATCH`, `RECEIPT` and `TRANSFER`. Shipment contexts require a shipment reference to validate. `SUCCESS`, `DENIED` and `INVALID` describe the scan outcome. `reasonCode` provides a stable machine-readable explanation. Unknown and inaccessible identifiers return the same unresolved response. The same key and inputs reuse the audit event while re-evaluating current permissions and operational state. Changed inputs under an existing key produce HTTP 409. An actor can record 30 new scans per minute and up to 300 unresolved scans within 24 hours. An actor's next unresolved scan prunes that actor's unresolved records older than 30 days.

Traceability grants distinguish `read`, `scan`, `passport`, `generate`, `bulk`, `print`, `manage`, `history` and `alerts` under the `traceability.` prefix. Stock actions require the appropriate grants at the stock location. Issuing or changing a batch label requires company-wide authority. Passport sections additionally check corresponding domain grants. Both shipment endpoints must be visible for complete shipment and custody records. Read-only scan actions open existing Inventory, Inspection, Damage & Waste or Transfer Logistics flows. The original workflow still runs its authorization, approval and inventory checks before recording any operation.

## Identity and operational data

Migration `20261206110000_qr_barcode_traceability` extends `TraceabilityCode` and `ScanEvent` and adds `TraceabilityAttempt`. It enforces global uniqueness, exactly one target, same-company ownership, one active code per target and format, immutable identity, and linked replacement. Revoked identifiers remain available for audit. Unknown scan attempts store no raw text. The database preserves requests and operation references without treating scans as stock movements.

Passports use the current inventory availability calculation for on-hand, usable, quarantined, damaged, reserved and available quantities. Batch totals include only locations visible to the reader. Source stock, destination stock, the reservation and shipment each retain their own IDs. Shipment quantities show planned, dispatched, in transit and separately received usable, damaged and quarantined material. Damage history links to held quantities, persisted technical assessments, verified recovery, completed recycling or disposal, scoped reservation impacts, approvals and protected evidence. Missing supplier, dates or specifications remain unavailable.

The timeline projects existing source records and uses a stable event identifier plus timestamp for cursor pagination. Use `category`, `from`, `to`, `locationId`, `pageSize` and the returned `next` cursor. The custody view shows documented warehouse movements, dispatch and receipts, plus recorded technical handling. Scans, approvals, GPS and driver assignment remain separate. Older records can have gaps.

Dashboard coverage counts distinct authorized batch or stock targets with at least one active identifier of either format. Coverage describes present label status. The date window applies to scan outcomes and recent scans, and defaults to the past 30 days. Success rate divides successful attempts by all visible recorded attempts. An empty denominator produces an unavailable rate. Alert counts use the last 24 hours. `TRACEABILITY_INVALID_THRESHOLD` defaults to 5 and `TRACEABILITY_REVOKED_THRESHOLD` to 3. Contextual mismatches and unusable stock scans create review alerts. The shared inbox deduplicates notifications by alert type and scope per UTC day.

## Printing and scanning

Select one or more active identifiers in Codes & labels, choose separate or combined formats, and select **Preview selected labels**. Use the SVG for label printing and the PNG to test or share a single symbol. Print at actual size on a high-contrast surface and leave sufficient white space around each symbol. Scan the printed sample before preparing a batch of labels.

The scanner supports a webcam or mobile rear camera, local PNG and JPEG decoding, manual entry and keyboard-wedge scanners. Camera access requires localhost or HTTPS and browser permission. Image files are decoded in the browser and are limited to 8 MB and 24 megapixels, with a 6,000-pixel maximum edge. The camera stops after recognition. Confirm the read in the scanner to record the validation and show authorized actions. [bwip-js](https://www.npmjs.com/package/bwip-js) · [ZXing browser](https://github.com/zxing-js/browser)

## Isolated QA and tests

Use the existing local PostgreSQL instance on `127.0.0.1:15433`. The launcher checks the connection and selects `rebuild_matching_qa` for acceptance or `rebuild_test_db` for tests. In `apps/backend`, run the following with the existing local `.env` configuration.

```powershell
node --env-file=.env tools/matching-database.mjs acceptance migrate
node --env-file=.env tools/matching-database.mjs acceptance traceability-demo
npm run build
$env:PORT = '3020'
node --env-file=.env tools/matching-database.mjs acceptance serve
```

For the local QA runtime keep Web Push unconfigured. In a second terminal in `apps/web`, set `$env:VITE_API_PROXY_TARGET = 'http://127.0.0.1:3020'` and run `npm run dev -- --host 127.0.0.1 --port 5179 --strictPort`. Open `http://127.0.0.1:5179/traceability`. The ignored `apps/backend/.env.traceability-demo.json` contains the local account and scenario references. The fixture reuses compatible Damage & Waste QA data. It leaves existing damage history and stock balances intact.

The prepared QA company `Damage QA 23be5a2b` includes the completed passport for report `DMG-7A23A4D1C0C1`, with 93 kg usable. The separate transport demonstration dispatched 8 kg and received 4 kg usable and 1 kg damaged, leaving 3 kg in transit. It has separate source and destination stock labels. The QA credentials file can be opened locally to retrieve the operator and restricted accounts.

- As the operator, open the completed damage batch's passport, check each persisted recovery and waste outcome, and compare the balances with Inventory.
- Generate both formats on a batch and a separate stock label. Preview and download the combined label, then scan each PNG and enter a payload manually. Check that the two batch formats resolve to the same passport and the stock label resolves to the selected location.
- From the existing shipment, compare a matching dispatch or receipt scan with a different batch and a different location. After an authorized receipt, compare the split batch's visible locations and separate stock identities. Review custody and action links.
- On a separate tagged stock, record a scan, revoke the label and issue a replacement. Review the original history and the successor. Use the observer, restricted, other-site and outside-company logins to check access.
- Test camera enable, stop and permission-denied behavior on localhost. For a physical phone use a secure deployment. PNG decoding is covered independently of physical camera and printer availability.

```powershell
node --env-file=.env tools/matching-database.mjs test migrate
node --env-file=.env tools/matching-database.mjs test test --no-file-parallelism
node --env-file=.env tools/matching-database.mjs test http --no-file-parallelism --exclude '**/app.e2e-spec.ts'
```

Run `npm test` and `npm run build` in `apps/web`. The backend label test decodes generated PNGs and the embedded symbols in the actual printable SVG. HTTP integration tests use isolated PostgreSQL and real login, approval, inventory, transfer, damage and notification routes.

## Future consumers

Authorized consumers can use the passport's stable material, batch, stock and location IDs. Surplus and shortage analysis can use the inventory breakdown and committed quantities. Transfer-vs-purchase optimization and BOQ can join authorized reservation, request and shipment references. Supplier intelligence can use the persisted batch supplier when present. Sustainability consumers can use verified recovery and completed waste outcomes separately by unit. Analytics and anomaly detection can use scoped scan audit rows and reason codes. Current data has no universal procurement-line reference, certified chain-of-custody assertion, or complete history for older inventory. Each consumer should preserve existing source authorization and model those gaps explicitly.
