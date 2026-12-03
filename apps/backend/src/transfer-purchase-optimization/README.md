# Transfer vs. Purchase Optimization

POST to `/material-request-items/:requestItemId/optimization-runs` with an
uppercase `currencyCode` and an optional ISO date or offset-bearing timestamp in
`deadline`. Omitting it uses the request date. The authenticated caller needs
`optimization.run` for the request and for each considered source scope.
Supplier and central warehouse access requires company scope. The seed adds the
permission definition. Assign it using the team's approved role policy.

GET the same path with /:runId appended using optimization.read scope for the
request and plan sources. A run stores ranked plans and normalized source lines. It does not consume
stock or supplier commitments. The response includes shipment quantities, costs,
arrival timestamps, verified longitude/latitude points, and route GeoJSON.
Unverified candidates are reported by reason code and excluded from feasible
plans. Prices and quantities are returned as decimal strings.

Use destination and mapCandidates for map pins. Each candidate has sourceId,
type (TRANSFER or PURCHASE), coordinates in longitude/latitude order, status,
and a nullable reasonCode. Read GeoJSON from the selected and alternative
plan shipments. A pin without a route can still be displayed. Stored pins are
filtered against current verification, ownership, and read permissions.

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