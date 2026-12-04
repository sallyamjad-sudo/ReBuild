# BOQ, Procurement & Documents

All routes in this module begin with `/projects/:projectId` and require a
JWT. Project ownership comes from Prisma. Company IDs are never supplied in
request bodies. Existing project/company role assignments decide access.
The permission seed adds definitions only.

## BOQ

| Method and suffix | Permission | Input |
| --- | --- | --- |
| GET `/boqs` | `boq.read` | None |
| GET `/boqs/:id` | `boq.read` | None |
| POST `/boqs` | `boq.write` | `code`, `title`, `items` |
| POST `/boqs/:id/revisions` | `boq.write` | `title`, full replacement `items` |
| POST `/boqs/:id/approve` | `boq.approve` | None |

A line contains `itemCode`, `description`, `materialId`, `unit`, `quantity`,
and optional `estimatedUnitCost`. Quantities and money are decimal strings.
Only active materials in their base unit are accepted. A revision creates a
new version. Approval creates one project-level demand row per line.
It keeps the previous approved revision in history and cancels its open
demand only when that demand has no fulfillment or active procurement.
This feature does not change inventory. Site-specific demand allocation is
outside this workflow.

## Procurement

| Method and suffix | Permission | Input |
| --- | --- | --- |
| POST `/material-demands/:id/request-link` | `procurement.write` | `requestItemId` |
| GET `/purchase-requests` | `procurement.read` | None |
| POST `/purchase-requests` | `procurement.write` | `clientReference`, `demandId`, `quantity`, optional `justification` and `optimizationOptionLineId` |
| PATCH `/purchase-requests/:id/status` | `procurement.write` or `procurement.approve` | `status` |
| GET `/purchase-orders` | `procurement.read` | None |
| POST `/purchase-orders` | company-scoped `procurement.order` | `purchaseRequestItemId`, `supplierCommitmentId`, `orderNumber`, `quantity`, optional `expectedDeliveryDate` |
| PATCH `/purchase-orders/:id/status` | company-scoped `procurement.issue` to issue, or `procurement.order` to cancel | `status` |

Linking an existing submitted material request item to an approved BOQ demand
lets Feature 5 purchase recommendations be referenced without creating a
second demand. Material, base unit, planned quantity and project must match.
A referenced optimization line requires company and project optimization
access, must belong to the same request item, and caps the advisory quantity.
The advisory link never issues an order or creates a reservation.

Submit drafts as `PENDING_APPROVAL`, then approve or reject them explicitly.
If the company has active procurement approval workflows, their latest
matching approval records must be completed and approved. This module reads
those decisions and leaves workflow execution to the approval system.
Preparing an order requires an approved request, a current supplier quote
and commitment, and sufficient headroom. Price and currency come from the
quotation. Quotes with more than two decimal places are rejected for purchase
orders because the existing order price column cannot preserve them.
Drafts can be issued or cancelled. Issuance rechecks quote and quantity
constraints and marks a fully ordered request ORDERED.
An expected delivery date is checked at preparation and issuance. The end of
that UTC date must be after supplier readiness and the current time.
This is a lower-bound check. It does not calculate a delivery ETA. Request and order
changes are audited inside serializable transactions. The client reference
prevents duplicate requests on retries, and the existing order number
uniqueness protects orders. Concurrent conflicts return 409.

Order lists expose existing receipt statuses. Receiving, inventory posting,
vendor delivery, payments, and authoring approval workflows are outside this
implementation. No optimization call creates a purchase request or order.

## Private PDF documents

Use GET or POST `/documents/:target/:targetId` and GET
`/documents/:target/:targetId/:documentId/content`. Targets are `boqs`,
`purchase-requests`, `purchase-orders` and `supplier-quotations`.
Quotation documents require company permission and a quote linked to an
order in the project. Read and upload require `documents.read` and
`documents.write` respectively.

Upload multipart form data with one `file` field. PDFs must be at most
2 MiB and pass filename and PDF header/trailer checks. Order attachments may
set `kind` to `INVOICE`, `DELIVERY_NOTE` or `CERTIFICATE`. An optional
`previousDocumentId` appends a revision for the same target and kind.
No public URLs or storage keys appear in responses. Downloads require
authorization and use attachment, no-sniff and no-store headers.

The repository has no object-storage integration. This implementation stores
bounded PDF bytes in PostgreSQL with transactional linkage and metadata.
PDF validation checks format markers; it provides no malware scanning.

## Migration and verification

The additive migration links BOQ demand, advisory purchase lines,
supplier commitments and document targets, versions and private content.
It preserves existing rows. The partial unique index permits one current
approved BOQ per project/code. Check any legacy duplicate approved versions
before applying it to a database that already contains BOQs.

Run `npm.cmd test`, `npm.cmd run test:e2e -- test/project-fulfillment.e2e-spec.ts`
and `npm.cmd run build` from `apps/backend`. Automated tests use mocked
Prisma and real Nest authentication for HTTP coverage. The opt-in PostgreSQL suite verifies live constraints and rollback on the dedicated QA target.

## Isolated database verification plan

The Feature 5 QA database and volume are reserved for Feature 5. The dedicated Feature 7 resources are container
`rebuild-feature7-db`, volume `rebuild-feature7-pgdata`, database and login
`rebuild_feature7_qa`, loopback port `15437`, and PostgreSQL cluster marker
`rebuild-feature7-local`. Verify name and port availability, provision
PostgreSQL 17 with a new process-only password, then verify
`current_database()`, `current_user`, and `current_setting('cluster_name')`
before checking Prisma migration status. Use a fresh database for the
synthetic integration tests. The migration history should contain only the
reviewed repository migrations. Do not reuse the Feature 5 volume.

On a separately authorized legacy-data copy, check for conflicting approvals
before deployment:

```sql
SELECT "projectId", "code", count(*) AS approved_versions
FROM "BOQ"
WHERE "status" = 'APPROVED'
GROUP BY "projectId", "code"
HAVING count(*) > 1;
```

Any result blocks deployment until the data owner resolves the version
history. The migration is transactional and does not delete or update
existing records. Expect locks on affected tables while columns, indexes
and constraints are installed. Use `prisma migrate status` before and after
deploying to the approved target. Verify foreign keys, uniqueness,
concurrent approvals/orders and transaction rollback against that database.
Mocked tests exercise transaction handling but cannot establish PostgreSQL
rollback or constraint behavior.

### Verified on the dedicated Feature 7 database

The four checked-in migrations applied successfully to a fresh PostgreSQL 17
database named rebuild_feature7_qa on 127.0.0.1:15437, in cluster
rebuild-feature7-local. The Feature 5 volume was left in place.
The database suite uses explicitly synthetic rows and retains them in the
dedicated database for inspection.

Supply the approved DATABASE_URL through the process environment, set
RUN_FEATURE7_DB_INTEGRATION=1, and run:

    npm.cmd test -- src/project-fulfillment/project-fulfillment.database.spec.ts

The opt-in suite refuses other database names, hosts, ports, roles or cluster
markers and verifies migration history before writing. Five tests passed,
including foreign-key and uniqueness violations, approval and procurement,
private PDF readback, the document integrity check, and database rollback
after injected audit failures. Legacy datasets still require the duplicate
approval check above before deployment.
