# Project analytics and sustainability

## API and permissions

All endpoints require a valid JWT, an active user and an `analytics.read` role assignment matching the verified project/company scope. The permission definition grants no roles.

| Endpoint | Result |
| --- | --- |
| `GET /projects/:projectId/analytics/overview` | Material and procurement metrics plus completed-run recommendation counts and savings evidence gaps |
| `GET /projects/:projectId/analytics/materials` | Requests, demand, current inventory, assessment snapshots, procurement and recorded inbound transfers |
| `GET /projects/:projectId/analytics/sustainability` | Completed recovery, recycling and disposal evidence, with unavailable impact indicators |

Each endpoint accepts optional `materialId` (UUID), `from` and `to` (UTC calendar dates as `YYYY-MM-DD`). The period includes the start and excludes the end, both interpreted as UTC midnight when supplied. Missing `to` uses the current instant. Missing `from` uses 30 days before the end. Stock and recorded fulfillment state are evaluated at report time. The reporting window does not reconstruct historical inventory or request states. A report reads operational data in one repeatable-read transaction.

## Metrics and sources

- Requests include submitted, partially fulfilled and fulfilled requests created in the period. Requests and demand are separate views and can overlap.
- Demand uses current non-cancelled demand records created in the period, grouped by material, base unit and source. Remaining demand follows Feature 4. Inconsistent quantities and links are excluded, as are ambiguous duplicate material-request demands within the period. BOQ-linked demand requires an approved revision.
- Current inventory includes active project-site and project-warehouse locations. Available stock is usable stock less all allocations and active unallocated reservations, floored at zero per stock row. Project allocation only counts allocations belonging to the reporting project at those locations.
- Assessments show the latest observation per location, material and planning horizon in the period. Observations from different locations or horizons are not combined into project-wide surplus or shortage totals.
- Procurement separates issued quantity, issued line value and evidenced receipt quantity. Issued line value uses ordered quantity × order unit price with Decimal arithmetic, grouped by material and currency. It excludes fees and is not a payment total. Receipts can belong to orders issued before the period and must agree with the order line, batch material, supplier and issue timestamp.
- Inbound transfers are recorded same-company stock movements into project locations. They can include movements within the project and do not establish reuse or avoided purchases. Recommendations are counted independently by option type and completion coverage, one rank-one recommended option per completed run. A rerun is another advisory observation.
- Recovery and waste metrics use completed records at project stock locations, grouped by material, base unit and recovery or waste type. An inconsistent damage-assessment link is excluded. Alternative use is reported as recorded, without treating it as verified avoided procurement.

Responses use decimal strings and include evidence counts per group and excluded-record counts per metric. `INSUFFICIENT_DATA` means there were no qualifying records for the metric. A measured zero is represented as zero when qualifying evidence establishes it. `NOT_MEASURABLE` identifies missing methodology or provenance. Reports omit supplier identities, confidential contact details, and routes or coordinates.

## Impact limitations

The current data does not establish a link from surplus to later recovery, from reuse to displaced purchases, or from a recommendation to a comparable realized cost. Carbon and transport savings require a versioned, applicable emission factor, executed activity data, and a documented counterfactual. Existing snapshot tables do not supply those inputs. Feature 9 does not persist snapshots, consume stock or generate emission factors.

## Tests

- Focused unit tests use synthetic Prisma responses. The HTTP suite runs the real application, JWT guard and authorization service with a Prisma double.
- The PostgreSQL test is opt-in with `RUN_FEATURE9_DB_INTEGRATION=1` and a process-local `DATABASE_URL` for the explicitly authorized loopback QA database. Run `npm test -- src/project-analytics/project-analytics.database.spec.ts`. The test verifies database identity and rolls back all synthetic rows.
