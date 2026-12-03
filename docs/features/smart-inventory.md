# Smart multi-site inventory

Open **Inventory** from the ReBuild workspace after signing in. Company and project selectors show authorized scopes. A project selection includes its sites and project warehouses. The company view also includes central warehouses.

## Balances and eligibility

- Physical on hand is usable plus quarantined plus damaged.
- Free is usable less total allocation quantity and active standalone reservations. Active reservations inside an allocation reduce that allocation’s remaining balance once. The reserved column includes both reservation types. An ACTIVE reservation stays protected until the reservation lifecycle changes its status.
- Available is free stock that passes batch, material, location, project, expiration and integrity checks. Inconsistencies retain their signed free balances and raise an alert. Ineligible stock contributes zero availability and stays visible in history.
- Every amount is a decimal in the material’s base unit. The overview groups compatible units separately. The older `GET /inventory-stock/summary` returns its numeric totals when a single unit can be represented exactly, returns zero for empty scope, and returns null for mixed units or amounts that cannot round-trip safely. Its `byUnit` breakdown is exact.
- Batch expiry is date-only in UTC. An expiry date is valid through the end of that UTC day. Alerts cover the next 30 calendar days, including today. Stock with a positive balance and no recorded movement for 90 days is flagged using the stock update time when movement history is missing.
- A configured minimum is checked against available quantity at a material/location pair. Entering zero removes the threshold. A threshold can exist before any stock. A stocked, active material/location pair with zero availability also raises an out-of-stock alert.
- FIFO uses the oldest recorded receipt for the batch at the location and falls back to the batch receiving date. FEFO uses the earliest valid expiry. Unknown ranking dates sort last. Receipt date and stock ID break ties. Recommendations show coverage and create no stock commitments.
- The map shows available quantities for the selected material. Distances are Haversine straight-line estimates. Supplying a reference point is optional. Device location is requested only by its explicit button and remains in the current view. The existing basemap consent controls external tile requests.

## Permissions and writes

Inventory uses existing company, project and site grants through `AuthorizationService`. The context endpoint lists capabilities per location. Movement lists require permission at both present endpoints. Company batch metadata requires company-level batch permission. Supplier choices and batch ownership checks use the same company. Legacy batch ownership remains available through compatible supplier, stock-location and creation-audit evidence.

Grant only the appropriate permissions via active roles and scoped assignments:

| Permission | Action |
| --- | --- |
| `inventory_stock.read` | Stock, dashboard, alerts, map and general reports |
| `inventory_stock.create` | Register stock records and opening receipt destinations |
| `stock_movement.read`, `stock_movement.create` | Read movement history or receive and issue stock |
| `inventory.adjust` | Adjust condition balances with a reason |
| `inventory.threshold.manage` | Set thresholds within an authorized location |
| `inventory.inspection.read` | Read count history and discrepancy reports |
| `inventory.inspection.count` | Record a physical count |
| `inventory.inspection.review` | Apply or dismiss a count, with `inventory.adjust` also required to apply |
| `material_batches.read`, `material_batches.create`, `material_batches.update` | Company batch operations |
| `inventory.catalog.manage` | Shared catalog writes, with company scope and deployment designation |

Set `INVENTORY_CATALOG_ADMIN_IDS` on the API service to a comma-separated list of trusted user UUIDs with a company-level `inventory.catalog.manage` grant. The shared catalog is deployment-wide. The permission seed creates definitions and leaves role grants to the deployment administrator. Category attribute assignments enforce material specifications and support required, numeric, boolean, text and enumerated values. A legacy enum with no configured options accepts text. The required flag can be enabled after active materials have the attribute.

A new movement requires a client-generated UUID in `requestKey`. Retry the same payload and key after a timeout. Reusing the key with different parameters returns a conflict. Zero-balance registration supports the same retry pattern on `POST /inventory-stock`. Opening balances are recorded as receipt movements. The generic issue operation blocks all stock with active reservations or positive allocations. Receipt, issue, adjustment, registration and count writes use scoped authorization and project lifecycle checks. Receipts can record expired stock only as quarantined or damaged, and generic issue and new reservations reject expired batches.

Counts retain recorded and observed usable, quarantined and damaged quantities. Matching counts are complete when recorded. Discrepancies require review. Reconciliation compares the recorded balance revision before applying, checks current protected quantities, and writes one immutable adjustment movement per changed condition. A stale count can be dismissed and replaced. An unresolved count appears in the existing project closure checks. Audit entries record the actor, reason and balances. Review is the explicit integration point for a future approval system.

## API routes

| Route | Purpose |
| --- | --- |
| `GET /inventory/context` | Authorized companies, projects, locations and action capabilities |
| `GET /inventory/overview` | Counts, unit and material breakdowns, location comparisons, alerts, movements and timestamps |
| `GET /inventory/stock`, `GET /inventory/stock/:id` | Stock search and balance detail |
| `GET /inventory/map` | Material availability, ranking and locations missing coordinates |
| `GET /inventory/recommendations` | FIFO or FEFO recommendation for a requested quantity |
| `GET /inventory/movements` | Scoped movement history |
| `PUT /inventory/thresholds` | Set or remove a material/location minimum |
| `GET /inventory/inspections`, `POST /inventory/inspections`, `POST /inventory/inspections/:id/review` | Count and reconcile |
| `GET /inventory/export` | Authorized CSV content in a JSON envelope for authenticated browser download |
| `POST /stock-movements` | Receipt, issue, or adjustment using `requestKey` |
| `GET /material-batches/suppliers?companyId=…` | Active supplier options for authorized company batch creation |
| `GET /material-categories/attributes`, `POST /material-categories/attributes`, `PUT /material-categories/:id/attributes` | Shared attribute definitions and category assignments |

Stock filters include `q`, `companyId`, `projectId`, `locationId`, `siteId`, `warehouseId`, `materialId`, `categoryId`, `batchId`, `availability`, `condition`, `expiration`, `status`, `sort`, `direction`, `page` and `pageSize`. Movement queries support `batchId`, `type`, `from`, `to` and paging. UTC end dates are inclusive. Inspections support `stockId`, `status` and paging. Export supports `stock`, `availability`, `expiration`, `movements` and `discrepancies`. Text cells with spreadsheet formula prefixes are escaped.

## Local setup

From the repository root in PowerShell:

```powershell
Set-Location apps/backend
npm exec -- prisma generate --config prisma7.config.ts
npm run build
npm run lint
npm test -- --maxWorkers=3
```

For local database testing, set `DATABASE_URL` in the current shell to a dedicated connection at `localhost:15433/rebuild_test_db`. Use the database credentials from your local configuration. The check below verifies the target and the connected database before migrations.

```powershell
@'
import pg from 'pg';
const url = new URL(process.env.DATABASE_URL);
if (!['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.port !== '15433' || url.pathname !== '/rebuild_test_db') throw Error('Wrong database URL');
const db = new pg.Client({ connectionString: url.href });
await db.connect();
const result = await db.query('SELECT current_database() AS name');
await db.end();
if (result.rows[0].name !== 'rebuild_test_db') throw Error('Wrong connected database');
'@ | node --input-type=module -
if ($LASTEXITCODE -ne 0) { throw 'Dedicated test database verification failed' }
npm exec -- prisma migrate deploy --config prisma7.config.ts
if ($LASTEXITCODE -ne 0) { throw 'Dedicated test database migration failed' }
$env:RUN_DB_INTEGRATION = '1'
$env:JWT_SECRET = [guid]::NewGuid().ToString()
npm test -- --maxWorkers=1 src/material-matching/match-confirmation.integration.spec.ts
npm run test:e2e -- --maxWorkers=1 --testTimeout=30000 --hookTimeout=45000
```

For a persistent demo, use the same verified test environment, set `INVENTORY_DEMO_PASSWORD` to a test-only password of at least 12 characters, then run:

```powershell
node node_modules/typescript/bin/tsc -p tsconfig.json --outDir dist/inventory-demo --incremental false
if ($LASTEXITCODE -ne 0) { throw 'Demo fixture compilation failed' }
node dist/inventory-demo/prisma/inventory-demo.js
```

The generator prints the new fixture account names. It leaves them in the dedicated database for manual testing. If testing catalog writes, look up the new manager’s user UUID in the dedicated database and set `INVENTORY_CATALOG_ADMIN_IDS` before starting the API. Start the backend with `npm run start:dev`. From `apps/web`, run `npm test`, `npm run lint`, `npm run build`, and `npm run dev`. Open the Vite URL at `/inventory`.

For development rollout, execute `npm exec -- prisma migrate deploy --config prisma7.config.ts` and `npm exec -- prisma db seed --config prisma7.config.ts` yourself from `apps/backend` after reviewing the development `DATABASE_URL`. Apply role grants and the deployment catalog designation as needed.

## Manual acceptance

- Sign in as the demo manager. Compare the central warehouse, project warehouse and sites. Select a project and confirm the central warehouse is outside that project filter.
- Change the overview chart from kg to pcs and confirm the chart and totals display only the selected unit.
- Search for `CEM-101` and inspect available, free, reserved, allocation remainder and condition balances.
- Register the unopened batch with a receipt, issue from uncommitted stock, and adjust a condition with a reason. Confirm balances and movement timestamps refresh.
- Attempt a generic issue for `CEM-101` with protected stock and for the expired batch. Verify the API denies both.
- Compare FIFO/FEFO ordering, check insufficient coverage, and inspect missing receipt or expiry explanations.
- Search for cement on the map. Enter manual coordinates and check straight-line ranking, marker/list selection, and the unpositioned annex. Confirm tiles remain disabled before consent.
- Check the threshold alert for Washed aggregate without a stock record. Set another minimum in a scoped location and confirm the alert changes.
- Review the preloaded discrepancy. Apply an adjustment and check the condition breakdown and audit movement references. Record another count, change stock, and verify that applying the stale count fails.
- Export movement, expiration, availability, and discrepancy CSVs. Verify date filters and scope. Sign in as the site reader and confirm that mutation controls and other locations are unavailable.
- Repeat sign-in, navigation, stock detail, and map interactions at mobile viewport width.

## Known Issues

- BUG-02: Previous operation error messages may remain visible when switching stock operation forms. Deferred to UI refinement; no impact on stock balances was observed during manual acceptance testing.
