# Supplier intelligence

Supplier intelligence is advisory and read-only. It uses Feature 5 quotations and commitments and Feature 7 procurement records. It does not call or alter the fulfillment optimizer. There is no schema change, score persistence, or role grant. Seed the `supplier-intelligence.read` permission definition and assign it through the team's approved role process.

## HTTP API

| Endpoint | Required access | Response |
| --- | --- | --- |
| `POST /companies/:companyId/supplier-intelligence/compare` | Company-scoped permission | Current supplier and quotation evidence, eligibility reasons, cost breakdown, ranked comparable suppliers and a recommendation when available |
| `GET /projects/:projectId/suppliers/:supplierId/scorecard` | Permission for the verified company and project | Issued order history, observed receipt quantity by order line, evidence coverage and unavailable metrics |

Both endpoints require a valid JWT and an active user. Project scope comes from the stored project. Project-only assignments cannot access company quote data. A project scorecard returns 404 when the supplier has no qualifying order in that project. Responses omit contact information, geographic coordinates, dispatch location IDs, route geometry, and document data.

Comparison accepts `materialId` (UUID), `requiredQuantity` (positive decimal string with up to three fractional digits), `currencyCode` (three uppercase letters), and optional `deadline` (ISO timestamp with explicit offset). The response includes the evaluation time, base unit, evidence record IDs and freshness timestamps. Comparison uses current evidence only. Historical remaining quantities cannot be reconstructed reliably from mutable records.

## Evidence and ordering

- Active material offers identify suppliers and the material. Only active suppliers in the authorized company and current, approved, unrevoked quotations with same-company supplier-owned dispatch records are considered. A supplier with only expired, revoked, or unapproved quotations is reported as having no current approved quotation.
- Commitments must be confirmed, unexpired, unrevoked, and have a positive remaining balance within confirmed quantity. A single commitment must cover the requested quantity. The comparison does not add commitments that could overlap or require separate shipments. The request must meet both quotation and offer minimums.
- Only the material's base unit and requested currency are comparable. No exchange rates or unit conversions are inferred. The offer's estimated lead time and commitment's ready timestamp are shown as evidence. Neither establishes arrival. With a deadline, readiness after that instant excludes an option, and otherwise arrival remains unverified.
- The quoted-cost calculation is quantity × approved unit price + explicit handling fee + explicit delivery fee for the qualifying commitment. It requires explicit nonnegative fees and an approved quote that includes transport. Decimal arithmetic preserves quantity and price precision, and monetary values are serialized as decimal strings.
- Choose the least expensive comparable quotation for each supplier, then sort the selected quotations by exact cost and by quotation ID for ties. There are no weights. The first entry is an advisory quoted-cost recommendation. Company comparisons have no destination and cannot verify route, destination applicability, trip capacity, or final delivered cost; use Feature 5 for destination-specific fulfillment feasibility.
- The scorecard counts issued, partially received and received orders scoped to the project. It reports ordered and observed received quantity by line, plus received minus ordered when valid receipt evidence exists. Evidence must belong to the line, match the material and supplier in the batch, and be recorded within the issue-to-evaluation interval. Receipt lines have no unit of their own. A purchase-order line must use the material base unit for a receipt quantity to be compared safely. A conflicting optional order link invalidates the evidence. Receipt observations are not final fulfillment or acceptance guarantees.
- Expected delivery dates are order promises and carry no verified deadline time zone or destination association. On-time delivery stays unmeasurable. Inventory inspections and supplier evaluation scores do not establish procurement-line quality rejection evidence. The current procurement workflow does not record receipts. Missing receipt evidence produces `INSUFFICIENT_DATA`.

## Tests

Run `npm test -- src/supplier-intelligence/supplier-intelligence.service.spec.ts` and `npm run test:e2e -- test/supplier-intelligence.e2e-spec.ts`. Tests use synthetic fixtures and Prisma doubles. HTTP tests use the actual app, JWT guard, and authorization service. PostgreSQL and routing services are not needed.

### Live PostgreSQL regression

Set the authorized local QA connection in the test process only, set RUN_FEATURE8_DB_INTEGRATION=1, and run npm test -- src/supplier-intelligence/supplier-intelligence.database.spec.ts. The test checks the expected loopback address, database, role, and cluster before creating synthetic rows. It executes the real services in a transaction that always rolls back. It compares row counts and content fingerprints before and after service calls and after rollback. Use only the explicitly approved isolated Feature 7 QA instance with an up-to-date schema.
