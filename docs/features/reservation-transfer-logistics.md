# Reservation and transfer logistics

A confirmed material match creates reservations. Open **Transfer logistics** from a confirmed result, choose a source and quantity, and create a transfer plan. The logistics workspace keeps the source queue, map, shipment details, milestones, and recent activity together. Destinations come from the originating request.

Open `/` to sign in. ReBuild uses effective permissions from `GET /auth/workspaces` to choose the landing page and show navigation. Driver-only accounts open `/driver`. Users with several roles can open each authorized workspace, including scoped notification links. Material Demand remains at `/material-demand`. Record-level authorization still applies to every API request.

## Workflow and inventory

| Stage | What happens |
| --- | --- |
| Planned | One shipment is linked to one approved eligible stock reservation. The hold still belongs to the source, and an open shipment prevents its release. |
| Pending approval | **Prepare for dispatch** submits the transfer to the existing company workflow. An active workflow applies to same-project shipments too. An inter-project shipment requires a configured workflow. |
| Approved | The existing Approvals inbox runs its configured stages, authorities, quorum, and requester separation. Approval authorizes preparation and leaves physical balances untouched. Rejection or cancellation releases the plan's claim on the reservation. |
| Ready to dispatch | A manager verifies the plan and can assign an active authorized driver. An assigned driver starts the trip from the Driver Dashboard. A manager can dispatch an unassigned shipment manually. |
| In transit | Dispatch rechecks authorization, location lifecycle, reservations, batch compatibility and expiry, allocatable stock and urgent source demand. It posts one outbound movement, subtracts source usable stock and the dispatched project's allocation portion, and converts the shipped hold to an in-transit reservation. |
| Arrived | Two qualifying driver GPS fixes or an authorized manual action record arrival. QA simulations can record simulated arrival. Arrival requests manual receipt verification and leaves destination balances unchanged. |
| Partial receipt | The receiver enters actual usable and damaged quantities and optional notes. Destination balances gain only the recorded quantities. The remainder stays in transit. |
| Delivered | The shipment closes when usable, damaged and quarantined receipts total the dispatched quantity. The receipt request key supports safe retries. |

Both sites must be within the same company. Pickups can be a project warehouse or another site. Decisions require the authority and approval-decision permission at both ends. Transfers use immutable plans. Change a quantity or source by cancelling or rejecting the existing plan and creating a new one. Cancel pending requests in Approvals using the configured authority.

An unused part of a reservation stays active with its original match confirmation. The in-transit portion counts toward covered demand until it is settled. A usable receipt counts as fulfilled demand. Damaged or quarantined material is physically received and leaves demand open for replacement. Expired or disabled stock received as usable goes to quarantine. Missing quantities stay outstanding in transit. An authorized loss or return reconciliation is a future damage and waste integration point. The receiving service and durable receipt records provide that boundary.

Each confirmed damaged receipt creates a destination damage case in the receipt transaction. Authorized viewers can open linked cases from the shipment and link eligible historical receipts. Damage reporting can reduce a planned shipment's backing reservation. Preparation and dispatch revalidate quantities against that current reservation. [Damage & Waste Management](damage-waste-management.md)

Version 1 completed shipments keep their original movement and stock records. For a version 1 shipment still awaiting receipt, the first new receipt records the outstanding legacy dispatch before adding destination stock. Versions 2 and later record dispatch at trip start. Both use the same transactional project and inventory safeguards.

## Source recommendation and routes

The local logistics recommendation validates exact material and mandatory specifications, units, permissions, active reservations, project allocations and urgent source demand. A closer adequate source outranks excess quantity. When multiple sources are needed, the recommendation proposes exact quantities in route order and preserves the required remainder. The optimizer adapter can supply comparable costs for all candidates. The local fallback uses route estimates, travel time and deterministic tie-breaks. Unknown cost stays unknown.

The planned OSRM request uses the verified pickup and destination and stores the returned road distance, duration, and geometry. The map keeps this route for comparison. Fresh, accurate GPS fixes near the path provide a current estimate by projection. The dashboard labels off-route fixes and can request a new distance and duration from the fix to the destination through a private router. The planned ETA stays separate. Stale or low-accuracy fixes, or a failed live route request, leave the current estimate unavailable. Missing planned coordinates or OSRM responses of `NoRoute` or `NoSegment` show **Planned route unavailable**. Planned-route connection errors, invalid responses, and timeouts use the labeled straight-line estimate at 40 km/h.

| Setting | Default and purpose |
| --- | --- |
| `TRANSFER_OSRM_URL` | `http://127.0.0.1:5000`. Use your OSRM instance. An empty value enables straight-line estimates without a route request. Existing `OPTIMIZATION_OSRM_URL` also works when the transfer setting is omitted. |
| `TRANSFER_OSRM_PROFILE` | `driving`. Existing `OPTIMIZATION_OSRM_PROFILE` is also accepted. |
| `TRANSFER_OSRM_TIMEOUT_MS` | 1200 ms, limited to 5000 ms. |
| `TRANSFER_LIVE_OSRM_URL` | Optional approved private OSRM endpoint. Without it, only a loopback planning router may receive driver fixes. An empty value disables live rerouting. The public demo OSRM host is blocked for live fixes. |
| `TRANSFER_ARRIVAL_RADIUS_M` | 100 m, configurable from 30 to 500 m. |
| `TRANSFER_DEMO_ENABLED` | Disabled. Enable only for isolated QA and assign `transfer.demo` at both ends. |

Planned routes use a 512-entry cache, with five-minute successes and 15-second failures. Live routing makes at most one request per shipment every 30 seconds and keeps up to 512 results in memory. It reuses a result for a fresh fix within 125 m of its origin. Fixes older than 30 seconds or with reported accuracy worse than 75 m are excluded from live estimates. The off-route threshold is 100 m plus reported accuracy. Only the configured private live router receives driver coordinates. The public router is suitable for occasional synthetic planning requests. Loading the optional basemap shares the viewed area with its tile provider.

## Driver tracking and arrival

A Driver role grants only `transfer.drive`. The service checks the driver's company membership, scopes and shipment assignment on each driver request. It rejects reassignment after dispatch. Starting the trip also revalidates the preparer's dispatch permissions. Designated destination receivers use `transfer.receive` at their site. Existing managers with stock movement permissions at both ends can also receive.

The Driver Dashboard runs browser location tracking for the selected active trip after the driver chooses **Enable GPS sharing**. It uses `watchPosition()` and requests periodic fresh fixes while sharing. A driver can pause sharing. Leaving the trip, losing authorization, detecting arrival or signing out removes the browser watch. The driver and manager see stale or connection feedback when updates stop. The server validates coordinates, reported time and accuracy and discards out-of-order reports. Stale or inaccurate readings cannot trigger automatic arrival. Two recent, adequate fixes must be within the configured boundary, including the reported accuracy margin. Manager manual fixes and arrivals remain separately labeled.

Mobile GPS requires HTTPS, permission from the browser, and connectivity to the ReBuild API. Localhost is the development exception. A phone's localhost points to that phone. For device QA, serve the Vite frontend and same-origin API proxy behind a trusted HTTPS hostname reachable by the phone. Terminate TLS at a trusted local or staging reverse proxy, and route static files, SPA navigation and `/api` through the same origin. Use a certificate the phone trusts and keep QA PostgreSQL and VAPID keys on the backend. Browser tracking is intended for a foreground page. Device lock, background suspension, and closing the tab can interrupt position delivery. Use the manager's manual fallback when needed.

Demo shipments are explicitly marked when planned and retain separate simulated data. The truck follows the actual geometry when available. The supervisor can pause the 24-second animation and let the open dashboard record simulated arrival and its notification. Dispatch and receipt require separate authorized actions. Use a separate non-demo shipment for genuine GPS.

## Shared notifications and Web Push

The shared module persists per-user events inside the transaction that records the domain transition. Domain services derive recipients from current membership, assignment or verified approval and destination scopes. Deduplication uses a stable transition key per recipient. Event types cover approval stages, ready and assigned shipments, trip starts, delays beyond 15 minutes, arrival, partial receipt, damaged receipt, completion, cancellation and reassignment. Arrival asks the destination manager to confirm actual quantities. The bell provides timestamps, unread count, read controls and scoped navigation.

Other modules can inject `NotificationsService`, derive recipients with `recipients(tx, scopes, requiredCodes)`, then call `enqueue(tx, event)` with a stable event key and typed resource reference. Extend the message and link registry for new domain resources. Navigation uses server-generated application links and destination endpoints enforce access again.

**Deployment deferral.** Web Push activation, VAPID configuration, and real-device delivery acceptance are deferred until final mobile and deployment integration. In-app notifications are available for this release. The existing optional worker, subscription safeguards, and unavailable state remain in place.

The optional worker runs after transaction commit and sends a generic lock-screen message. Provider errors leave in-app notifications available. A 404 or 410 response removes the expired subscription. Transient failures leave the subscription in place for future events. Device push uses best-effort delivery, with one attempt per in-app event. Endpoint providers are allowlisted, ownership is authenticated, subscription data is encrypted at rest using a key derived from the configured private key, and sign-out unsubscribes the device.

Set `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, and `WEB_PUSH_VAPID_SUBJECT` on the backend, using an HTTPS URL or `mailto:` contact for the subject. Generate keys using the installed `web-push` CLI and keep them in an ignored local environment file or deployment secret store. The browser requires HTTPS (or localhost), a service worker, platform support and explicit opt-in from the bell. On iOS and iPadOS, add the web app to the Home Screen, launch it there, and tap **Enable device alerts**. In-app notifications are available with Web Push disabled. [WebKit Home Screen and Web Push requirements](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)

## Integration with optimization and other modules

The optimizer can pass a request item, candidate stock or reservation identifiers, proposed decimal quantities, and comparable transfer-only costs to `TransferSourcePlanner`. Match stock identifiers to active holds at the API boundary and revalidate scopes, quantities, compatibility and allocations before creating plans. The current matching result and candidate fields remain available. The in-transit reservation state affects demand coverage and must be included if a downstream consumer recomputes outstanding request quantity.

The optimizer's `RoutingProvider` exposes metre/second results and GeoJSON `[longitude, latitude]` coordinates. The logistics adapter can share that implementation by mapping it to the logistics snapshot. Both use the same coordinates and compatible endpoint and profile settings. Keep purchasing and economic scoring in the optimizer. Expected integration touchpoints are the Prisma schema and migrations, authorization permission catalog, application modules, route provider, and shared notification service. The optimizer and simulator remote heads inspected were `e4c9489` and `dce44a5`. Testing used this branch.

## Isolated QA setup

Use local PostgreSQL on `127.0.0.1:15433` with both `rebuild_matching_qa` and `rebuild_test_db` provisioned. The existing launcher verifies the database and changes its name before running migrations. The demo seed appends records, and stores the latest demo credentials in ignored `apps/backend/.env.matching-demo.json`.

From `apps/backend` in PowerShell:

```powershell
npm ci
npx prisma generate --config prisma7.config.ts
node --env-file=.env tools/matching-database.mjs acceptance migrate
node --env-file=.env tools/matching-database.mjs acceptance demo
npm run build
$env:PORT='3016'
$env:TRANSFER_DEMO_ENABLED='true'
# Synthetic demo coordinates may be sent to the public router if desired.
$env:TRANSFER_OSRM_URL='https://router.project-osrm.org'
$env:TRANSFER_OSRM_TIMEOUT_MS='3500'
node --env-file=.env tools/matching-database.mjs acceptance serve
```

From `apps/web` in another shell:

```powershell
npm ci
$env:VITE_API_PROXY_TARGET='http://127.0.0.1:3016'
npm run dev -- --host 127.0.0.1 --port 5175 --strictPort
```

From `apps/backend`, run `node tools/transfer-logistics-demo.mjs` to confirm any unprepared QA holds through the existing matching API and print the workspace links. The helper also checks manager, approver and driver routes through the frontend proxy. Add `--stage-driver` to approve, prepare and assign scenario 20 without dispatching it.

| Seed scenario | Acceptance check |
| --- | --- |
| **19 Transfer logistics demo** | Compare Harbor Warehouse and Civic East recommendations. Try a same-project warehouse pickup with **Enable demo simulation**, and the Civic inter-project transfer with approvals. |
| **20 Driver GPS and arrival** | Submit and approve the transfer, prepare it, assign `driver`, and use the Driver Dashboard. Check that `unassigned-driver` sees an empty list. |
| **21 Partial and damaged receipt** | Confirm a usable and a damaged quantity smaller than the dispatch total. Check destination stock and the remaining transit quantity, then confirm the balance. |
| **22 Cancel or reject a plan** | Cancel a draft or reject it in the Approvals inbox. Check the hold is available for another plan and the restricted account cannot operate it. |

Manager workflow: open [Material matching](http://127.0.0.1:5175/material-matching) or [Transfer logistics](http://127.0.0.1:5175/transfer-logistics), choose the latest **Matching QA** company and the **Harbor Tower → Harbor East** request. Confirm a match if needed, create a plan, and click **Prepare for dispatch**. In a separate browser profile or after signing out, sign in as `approver` at [Approvals](http://127.0.0.1:5175/approvals) and decide the request. Sign back in as `manager`, prepare the approved shipment and assign the driver or dispatch manually.

Driver workflow: use the generated `driver` account at the [Driver Dashboard](http://127.0.0.1:5175/driver). Check the bell, select the assigned shipment, start the trip, and enable GPS sharing for an active genuine shipment. For simulated tracking, use the manager's **Start demo tracking** in scenario 19. Confirm the arrival notification as the manager, then enter actual quantities in **Verify receipt**. To try the manual fallback, use **Update location** and **Mark arrived** before receipt.

Regression commands from `apps/backend`:

```powershell
npm test
npm run lint
npm run build
node --env-file=.env tools/matching-database.mjs test migrate
node --env-file=.env tools/matching-database.mjs test http --no-file-parallelism --testTimeout 25000 --exclude '**/app.e2e-spec.ts'
```

From `apps/web`, run `npm test`, `npm run lint`, and `npm run build`. The legacy root smoke test expects a root endpoint while the application exposes the database check at `/health/db`.

For pre-commit verification, keep existing QA records and skip the seed command. The recheck instance can run with backend port `3017` and frontend port `5176`, using `VITE_API_PROXY_TARGET=http://127.0.0.1:3017`. To include the nine database-gated unit-suite tests, run `node --env-file=.env tools/matching-database.mjs test test --no-file-parallelism --testTimeout 25000` in `apps/backend`. Physical GPS arrival remains a device acceptance check. The geofence is covered with deterministic PostgreSQL tests.

## HTTP entry points

- `GET /transfer-logistics` and `GET /transfer-logistics/request-items/:id` list scoped reservations and plans.
- `POST /transfer-logistics/request-items/:id/transfers` accepts `reservationId`, decimal `quantity`, and optional `demo`.
- `GET /transfer-logistics/transfers/:id` returns the authorized shipment, tracking, quantities and recent activity.
- `POST /transfer-logistics/transfers/:id/actions` runs allowed lifecycle or demo actions. The existing `/approvals` routes handle transfer approval decisions.
- `GET /transfer-logistics/transfers/:id/drivers` lists eligible drivers. `POST .../:id/driver` sets `driverId` (or `null` before dispatch).
- `GET /transfer-logistics/driver/shipments` and its `/:id` detail return assigned jobs. `POST .../driver/shipments/:id/start` attempts dispatch.
- `POST /transfer-logistics/transfers/:id/position` accepts `source`, decimal coordinates, and for live driver reports, `accuracyMeters` and ISO `observedAt`.
- `POST /transfer-logistics/transfers/:id/receipts` accepts a UUID `requestKey`, decimal `usableQuantity` and `damagedQuantity`, and optional `notes`.
- `GET /notifications`, `PATCH /notifications/:id/read`, `PATCH /notifications/read-all`, and `/notifications/push` support the shared notification bell.
