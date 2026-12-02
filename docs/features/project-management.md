# Multi-Project & Lifecycle Management

## Scope and architecture

The Projects workspace covers portfolio search and comparison, project configuration, lifecycle changes, sites, dedicated warehouses, team assignments, closeout and activity. Project identity, locations, memberships, permissions and audit events use the existing PostgreSQL models. The approved additive migration adds nullable latitude and longitude to Site and Warehouse. Database constraints enforce paired WGS84 coordinates and retain legacy rows with NULL coordinates. NestJS services enforce the rules, and the web workspace calls the same bearer-authenticated endpoints as other clients.

The React entry points are `/projects`, `/projects/:id`, and the cross-project location view at `/projects/map`. The archived list is at `/projects?archived=true`. The existing Material Demand page links to Projects. It keeps its data and workflows. The workspace reuses `POST /auth/login`, keeps the short-lived access token in browser session storage, clears it on expiry, sign-out or a 401 response, and has no refresh flow. Use the same-origin `/api` proxy in production. For Vite development, `VITE_API_PROXY_TARGET` defaults to `http://localhost:3000`. `VITE_API_BASE_URL` can override the API prefix. A cross-origin override requires a matching server CORS policy.

## Permissions and scope

The permission upserts define capabilities. Grant only the permissions needed to named company roles through your existing RBAC administration process. The seed creates permission definitions without granting them to users or roles.

| Permission | Use |
| --- | --- |
| `projects.read` | Portfolio, detail and comparison |
| `projects.create` | Create a project at COMPANY scope |
| `projects.update` | Edit project information |
| `projects.transition` | Activate, hold, resume, complete or cancel |
| `projects.archive` | Archive eligible projects |
| `projects.activity.read` | Read project audit events and safe historical change values |
| `projects.closure.read` | Read project-wide closeout and operational aggregate counts |
| `projects.sites.read`, `projects.sites.manage` | Read site details and summaries or manage sites |
| `projects.warehouses.read`, `projects.warehouses.manage` | Read warehouse details and summaries or manage warehouses |
| `projects.team.read`, `projects.team.manage` | See scoped team assignments or administer eligible assignments |
| `material_requests.cancel` | Settle an open request by cancelling it after dependencies clear |

COMPANY grants apply in their company. PROJECT grants apply to the project, its sites and dedicated warehouses. SITE grants apply to the named site without access to project portfolio, detail, activity, closeout or dedicated warehouses. Place details can show location-level dependency counts while leaving the parent project details and related record identities private. A SITE grant can edit the named site if it carries the manage permission. Site creation requires a broader grant because no site exists yet. Central warehouses require COMPANY authorization. List totals, page rows and comparisons use server-side scoped filters. Membership, company, user, role, assignment, permission status, ownership and assignment expiry are checked on each request.

Suggested roles for manual mapping:

- Company portfolio manager. Project read, create, update, transition and the specific closeout, site or warehouse permissions required by their responsibilities. Give archive authority to the role responsible for record retention.
- Project manager. Project-scoped read, update, transition, location management, closeout and audit access as appropriate.
- Site coordinator. Site-scoped site read or management plus operational permissions required for the site's work.
- Project auditor. Project read and activity read in the audit scope, with closure read where requested.
- Company team administrator. Company-scoped team management plus team read, project read and the individual permissions they can delegate.

Team records use existing PROJECT and SITE assignments. Company-wide assignments and the company directory are excluded from the team list. Assignment options show eligible same-company members and non-system roles. Team mutation requires COMPANY-level management authority, a same-company target, a verified project or site, and current possession of every permission in the role at that scope. The explicit allowlist covers approved project and operational permissions. SITE delegation excludes project-wide, warehouse, and allocation permissions. New assignments to inactive sites are rejected. It excludes company creation, archival, delegation of team management, system roles, roles containing disabled or unrelated permissions, self-assignment and expiry beyond the actor’s own grants or management authority. A company-scoped team manager can revoke an otherwise eligible disabled role or an assignment on an inactive site. Active roles still require the revoker to hold each effective permission at the target scope. Managers can inspect inactive grants with `includeInactive=true`. Security revocation remains available after closure. Role definitions remain live, so future changes to role permissions must consider already-assigned members.

## Lifecycle and operations

| From | Allowed target | Additional requirements |
| --- | --- | --- |
| PLANNING | ACTIVE | At least one active site |
| PLANNING | CANCELLED | Reason and clear closeout |
| ACTIVE | ON_HOLD | Reason |
| ACTIVE | COMPLETED | Clear closeout |
| ACTIVE | CANCELLED | Reason and clear closeout |
| ON_HOLD | ACTIVE | At least one active site |
| ON_HOLD | CANCELLED | Reason and clear closeout |
| COMPLETED, CANCELLED | ARCHIVED | Archive permission and clear closeout |
| ARCHIVED | Terminal | Historical reads and authorized security revocation |

Hold and cancellation reasons contain at least 10 non-padding characters. An ACTIVE project must retain an active site. Project company and the ownership and type of a site or warehouse are immutable through these APIs. Site and warehouse deactivation preserves their history and checks stock, reservations, allocations, transfers and related recovery work. Site deactivation also checks its requests and demands. Creating a site or warehouse does not provision a stock location. Use the existing Inventory Locations API when an authorized separate location is needed. One site or warehouse can have one inventory location.

| Operation | Status policy |
| --- | --- |
| Initiate | ACTIVE only, with active operational sites or warehouse and stock locations where used |
| Settle | All except ARCHIVED, so existing obligations can be resolved on hold and on legacy records |
| Configure | PLANNING, ACTIVE, ON_HOLD |
| Read history | Any status with the corresponding permission |

Creating or editing draft requests, submitting requests, running or confirming matching, creating reservations or increasing allocations, creating stock records and generic stock receipts or issues initiate operations. Releasing or cancelling a reservation, reducing or removing an allocation, and cancelling a request with its dependencies resolved settle existing operations. Request cancellation preserves consumed fulfillment records and audits the transition. Allocation updates can set the quantity to zero once active reservations are cleared. The legacy allocation DELETE performs that same release, preserving the row and reservation history. Released allocations are excluded from active listings, closure counts and matching. When an operation affects stock physically owned by another project, check the owner project's status as well as the target project's. Central warehouses remain company-owned. Matching and direct reservations require `reservation.create` at the physical source. Matching run and confirm also require their dedicated permission on the request. Historical matching results are filtered out if a candidate source is outside the caller’s inventory read or reservation scope. Reports and recommendations alone do not move or reserve stock.

## Closeout and activity

The checklist counts open draft, submitted and partially fulfilled requests, active reservations linked to project requests, allocations or physical locations, positive allocations and outstanding transfers by pending, in-transit and partially received status. Transfer checks include either endpoint or a relevant linked reservation. It also counts usable, quarantined and damaged stock rows, unresolved damage reports, pending recoveries and waste handling, open demands, open purchase requests and outstanding purchase orders. It also checks unresolved inventory inspections, identifiable pending approvals, and malformed inventory relationships, including invalid owner pairs, company mismatches, and active locations under inactive parents. Each record is counted once per check. Stock rows are counted by condition, since material quantities use different units. Allocations at central warehouses count as project obligations, while physical stock there stays excluded from project physical stock totals. An informational entry explicitly marks obligations outside the recorded system as unverified.

Completion, cancellation and archival require `externalObligationsAcknowledged: true` and run the checks again within a Serializable transaction. That acknowledgment is recorded in the audit event. No status change resolves stock, allocations, procurement or reservations automatically. A conflict just tells the caller to clear outstanding obligations. Detailed counts require `projects.closure.read`. Some tracked transfer, demand, damage, recovery, waste and procurement models lack end-to-end settlement APIs in this checkout. If their records block closure, their owning workflows must resolve them. The checker uses persisted records for these models and cannot verify externally managed work.

Critical writes include an audit row in the same transaction. The project context is stored as `contextProjectId` in an allowlisted audit snapshot. Entity fields, including an original null `projectId`, retain their actual values. Activity queries also recognize the old `projectId` context property. Lifecycle changes record previous and new status and the submitted reason. Activity includes creation, configuration updates, lifecycle transitions, archive, site and warehouse changes, and project role assignment or revocation, and explicit material request cancellation. Pass `action` with a recorded code such as `PROJECT_TRANSITIONED`, `PROJECT_ARCHIVED`, `SITE_UPDATED`, `WAREHOUSE_UPDATED`, `PROJECT_ROLE_ASSIGNED` or `PROJECT_ROLE_REVOKED`. Business routes offer no audit updates or deletion.

## HTTP contract

Use `Authorization: Bearer <access token>` on all routes below. A list envelope contains `items`, `total`, `page`, and `pageSize`, with defaults of page 1 and 20 items and a maximum of 100 items per page. Dates use `YYYY-MM-DD` in requests. Project dates serialize as UTC midnight and can be cleared with JSON `null`.

| Method and path | Request | Result |
| --- | --- | --- |
| `GET /projects` | `companyId`, `q`, `status`, `archived`, `startFrom`, `startTo`, `endFrom`, `endTo`, `sort`, `direction`, pagination | Scoped project list with company and schedule |
| `GET /projects/companies` | — | Company ID, name and `canCreate` |
| `GET /projects/compare` | `ids` with 2–4 comma-separated UUIDs | Scoped status and schedule, plus open request and allocation counts where authorized |
| `POST /projects` | `companyId`, `code`, `name`; optional `description`, `startDate`, `endDate` | Created project in PLANNING |
| `GET /projects/:id` | — | Project, company, schedule, capabilities and permitted overview counts, readiness and recent events |
| `PATCH /projects/:id` | At least one of `code`, `name`, `description`, `startDate`, `endDate` | Updated project |
| `POST /projects/:id/transitions` | `status`, `reason` as applicable, and explicit external acknowledgment for completion or cancellation | Updated project |
| `POST /projects/:id/archive` | `externalObligationsAcknowledged: true`, optional `reason` | Archived project |
| `GET /projects/:id/closure` | — | `ready` and `checks[]` with `id`, `title`, `status`, `severity`, `count`, `explanation`, `resolution` |
| `GET /projects/:id/activity` | `action`, pagination | Scoped audit page |
| `GET /projects/:id/team` | `q` by name, `siteId`, pagination | Active scoped assignments with member names, roles, scope and expiry |
| `GET /projects/:id/team/options` | `q`, `siteId`, pagination | Eligible member page and delegable role options |
| `POST /projects/:id/team` | `companyMemberId`, `roleId`, optional `siteId` and `expiresOn` at UTC midnight | Created assignment |
| `DELETE /projects/:id/team/:assignmentId` | — | Revoked assignment with history preserved |
| `GET /sites`, `GET /warehouses` | `projectId`, pagination, warehouses also accept `companyId` and `type` (CENTRAL or PROJECT) | Scoped site or warehouse page |
| `GET /sites/:id`, `GET /warehouses/:id` | — | Place details, existing location and operational checks |
| `POST /sites` | `projectId`, `name`, optional `address` | Active site |
| `POST /warehouses` | `companyId`, `warehouseType`, `name`, optional `address`; `projectId` for PROJECT only | Active warehouse |
| `PATCH /sites/:id` | `name`, `address`, `status` ACTIVE or INACTIVE | Updated site |
| `PATCH /warehouses/:id` | `name`, `address`, boolean `isActive` | Updated warehouse |
| `POST /projects/geocode` | `address` with an explicit public address search | At most five results with labels and coordinates, or service unavailable |
| `POST /material-requests/:id/cancel` | — | Cancelled request after active reservations and open transfers clear |

Portfolio sorting supports `name`, `code`, `status`, `createdAt`, `startDate` and `endDate` with `asc` or `desc`. Dates are inclusive, archive is excluded by default and result rows use a stable ID tie-breaker. Schedule indicators use UTC and flag active, on-hold or planning projects within 30 days or overdue. Counts describe recorded operations and do not estimate construction progress. Codes are unique within a company according to the existing case-sensitive database key. Codes and names contain up to 50 and 200 characters. Description, address and reason limits are 5,000, 2,000 and 1,000 characters respectively.

Malformed inputs return 400, invalid credentials return 401, missing permission returns 403, and missing resources return 404. Duplicate codes or assignments, invalid lifecycle changes and unresolved dependencies return 409. Project, site and warehouse list clients must now consume the page envelope. Hard-delete routes for those three resources were removed. Use archive or location deactivation for historical preservation.

## Transactions and shared modules

The scoped guard resolves resources from the database while the permission evaluator checks active and consistent grants. Project, team and location mutations repeat authorization inside the write transaction. Lifecycle decisions, dependency reads, uniqueness checks for active assignments and audit entries share the same Serializable transaction. The service retries PostgreSQL serialization failures up to three times and validates the current status again after retry. A conflicting transition cannot write an audit record unless its state change commits.

Material Requests reuses the permission evaluator inside create, draft changes and cancellation. Matching applies lifecycle checks to the request and relevant source projects. Reservation, allocation, inventory location, inventory stock and stock movement services participate in the lifecycle checks in their mutation transactions. This preserves settlement during pauses. Inventory Locations uses only a minimal parent reference in its read output. Project-owned warehouse inventory scope follows its owner project where writes and detail checks resolve the warehouse.

Future transfer, receipt, reallocation, recovery, procurement and demand writers must verify the relevant project/site/location scope and call the lifecycle policy in the same Serializable transaction as dependent writes. Writers outside that contract can race or bypass application rules. SQL imports, administrative operations and future jobs need the same guarantees. There is no schema-level state machine or partial unique index for active team assignments. Revocation by an independent writer and concurrent role-definition changes need a transactional authorization design in that writer. Company list and detail require `companies.read` at COMPANY scope. Organization metadata edits require `companies.update`, and status edits additionally require `companies.status.manage`. New companies and reinstatement of suspended companies use administrative provisioning. Company records are retained. Transfer and buying workflows remain with their existing owners.

## Map and coordinate contract

Site and warehouse POST/PATCH accept optional `latitude` and `longitude` as JSON numbers or decimal strings with up to six decimal places. Send both within their ranges or set both to `null` to clear the pin. Omitting both fields leaves the pin unchanged. Decimal coordinates serialize as strings. The migration `20261202191000_add_site_warehouse_coordinates` adds the columns and pair/range checks in one transaction.

The map and list show the same scoped pages. The project map displays its sites, its dedicated warehouses, and authorized central warehouses for the company. The network view displays all locations returned by the caller’s grants. A location with missing coordinates remains in the list. Use manual entry, click the map, drag the pin, search a public address, or explicitly request browser GPS. Saving from GPS updates the place only when the user saves the form. GPS used as a reference for straight-line Haversine distance stays in the browser. GPS requires HTTPS or a trusted localhost context. The UI provides no road-distance estimate.

Leaflet renders the interactive map, including an optional OpenStreetMap basemap. Clicking **Load basemap** sends tile requests for the viewed area to the selected provider. `VITE_MAP_TILE_URL` can point to an approved tile provider and `VITE_MAP_TILE_ATTRIBUTION` sets its text attribution. Keep attribution on screen, respect caching, and avoid bulk downloads. [Leaflet reference](https://leafletjs.com/reference-1.9.4.html) · [OpenStreetMap tile policy](https://operations.osmfoundation.org/policies/tiles/)

Configure `REBUILD_GEOCODER_URL` with a permitted Nominatim-compatible search endpoint and `REBUILD_GEOCODER_USER_AGENT` with an identifying application/contact string. Searches are explicit submits, authenticated and permission checked, cached, and throttled per server process. Enter public addresses only. Keep aggregate request rates within the provider’s policy across all instances. Without a provider or during outages, maps, GPS, and manual input still work. [Nominatim usage policy](https://operations.osmfoundation.org/policies/nominatim/)

## Shared ownership and future integrations

Inventory locations must have exactly one valid site or warehouse owner, in the same company. Creation and reactivation require an active parent. Parent deactivation also turns off the associated inventory location after clearing blockers. The legacy inventory-location DELETE deactivates the record with its existing delete permission. Covered warehouse and site reads omit full parent projects from inventory location responses.

Batch registration, read and metadata edits are Company-scoped through `material_batches.create`, `material_batches.read`, and `material_batches.update`. Supplier-backed records require the same company and an active supplier for new stock entry. Registration of a supplierless batch records company provenance in the audit log. Legacy stock remains with its existing inventory owners. A supplierless batch with no provenance and no stock in the company requires administrative review before receiving new stock, and and metadata edits to a batch shared across companies require write authority in each owner company. The batch DELETE route preserves the record for traceability.

Pending approvals can only be counted where a correctly typed operation references identifiable transfer, procurement, reallocation, waste, damage, or stock movement records. There is no reliable project association for unmatched polymorphic references. Future approval and inspection writers must validate ownership, persist stable operation relationships, and use the lifecycle transaction. Future role editors must authorize every changed permission, re-evaluate affected assignments and audit the change. This repository has no role-definition write API.

## Setup and manual verification

1. Regenerate Prisma Client with `npx prisma generate --config prisma7.config.ts`. Start the existing backend and web app with their package scripts. Apply existing migrations and run the existing permission seed only against a verified local development or test database. Map the permissions to an appropriate named role manually.
2. Sign in at `/projects`. Create a project, verify a second identical code in the same company conflicts, and confirm it starts in Planning.
3. Add an active site and a dedicated warehouse. Activate the project. Submit or create a draft material request using the existing API and verify the Closure tab shows that blocker. Hold the project and check that new requests fail while an authorized cancellation works.
4. Resume, acknowledge externally tracked obligations, complete, and archive the cleared project. Check the archived list and Activity tab. Exercise a site-scoped account and a project-scoped account in another project to verify the scope restrictions.
5. In the backend directory run `npm test`, `npm run build`, and `npm run lint`. For actual PostgreSQL HTTP verification, point `DATABASE_URL` to the migrated, dedicated `localhost:15433/rebuild_test_db`, set a test-only `JWT_SECRET` and `RUN_DB_INTEGRATION=1`, then run `npm run test:e2e -- test/projects.e2e-spec.ts`. The suite verifies the database name and cleans up its own randomized fixtures.
6. From `apps/web` run `npm run lint` and `npm run build`. Check desktop and mobile layouts, keyboard access, confirmation dialogs and the expired-session state against the local API. Open the Map tab, test a manual coordinate, drag a pin, reload to confirm persistence, then verify a site-only account sees only its locations. Test address search with an approved provider and the manual fallback without one.
