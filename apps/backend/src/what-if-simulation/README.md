# What-If Simulator

POST /material-request-items/:requestItemId/what-if-simulations uses the
existing JWT and request-item scope guards. It requires optimization.run.
Source eligibility uses the same company, project, and site permissions as
Feature 5, including company permission for supplier and central warehouse
sources. The endpoint returns a comparison and does not save an optimization
or simulation run.

Request example:

```json
{
  "currencyCode": "SAR",
  "deadline": "2030-01-15T12:00:00Z",
  "scenarios": [
    {
      "name": "Less stock and lower supplier price",
      "overrides": {
        "requiredQuantity": "7.000",
        "sources": [
          { "sourceId": "550e8400-e29b-41d4-a716-446655440001", "maxQuantity": "3.500" },
          { "sourceId": "550e8400-e29b-41d4-a716-446655440002", "unitPrice": "18.2500" }
        ]
      }
    }
  ]
}
```

Use inventory-stock IDs or supplier-commitment IDs returned by Feature 5.
An empty overrides object repeats the baseline. Up to eight scenarios can
share one baseline. Each can override quantity, deadline, and up to 50
sources. Source overrides support exclusion, a lower quantity ceiling,
purchase unit price and readiness, and fixed and per-kilometer transport
rates. Date-only deadlines use the verified destination time zone. Supplier
readiness needs an explicit UTC offset. Changes use decimal strings.
Location overrides and user-supplied distances or geometry are unsupported.

The simulator reads operational inputs once in a repeatable-read transaction.
After that transaction ends, it evaluates the baseline and scenarios against
the same inputs, caching routing outcomes by origin and vehicle profile for
the request. A changed supplier readiness can select another already-approved
rate from the snapshot. It must fall before the quotation and commitment
expiry. Purchase and transfer limits, minimum orders and authorization still
apply. Scenario overrides and results are kept in memory for the request only.

The response contains baseline and scenarios. Each scenario includes result
and comparison. The result reuses Feature 5 plan details, cost breakdowns,
map pins and shipment GeoJSON. The comparison gives deltas for transfer,
purchase and unfilled quantities, added and removed sources, shipment arrival
changes, and fulfillment and completion differences. It reports absolute
and percentage cost changes only for comparable full plans with the same
demand and complete solver searches, with no unverified inputs. A zero
baseline cost has no percentage change. Partial or LIMIT plans are advisory.