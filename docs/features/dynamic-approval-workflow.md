# Dynamic approval workflow

The ReBuild Approvals workspace at `/approvals` uses the same sign-in and application shell as Projects and Inventory. It provides Workflows, My Approvals, My Requests, Approval History, and request details at `/approvals/requests/:id`. The configured `STOCK_ADJUSTMENT` workflow governs manual adjustments and inspection reconciliation.

## Workflow definitions

Workflow definitions belong to one company and operation type. A definition starts inactive. Its ordered array supplies contiguous step positions, and each step specifies a name, an operation-specific permission, a positive minimum number of distinct approving users, and whether it is required. Activation requires at least one required step and active, appropriate permissions.

Saving changes to the latest version creates a new inactive version. Each submitted request retains its original version, steps, names, required/optional settings, and counts. A step instance records the permission code at submission and retains the foreign key to the version's permission. The permission must still be active with that code when someone decides. Activate a different version after deactivating the current one. Concurrent activations are protected by a partial unique index. Deactivation only affects new submissions.

Workflow details show an upper-bound count of distinct potential company candidates with overlapping decision and authority grants. Check the intended site or project separately and exclude the requester. A workflow can activate with a warning because eligibility depends on the operation scope and changes over time.

## Request and execution states

| Event | Request status | Execution status |
| --- | --- | --- |
| Submission and first stage activation | `PENDING` | `PENDING` |
| A decision or explicit skip advances an unfinished request | `IN_PROGRESS` | `PENDING` |
| A stage is rejected | `REJECTED` | `ABANDONED` |
| An authorized user cancels | `CANCELLED` | `ABANDONED` |
| The final stage is approved or skipped and the operation commits | `APPROVED` | `EXECUTED` |
| The final stage is resolved and domain validation refuses execution | `APPROVED` | `BLOCKED` |

The first stage starts active. A stage advances once its distinct approving decisions reach the configured minimum, or when a user with skip authority explicitly skips an optional stage and gives a reason. Optional stages wait in sequence even when there are no eligible approvers. Rejection terminates the entire request. Rejection, cancellation, and skipping require a reason, and approval accepts an optional comment. A resolved request has a completion timestamp and a null current step. Its decisions stay in the timeline.

The final decision revalidates operation ownership, the requester's authority and current inventory conditions. Deterministic refusals record a safe failure reason and leave the stock and inspection untouched. A new adjustment request or physical count is required where indicated. Unexpected database and audit errors roll back the final decision and execution together, allowing the same decision to be retried.

## Permission and scope rules

| Permission | Use |
| --- | --- |
| `approval.workflow.read` | View definitions and versions with company-level authority |
| `approval.workflow.manage` | View, create, version, activate, and deactivate with company-level authority |
| `approval.request.read` | View request details and history in the granted company, project, or site scope |
| `approval.request.decide` | Approve or reject in the operation scope together with the current step authority |
| `approval.request.cancel` | Cancel a pending request in the operation scope |
| `approval.request.skip` | Explicitly skip the active optional step in the operation scope |

Step authorities use `approval.<operation>.approve` and `approval.<operation>.supervise`. Valid operation segments are `transfer`, `procurement`, `stock_adjustment`, `damage_disposal`, and `project_reallocation`. Deploy the permission catalog through the existing permission seed process when authorized. Role assignment is explicit.

The engine uses current scoped RBAC and verifies database relationships. Inactive users, companies, memberships, roles and permissions, as well as expired assignments, cannot authorize decisions. Requesters cannot cast decisions on their own requests. They can follow their own requests while they retain the relevant inventory operation permission, or can read them through a current scoped history grant. Inbox rows require uncast decision eligibility or optional-step skip authority. Request counts and pages use the same scoped query. Request identifiers outside authorized scope return 404.

## API

All endpoints require the existing authenticated session. The prefix is `/approvals`.

| Method and path | Contract |
| --- | --- |
| GET `/context` | Authorized companies, company workflow capabilities, available operation types and active step authorities |
| GET `/workflows` | Scoped versions, filterable by `companyId` and `operationType` |
| GET `/workflows/:id` | Version configuration, historical versions and potential-approver warnings |
| POST `/workflows` | Create an inactive definition with `companyId`, `name`, `operationType` and ordered `steps` |
| POST `/workflows/:id/versions` | Create an inactive successor using `name`, the same `operationType` and ordered `steps` |
| POST `/workflows/:id/activate` or `/deactivate` | Change which version applies to new submissions |
| GET `/inbox`, `/my-requests`, `/history` | Scoped pages with company, operation type, status, and inclusive UTC `from` / `to` dates in YYYY-MM-DD format |
| GET `/requests/:id` | Operation summary, original and target quantities, active stage, timeline, action capabilities, and execution information |
| POST `/requests/:id/decisions` | `stepId`, `decision` of `APPROVED` or `REJECTED`, and `reason` |
| POST `/requests/:id/skip` | `stepId` and `reason` |
| POST `/requests/:id/cancel` | `reason` |

Each workflow step contains `name`, `requiredPermissionId`, `minimumApprovals`, and `isRequired`. List responses contain `items`, `page`, `pageSize`, and `total`. Dates and IDs are validated. Explicit stage IDs prevent a delayed browser action from being applied to a later stage. The frontend displays the current progress, approved and executed state, and approved but blocked state independently. Request creation is an internal domain action.

## Inventory and project lifecycle

- `POST /stock-movements` with `movementType: ADJUSTMENT` and `POST /inventory/inspections/:id/review` with `decision: APPLY` validate and authorize the original operation. With an active workflow they commit a `StockAdjustmentRequest`, approval request and stages, and required audits together. The response contains `outcome: "APPROVAL_REQUEST"`, `approvalRequestId`, `status`, `executionStatus`, and `failureReason`. The inventory screen links to the request. Without an active workflow those endpoints keep their immediate movement and inspection responses.
- No balance or movement is written in the submission transaction. An inspection with an open reconciliation request cannot be dismissed or applied separately. The stock adjustment payload keeps decimal-string original and target balances, the bigint revision, and verified inventory, inspection, location, company, and actor references. Linked movements and execution metadata provide the result. Bigints are serialized as decimal strings.
- A movement uses its required `requestKey`. For reconciliation, a client can supply a UUID `requestKey`; older clients use the inspection ID as the key. The same actor, key, and normalized payload return the existing outcome regardless of workflow activation changes. A conflicting payload returns 409. Partial uniqueness prevents multiple open approvals for one inspection. After rejection or cancellation, submit a new key if the count is still valid. After stock changes, record a new count.
- Final approval validates the current batch, material, expiration, quantities, balance revision, stock commitments, location and project lifecycle. The final decision, domain writes, movement and inspection updates, and audit writes commit in one Serializable transaction. Receipt and ordinary Issue retain their immediate behavior. Stock movements identify the original requester, and the approval decision and execution audits identify the approving or skipping actor and affected scope.
- Project closure detects pending adjustments and reconciliations through their durable operation link. Approved operations with execution still pending also block closure. Rejected, cancelled, and deterministically blocked operations cease to block the approval check. An unresolved physical count can still block closure independently. Existing transfer, procurement, damage, and allocation checks continue to apply.

## Future operation integrations

The workspace accepts definitions for transfer, procurement, damage disposal, and project reallocation. End-to-end enforcement and workspace request queries currently cover engine-managed stock adjustments. Legacy request rows retain their existing links and project closure behavior. Their visibility and safe mutation require per-operation adapters.

For Features #8, #9 and #12, the domain owner wires the applicable operation into its normal service entry points. The trusted contract is `ApprovalOperation`, `submitApproval`, `ApprovalExecutor`, and `transitionApproval` in `approval-engine.ts`.

1. Open a shared Serializable transaction. Authenticate and authorize the requester's original action, read the domain row and all affected relationships in that transaction, and provide a stable operation ID and requester ID. Use `AuthorizationScopeService` and the existing location scope helpers for supported relationships. Include source and destination projects/sites or warehouses for multi-location operations. Every scope must belong to the same company. Persist a durable operation with a unique approval link and idempotency identity.
2. Call `submitApproval` with the complete verified scopes. A null result permits the domain's immediate behavior. An approval result commits alongside the domain's pending record and required audits. Extend closure detection and scoped request queries before exposing the new operation.
3. At decision time reread the domain link, compare IDs and owner, and supply all current verified scopes. Each actionable permission must apply to every supplied scope. A source-only grant cannot authorize a cross-project operation. If different sides need separate authorities or a handoff, model that explicitly before enabling enforcement.
4. Implement an `ApprovalExecutor.prepare` phase that performs read-only domain validation and returns a writer for the same transaction. Deterministic domain refusals may block execution. The writer and `close` must propagate unexpected database or audit errors. `close` releases the domain guard on every terminal outcome. Domain write paths must enforce consistent idempotency and exclude alternate execution routes.

The current version leaves allocation APIs and other teammate-owned operation entry points on their existing behavior. Automatic step skipping, workflow replacement without an explicit deactivate/activate sequence, and existing inventory issue BUG-02 are outside this feature.

## Deferred UI improvements

- Hide stock record links when the viewer lacks inventory access to the linked record.
- Display batch codes in approval lists.
- Show the name of the actor who skipped a step in the approval timeline.
- Show pending reconciliation approval status in the inspections list.

## Migration and isolated acceptance fixture

Apply `20261203122000_dynamic_approval_workflow` only to an authorized target. It adds versioning, approval execution metadata, durable stock adjustments and database uniqueness. The migration preserves legacy records and stops atomically if more than one active legacy workflow exists for the same company and operation. Resolve that conflict explicitly before retrying. An active legacy definition with unsupported permissions or step configuration must be deactivated or replaced by an authorized company administrator before new adjustments can be submitted through it.

Use the PostgreSQL verification commands to verify `localhost:15433/rebuild_test_db`, set the test connection in `DATABASE_URL`, and deploy additive migrations there. Use a test-only `JWT_SECRET`. In `apps/backend`, set `APPROVAL_DEMO_PASSWORD` in the current shell to a test-only password of at least 12 characters and run `npm exec -- tsx prisma/approval-demo.ts`. The script verifies the connected database and prints randomized isolated account emails and scenario IDs. Each run creates a new isolated company pair and new role assignments. Run the backend and web app against this test environment and use the printed accounts. [Smart multi-site inventory](./smart-inventory.md)

| Scenario | Acceptance steps |
| --- | --- |
| Workflow management | Sign in as Manager. Open Workflows in the printed company, inspect the active two-stage version and warnings, create a new draft from it, and switch versions by deactivating and activating. |
| Direct adjustment | Sign in as Requester and adjust the printed stock ID at Harbor East Site. Verify the pending message, unchanged balances and an active Inventory review stage. Reviewer and Supervisor each approve it once. Supervisor approves the optional stage, or Manager explicitly skips it with a reason. Verify the executed request, stock balance, and movement history. |
| Inspection reconciliation | Use the printed warehouse stock under Inventory → Inspections. Review the preloaded count and choose Apply. While pending, both independent review actions are unavailable. Approve through the workflow, then verify the inspection is applied and condition movements link to the request. |
| Rejection and cancellation | Submit separate adjustments. Reviewer rejects one with a reason. Requester cancels another. Verify the timeline and unchanged stock. |
| Scope | Sign in as Restricted or External and check that the Harbor request is absent from inbox and history and its direct URL is unavailable. External can adjust the printed stock in the company without an active workflow and receives an immediate movement. |
| Stale stock | Queue a direct adjustment. Record a separate receipt on that stock before final approval. The approval resolves with execution blocked and a stock-changed message. Verify the only balance change is the receipt. |

For verification, run `npm test` in each app, `npm run build`, and `npm run lint`. With the dedicated database verified, set `RUN_DB_INTEGRATION=1` and run backend `npm test -- --maxWorkers=1` and `npm run test:e2e -- --maxWorkers=1 --testTimeout=30000 --hookTimeout=45000`. The latter includes the pre-existing root-route test.
