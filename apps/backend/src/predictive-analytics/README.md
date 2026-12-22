# Predictive analytics and anomaly detection

## API

| Endpoint | Query parameters |
| --- | --- |
| `GET /projects/:projectId/predictive-analytics/forecast` | Optional material UUID, `historyWeeks` 4–26 (default 8), `horizonDays` 1–90 (default 30) |
| `GET /projects/:projectId/predictive-analytics/anomalies` | Optional material UUID, `historyWeeks` 4–26 (default 8), `to` as a UTC calendar date no later than today |

Both require a JWT, an active user and `predictive-analytics.read` on the verified project. Current company quotation anomaly evidence additionally requires company-scope permission. Project-only callers receive `COMPANY_PERMISSION_REQUIRED` for that series and trigger no quotation query. Company quotation analysis is limited to materials with valid request or issue evidence in the project during the selected window. Responses omit supplier names, contact information, location coordinates, route data and document metadata. The permission definition grants no roles.

Example forecast material excerpt:

```json
{
  "material": { "id": "<uuid>", "name": "Steel", "baseUnit": "kg" },
  "demand": {
    "status": "ESTIMATED",
    "medianWeeklyQuantity": "5.001",
    "quantity": "10.002",
    "evidence": { "eventCount": 6, "observedWeeks": 4, "totalWeeks": 4, "excludedEvents": 0 }
  },
  "currentAvailableQuantity": "7.001",
  "depletion": {
    "status": "ESTIMATED",
    "daysToDepletion": "9.799",
    "horizonShortageQuantity": "3.001",
    "depletesWithinHorizon": true
  }
}
```

Anomaly entries provide type, project/material, unit (and currency for prices), observed and baseline values, threshold, severity, timestamps, source record IDs, evidence counts, and method version. An empty list paired with an evaluated baseline means no threshold was reached. An empty list with `INSUFFICIENT_DATA` has no supported comparison.

## Method and data quality

- Group requested demand and stock issues separately by project and material base unit. Requests use parent creation timestamps and only submitted, partially fulfilled or fulfilled status. Stock issues use positive `ISSUE` movements out of the project’s site or warehouse. Issues are a recorded outflow proxy for consumption. Receipts, transfers, adjustments, orders, commitments, and advisory plans never enter either series. There is no reliable issue-to-reversal link to reconstruct net consumption.
- Use equal, consecutive seven-day UTC buckets ending at the exclusive `to` boundary or the start of the current UTC day. A matching duplicate record ID counts once. Conflicting copies of that ID, nonpositive quantities, invalid times and incompatible request units are excluded. Empty buckets mean unknown activity. Zero consumption cannot be established from absent events.
- Each independent forecast needs all buckets observed and at least six valid events. The median bucket total limits the influence of outliers. Estimate = median weekly quantity × horizon days ÷ 7. Estimates are calculated using Decimal arithmetic and serialized at up to three fractional digits with half-up rounding. Eligibility, thresholds and horizon risk are evaluated before display rounding.
- Current availability uses Feature 9’s project-owned stock scope, subtracting allocations and independent active reservations per stock row. If any recorded stock row for a material is invalid, availability and depletion are withheld. Depletion uses the issue rate: days = available quantity × 7 ÷ median weekly issues; horizon shortage = max(0, projected issues − available quantity). The result assumes no replenishment or changes to restrictions and is separate from the demand estimate.
- Request and issue spikes compare the latest observed bucket to the median of preceding bucket totals. All prior buckets and the observation bucket must have events, with at least five prior events. A ratio at or above 2 is medium; at or above 3 is high. Lower values do not trigger these upper-tail rules.
- Quote price anomalies use currently approved, unrevoked, unexpired quotations in the authorized company, separate from historical activity. Compare only matching material, base unit, currency, effective minimum, explicit handling/delivery charges and transport-inclusion flag. Use the latest approval per supplier and terms group, with quotation ID as the tie-breaker. Each price is compared against the positive median of at least three other distinct supplier prices. The same inclusive thresholds apply. This compares quoted unit prices and does not infer delivered cost or supplier misconduct.

These are versioned statistical rules with no trained ML model, confidence score, measured accuracy claim, or operational write. Procurement delay prediction requires comparable verified delivery history. Better consumption forecasts require reliable coverage and reversal records; historical quotation analysis would require immutable approval and revocation history.

## Tests

Run `npm test -- src/predictive-analytics/predictive-analytics.spec.ts` and `npm run test:e2e -- test/predictive-analytics.e2e-spec.ts`. HTTP tests use the real JWT guard and authorization service with Prisma doubles. The optional database suite requires `RUN_FEATURE10_DB_INTEGRATION=1` and a process-local connection to the explicitly approved isolated loopback Feature 7 QA database. Run `npm test -- src/predictive-analytics/predictive-analytics.database.spec.ts`. It verifies identity, uses real Prisma reads and rolls back synthetic records.
