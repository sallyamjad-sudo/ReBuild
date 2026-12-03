# Transfer vs. Purchase Optimization

POST to `/material-request-items/:requestItemId/optimization-runs` with an
uppercase `currencyCode` and an optional ISO date or offset-bearing timestamp in
`deadline`. Omitting it uses the request date. The authenticated caller needs
`optimization.run` for the request and for each considered source scope.
Supplier and central warehouse access requires company scope. The seed adds the
permission definition. Assign it using the team's approved role policy.

GET the same path with /:runId appended using optimization.read scope for the
request and plan sources.
Optimization uses the request item's remaining quantity after active and
consumed reservations, matching the material matching rule. It does not read
surplus assessments or projected demand. A fully covered request returns
NO_FULFILLMENT_REQUIRED. Stored plans are advisory snapshots. Re-run when
request quantities, stock, commitments, or delivery assumptions change.
A run stores ranked plans and normalized source lines. It does not consume
stock or supplier commitments. The response includes shipment quantities, costs,
arrival timestamps, verified longitude/latitude points, and route GeoJSON.
Unverified candidates are reported by reason code and excluded from feasible
plans. Prices and quantities are returned as decimal strings.

Use destination and mapCandidates for map pins. Each candidate has sourceId,
type (TRANSFER or PURCHASE), coordinates in longitude/latitude order, status,
and a nullable reasonCode. Read GeoJSON from the selected and alternative
plan shipments. A pin without a route can still be displayed. Stored pins are
filtered against current verification, ownership, and read permissions.
If a saved shipment's source point can no longer be reverified, retrieval
returns 403. Runs saved before pin snapshots were introduced must be rerun
to retrieve shipment geometry.

The solver enumerates source activation and trip-count intervals. With fixed
trip counts it fills quantities in increasing marginal-cost order, using the
material quantity precision of 0.001. It is exact over supported candidates
when the search exhausts its tree. It reports LIMIT at the deterministic search
budget and can return the best verified plan found so far. The API models one
vehicle-capacity shipment per stock candidate or supplier commitment. It does
not consolidate batches on a vehicle, schedule a shared fleet, or order excess
quantity to meet a supplier minimum. Supplier quotes with technical requirements
that cannot be confirmed from stored data are ineligible.

Configure OPTIMIZATION_OSRM_URL for a managed or self-hosted OSRM-compatible
endpoint, OPTIMIZATION_OSRM_PROFILE for its verified profile, and optionally
OPTIMIZATION_OSRM_TIMEOUT_MS (default 3000). Store verified location links and
destination IANA time zones, approved effective rates and handling durations,
and approved supplier quotations with confirmed remaining quantities. Enter
zero explicitly for charges known to be zero. The API requires a single
currency per run. A missing routing endpoint or unusable response is reported
as unavailable.

Apply the additive checked-in migration through the repository's normal Prisma
migration workflow on an authorized development database and regenerate the
Prisma client. The migration adds no sample coordinates, rates, or commitments.

## Isolated live QA

The development-only runner at `tools/feature5-local-smoke.mjs` uses the
dedicated `rebuild_feature5_qa` database on loopback port 15435, local OSRM
on port 15005 and a loopback Nest API on port 13005. Supply `DATABASE_URL`
and `JWT_SECRET` through the process environment. Set
`OPTIMIZATION_OSRM_URL=http://127.0.0.1:15005`,
`OPTIMIZATION_OSRM_PROFILE=driving`, `OPTIMIZATION_OSRM_TIMEOUT_MS=5000`,
`PORT=13005`, and `FEATURE5_QA_APPROVED=rebuild-feature5-db:15435/rebuild_feature5_qa`
only after the dedicated resources are approved. With the QA migrations
already applied, run `npm.cmd run build` and
`node tools/feature5-local-smoke.mjs` from `apps/backend`.
Each execution creates a new synthetic fixture and leaves its records
in the isolated database for inspection.

The live smoke run used PostgreSQL 17 and OSRM v5.27.1 with the car profile
and a GCC OpenStreetMap extract dated 2026-12-01. The three reviewed
migrations were applied to the isolated database. All four verified routes
passed the 250 m snapping restriction. Recorded totals were:

| Scenario | Transfer | Purchase | Unfilled | Synthetic SAR |
| --- | ---: | ---: | ---: | ---: |
| Transfer-only | 7 kg | 0 kg | 0 kg | 23.98731 |
| Mixed | 5 kg | 2 kg | 0 kg | 7.96765 |
| Purchase-only | 0 kg | 7 kg | 0 kg | 0.07 |
| Infeasible full request (partial plan) | 8 kg | 14 kg | 1 kg | 30.3502 |

Each saved response matched the create response for plans, four map pins,
and shipment geometry. Stock (8 kg usable), supplier commitments (14 kg
remaining), and reservation records (zero) were unchanged after each run.
This verifies the synthetic Riyadh car-profile scenario. Heavy-truck routing
and real construction logistics in Palestine are outside this verification.
