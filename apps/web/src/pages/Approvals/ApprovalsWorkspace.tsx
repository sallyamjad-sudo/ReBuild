import { useState } from 'react'
import { ApiError, query, type Page } from '../Projects/api'
import { Empty, Failure, Pager, Pending, Status } from '../Projects/components'
import { label } from '../Projects/format'
import { useMutation, useQuery, type Access } from '../Projects/project-hooks'
import {
  approvalLink,
  approvalStatus,
  type ApprovalResult,
} from './approval-outcome'
import {
  actionLabels,
  requestActions,
  stageProgress,
  type Action,
} from './approval-model'
import Workflows from './Workflows'
import './approvals.css'

export type ApprovalContext = {
  companies: {
    id: string
    name: string
    canReadWorkflows: boolean
    canManage: boolean
  }[]
  canReadHistory: boolean
  operationTypes: string[]
  permissions: {
    id: string
    code: string
    description: string | null
    operationType: string
  }[]
}

const navigation = [
  ['inbox', 'My Approvals'],
  ['my-requests', 'My Requests'],
  ['history', 'Approval History'],
  ['workflows', 'Workflows'],
] as const

const statuses = ['PENDING', 'IN_PROGRESS', 'APPROVED', 'REJECTED', 'CANCELLED']
const quantities = ['usable', 'quarantined', 'damaged'] as const
type Balances = Record<`${(typeof quantities)[number]}Quantity`, string>
type Person = { firstName: string; lastName: string }

type Stage = {
  id: string
  stepOrder: number
  name: string
  status: string
  isRequired: boolean
  approvedCount: number
  requiredApprovals: number
  activatedAt: string | null
  completedAt: string | null
  resolutionReason: string | null
  resolvedById: string | null
  decisions: {
    id: string
    decision: string
    decidedById: string
    decidedBy: Person
    decidedAt: string
    comment: string | null
  }[]
}

type Request = Pick<
  ApprovalResult,
  'status' | 'executionStatus' | 'failureReason'
> & {
  id: string
  operationType: string
  workflow: { name: string; version: number }
  operation: {
    kind: 'TRANSFER'
    material: { name: string; baseUnit: string }
    locationName: string
    destinationName: string
    companyName?: string
    batchCode: string
    quantity: string
    shipmentHref: string
  } | {
    kind: 'DAMAGE_DISPOSAL'
    material: { name: string; baseUnit: string }
    locationName: string
    companyName?: string
    batchCode: string
    wasteType: 'RECYCLING' | 'DISPOSAL'
    status: string
    quantity: string
    reason: string
    reportHref: string
  } | {
    kind: 'DIRECT' | 'RECONCILIATION'
    material: { name: string; baseUnit: string }
    companyName: string
    locationName: string
    batchCode: string
    reason: string
    originalBalances: Balances
    targetBalances: Balances
    movementIds: string[]
    inventoryStockId: string
    inspectionId: string | null
  }
  requestedAt: string
  completedAt: string | null
  executedAt: string | null
  resolutionReason: string | null
  requestedById: string
  requestedBy: Person
  resolvedById: string | null
  currentStepOrder: number | null
  stages: Stage[]
  capabilities: { canDecide: boolean; canCancel: boolean; canSkip: boolean }
}

function dateTime(value: string) {
  return new Date(value).toLocaleString()
}

function title(request: Request) {
  if (request.operation.kind === 'DAMAGE_DISPOSAL')
    return request.operation.wasteType === 'RECYCLING' ? 'Damage recycling' : 'Damage disposal'
  return request.operation.kind === 'TRANSFER' ? 'Transfer dispatch' : request.operation.kind === 'DIRECT'
    ? 'Stock adjustment'
    : 'Inspection reconciliation'
}

function requestStatus(request: Request) {
  if (request.operation.kind === 'DAMAGE_DISPOSAL' && request.status === 'APPROVED' && request.executionStatus === 'EXECUTED')
    return request.operation.status === 'COMPLETED' ? 'Removal confirmed' :
      request.operation.status === 'CANCELLED' ? 'Operation cancelled' : 'Approved for physical removal'
  return request.operation.kind === 'TRANSFER' && request.status === 'APPROVED' && request.executionStatus === 'EXECUTED'
    ? 'Approved for preparation' : approvalStatus(request)
}

export default function ApprovalsWorkspace({ access }: { access: Access }) {
  const [revision, setRevision] = useState(0)
  const [notification, setNotification] = useState<ApprovalResult>()
  const result = useQuery<ApprovalContext>(
    access,
    '/approvals/context',
    revision,
    { keepDataOnRefresh: true },
  )
  const [, , section, id] = location.pathname.split('/')
  const params = new URLSearchParams(location.search)
  const selected =
    section === 'requests' ? 'request' : (params.get('tab') ?? 'inbox')
  const refresh = () => setRevision((value) => value + 1)

  return (
    <div className="approval-workspace">
      <header className="pm-heading">
        <h1>Approvals</h1>
        <button type="button" onClick={refresh}>
          Refresh approvals
        </button>
      </header>
      <Failure error={result?.error} retry={refresh} />
      {!result && <Pending />}
      {result?.data && (
        <>
          <nav className="approval-tabs" aria-label="Approval sections">
            {navigation
              .filter(
                ([key]) => key !== 'history' || result.data?.canReadHistory,
              )
              .filter(
                ([key]) =>
                  key !== 'workflows' ||
                  result.data?.companies.some((c) => c.canReadWorkflows),
              )
              .map(([key, name]) => (
                <a
                  key={key}
                  href={'/approvals' + query({ tab: key })}
                  aria-current={selected === key ? 'page' : undefined}
                >
                  {name}
                </a>
              ))}
          </nav>
          {notification && (
            <div role="status" className="pm-feedback">
              <strong>{notification.operationType === 'TRANSFER' && notification.executionStatus === 'EXECUTED'
                ? 'Transfer approved for preparation' : approvalStatus(notification)}</strong>
              {notification.failureReason && (
                <p>{notification.failureReason}</p>
              )}
            </div>
          )}
          {selected === 'request' && id ? (
            <RequestDetail
              access={access}
              id={id}
              revision={revision}
              completed={(data) => {
                setNotification(data)
                refresh()
              }}
              actionRecorded={!!notification}
            />
          ) : selected === 'workflows' &&
            result.data.companies.some((c) => c.canReadWorkflows) ? (
            <Workflows
              access={access}
              context={result.data}
              revision={revision}
              refresh={refresh}
            />
          ) : (
            <Requests
              access={access}
              context={result.data}
              revision={revision}
              view={
                selected === 'my-requests' ||
                (selected === 'history' && result.data.canReadHistory)
                  ? selected
                  : 'inbox'
              }
            />
          )}
        </>
      )}
    </div>
  )
}

function Requests({
  access,
  context,
  revision,
  view,
}: {
  access: Access
  context: ApprovalContext
  revision: number
  view: 'inbox' | 'my-requests' | 'history'
}) {
  const [filters, setFilters] = useState({
    companyId: '',
    operationType: '',
    status: '',
    from: '',
    to: '',
  })
  const [page, setPage] = useState(1)
  const results = useQuery<Page<Request>>(
    access,
    `/approvals/${view}` + query({ ...filters, page }),
    revision,
  )
  function filter(name: keyof typeof filters, value: string) {
    setPage(1)
    setFilters({ ...filters, [name]: value })
  }
  return (
    <section className="pm-panel" aria-labelledby="approval-list-title">
      <h2 id="approval-list-title">
        {navigation.find(([name]) => name === view)?.[1]}
      </h2>
      <div className="approval-filters">
        <label>
          Company
          <select
            value={filters.companyId}
            onChange={(event) => filter('companyId', event.target.value)}
          >
            <option value="">All authorized companies</option>
            {context.companies.map((company) => (
              <option key={company.id} value={company.id}>
                {company.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Operation
          <select
            value={filters.operationType}
            onChange={(event) => filter('operationType', event.target.value)}
          >
            <option value="">All operations</option>
            {context.operationTypes.map((type) => (
              <option key={type} value={type}>
                {label(type)}
              </option>
            ))}
          </select>
        </label>
        {view !== 'inbox' && (
          <>
            <label>
              Status
              <select
                value={filters.status}
                onChange={(event) => filter('status', event.target.value)}
              >
                <option value="">All statuses</option>
                {statuses.map((status) => (
                  <option key={status} value={status}>
                    {label(status)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Requested from
              <input
                type="date"
                value={filters.from}
                max={filters.to || undefined}
                onChange={(event) => filter('from', event.target.value)}
              />
            </label>
            <label>
              Requested through
              <input
                type="date"
                value={filters.to}
                min={filters.from || undefined}
                onChange={(event) => filter('to', event.target.value)}
              />
            </label>
          </>
        )}
      </div>
      <Failure error={results?.error} />
      {!results && <Pending />}
      {results?.data && (
        <>
          {!results.data.items.length && (
            <Empty>No approval requests match these filters.</Empty>
          )}
          <ul className="approval-list">
            {results.data.items.map((request) => {
              const step = request.stages.find(
                (stage) => stage.stepOrder === request.currentStepOrder,
              )
              return (
                <li key={request.id}>
                  <div>
                    <a href={approvalLink(request.id)}>
                      {title(request)} · {request.operation.material.name}
                    </a>
                    <p>
                      {request.operation.kind === 'TRANSFER' ? request.operation.destinationName :
                        request.operation.kind === 'DAMAGE_DISPOSAL' ? request.operation.locationName : request.operation.companyName} ·{' '}
                      {request.operation.locationName} ·{' '}
                      {dateTime(request.requestedAt)}
                    </p>
                    {step && (
                      <small>
                        {step.name} ·{' '}
                        {stageProgress(
                          step.approvedCount,
                          step.requiredApprovals,
                        )}
                      </small>
                    )}
                  </div>
                  <strong>{approvalStatus(request)}</strong>
                </li>
              )
            })}
          </ul>
          <Pager {...results.data} onPage={setPage} />
        </>
      )}
    </section>
  )
}

function RequestDetail({
  access,
  id,
  revision,
  completed,
  actionRecorded,
}: {
  access: Access
  id: string
  revision: number
  completed: (data: ApprovalResult) => void
  actionRecorded: boolean
}) {
  const result = useQuery<Request>(
    access,
    '/approvals/requests/' + encodeURIComponent(id),
    revision,
  )
  if (result?.error) {
    if (
      actionRecorded &&
      result.error instanceof ApiError &&
      result.error.status === 404
    )
      return <a href="/approvals">Back to My Approvals</a>
    return <Failure error={result.error} />
  }
  if (!result?.data) return <Pending>Loading approval request…</Pending>
  const request = result.data
  const operation = request.operation
  const active = request.stages.find(
    (step) =>
      step.stepOrder === request.currentStepOrder && step.status === 'ACTIVE',
  )
  return (
    <>
      <section className="pm-panel">
        <div className="pm-heading">
          <h2>{title(request)}</h2>
          <strong>{requestStatus(request)}</strong>
        </div>
        <p>
          {operation.kind === 'TRANSFER' ? `${operation.locationName} → ${operation.destinationName}`
            : operation.kind === 'DAMAGE_DISPOSAL' ? operation.locationName : `${operation.companyName} · ${operation.locationName}`}
        </p>
        <p>
          {operation.material.name} · Batch {operation.batchCode}
        </p>
        <p>
          {request.workflow.name} · Version {request.workflow.version} ·
          Requested {dateTime(request.requestedAt)}
        </p>
        <p>
          Requested by {request.requestedBy.firstName}{' '}
          {request.requestedBy.lastName}
        </p>
        {operation.kind === 'TRANSFER'
          ? <p><strong>Quantity</strong> {operation.quantity} {operation.material.baseUnit}</p>
          : <p><strong>Reason</strong> {operation.reason}</p>}
        {operation.kind === 'DAMAGE_DISPOSAL' && <p><strong>Quantity</strong> {operation.quantity} {operation.material.baseUnit}</p>}
        {request.failureReason && (
          <p className="pm-feedback pm-error">{request.failureReason}</p>
        )}
        {request.resolutionReason && (
          <p className="pm-feedback">{request.resolutionReason}</p>
        )}
        {request.completedAt && (
          <p>Approval resolved {dateTime(request.completedAt)}</p>
        )}
        {request.executedAt && operation.kind !== 'TRANSFER' && operation.kind !== 'DAMAGE_DISPOSAL' && (
          <p>
            Stock updated {dateTime(request.executedAt)} ·{' '}
            {operation.movementIds.length} recorded movements
          </p>
        )}
        {operation.kind === 'TRANSFER' ? <a href={operation.shipmentHref}>View shipment</a>
          : operation.kind === 'DAMAGE_DISPOSAL' ? <a href={operation.reportHref}>View damage report</a> : <>
        <table className="approval-balances">
          <caption>Stock balances in {operation.material.baseUnit}</caption>
          <thead>
            <tr>
              <th scope="col">Condition</th>
              <th scope="col">At submission</th>
              <th scope="col">Requested balance</th>
            </tr>
          </thead>
          <tbody>
            {quantities.map((condition) => (
              <tr key={condition}>
                <th scope="row">{condition}</th>
                <td>{operation.originalBalances[`${condition}Quantity`]}</td>
                <td>{operation.targetBalances[`${condition}Quantity`]}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <a
          href={
            '/inventory' +
            query({
              tab: operation.inspectionId ? 'inspections' : 'stock',
              stockId: operation.inventoryStockId,
            })
          }
        >
          {operation.inspectionId
            ? 'View inventory inspections'
            : 'View stock record'}
        </a>
        </>}
      </section>
      <section className="pm-panel">
        <h2>Approval timeline</h2>
        <ol className="approval-timeline">
          {request.stages.map((stage) => (
            <li key={stage.id}>
              <div className="pm-heading">
                <strong>{stage.name}</strong>
                <Status value={stage.status} />
              </div>
              <p>
                {stage.isRequired ? 'Required' : 'Optional'} ·{' '}
                {stageProgress(stage.approvedCount, stage.requiredApprovals)}
              </p>
              {stage.activatedAt && (
                <small>Opened {dateTime(stage.activatedAt)}</small>
              )}
              {stage.resolutionReason && <p>{stage.resolutionReason}</p>}
              {stage.status === 'SKIPPED' && stage.resolvedById && (
                <p className="approval-identifier">
                  Skipped by {stage.resolvedById}
                </p>
              )}
              {stage.decisions.length > 0 && (
                <ul>
                  {stage.decisions.map((decision) => (
                    <li key={decision.id}>
                      <strong>{label(decision.decision)}</strong> ·{' '}
                      {dateTime(decision.decidedAt)}
                      <div>
                        {decision.decidedBy.firstName}{' '}
                        {decision.decidedBy.lastName}
                      </div>
                      {decision.comment && <p>{decision.comment}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
        <DecisionForm
          key={active?.id ?? request.status}
          access={access}
          request={request}
          step={active}
          completed={completed}
        />
      </section>
    </>
  )
}

function DecisionForm({
  access,
  request,
  step,
  completed,
}: {
  access: Access
  request: Request
  step?: Stage
  completed: (data: ApprovalResult) => void
}) {
  const actions = requestActions(request.capabilities, step)
  const [action, setAction] = useState<Action>()
  const selected = action && actions.includes(action) ? action : actions[0]
  const mutation = useMutation(access)
  if (!selected) return null
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        const reason = String(form.get('reason') ?? '').trim()
        const endpoint =
          selected === 'CANCELLED'
            ? 'cancel'
            : selected === 'SKIPPED'
              ? 'skip'
              : 'decisions'
        const body =
          selected === 'CANCELLED'
            ? { reason }
            : selected === 'SKIPPED'
              ? { reason, stepId: step?.id }
              : {
                  decision: selected,
                  stepId: step?.id,
                  reason: reason || undefined,
                }
        void mutation.submit<ApprovalResult>(
          `/approvals/requests/${request.id}/${endpoint}`,
          'POST',
          body,
          completed,
        )
      }}
    >
      <fieldset className="approval-filters" disabled={mutation.busy}>
        <legend>Resolve approval</legend>
        <label>
          Action
          <select
            value={selected}
            onChange={(event) => setAction(event.target.value as Action)}
          >
            {actions.map((item) => (
              <option key={item} value={item}>
                {actionLabels[item]}
              </option>
            ))}
          </select>
        </label>
        <label>
          {selected === 'APPROVED' ? 'Comment (optional)' : 'Reason'}
          <textarea
            name="reason"
            rows={3}
            maxLength={1000}
            required={selected !== 'APPROVED'}
          />
        </label>
        <button className="pm-primary">
          {mutation.busy ? 'Saving…' : actionLabels[selected]}
        </button>
      </fieldset>
      <Failure error={mutation.error} />
    </form>
  )
}
