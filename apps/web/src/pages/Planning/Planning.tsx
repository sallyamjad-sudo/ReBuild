import { useState, type FormEvent } from 'react'
import {
  api,
  ApiError,
  type Project,
  type Place,
  type PlaceDetail,
} from '../Projects/api'
import { useQuery, type Access } from '../Projects/project-hooks'
import {
  actions,
  areas,
  requestFor,
  targets,
  uuid,
  type Area,
  type Grant,
  type Action,
  type Fields,
  type Scope,
  type Line,
} from './contracts'
import { Results } from './Results'
import { label } from './contracts'
import type { Request as MaterialRequest } from '../MaterialMatching/matching-model'
import type { Material } from '../Inventory/inventory-api'
import { lazy, Suspense } from 'react'
const Example = lazy(() => import('../MaterialDemand/MaterialDemand'))
import './planning.css'

const dates = [
  'from',
  'to',
  'deadline',
  'scenarioDeadline',
  'expectedDeliveryDate',
  'assessmentDate',
]
const numbers: Record<string, [number, number]> = {
  historyWeeks: [4, 26],
  horizonDays: [1, 90],
  planningHorizonDays: [0, 365],
}
const amounts = [
  'safetyStock',
  'usable',
  'damaged',
  'quarantined',
  'quantity',
  'requiredQuantity',
  'maxQuantity',
]
function Input({
  field,
  initial = '',
  prefix = '',
  options,
}: {
  field: string
  initial?: string
  prefix?: string
  options?: { value: string; label: string }[]
}) {
  const key = field.replace('?', '')
  const required = !field.endsWith('?')
  const name = prefix + key
  const choices =
    key === 'target'
      ? targets
      : key === 'kind'
        ? ['INVOICE', 'DELIVERY_NOTE', 'CERTIFICATE']
        : null
  const id = key.endsWith('Id') || key === 'requestKey'
  const range = numbers[key]
  const type = dates.includes(key)
    ? 'date'
    : key === 'deadlineTime'
      ? 'datetime-local'
      : key === 'file'
        ? 'file'
        : range
          ? 'number'
          : 'text'
  const pattern = id
    ? uuid
    : key === 'currencyCode'
      ? '[A-Z]{3}'
      : amounts.includes(key)
        ? '[0-9]{1,15}([.][0-9]{1,3})?'
        : undefined
  return (
    <label>
      {label(key)}
      {!required ? ' (optional)' : ''}
      {choices || options ? (
        <select name={name} required={required} defaultValue={initial}>
          {!required && <option value="">Choose</option>}
          {choices?.map((c) => (
            <option key={c}>{c}</option>
          ))}
          {options?.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          name={name}
          readOnly={key === 'requestKey'}
          list={
            key === 'materialId'
              ? 'catalog'
              : key === 'requestItemId'
                ? 'requests'
                : undefined
          }
          type={type}
          required={required}
          min={range?.[0]}
          max={range?.[1]}
          pattern={pattern}
          placeholder={
            id
              ? 'UUID'
              : key === 'currencyCode'
                ? 'ISO currency code'
                : undefined
          }
          defaultValue={
            type === 'file'
              ? undefined
              : initial ||
                (['damaged', 'quarantined', 'usable', 'safetyStock'].includes(
                  key,
                )
                  ? '0'
                  : '')
          }
        />
      )}
    </label>
  )
}
type Props = { area: Area; access: Access; grants: Grant[] }
function Operation({
  a,
  area,
  access,
  scope,
  defaultLocation,
  order,
  workflow,
  onWorkflow,
  fieldOptions,
}: {
  a: Action
  area: Area
  access: Access
  scope: Scope
  defaultLocation: string
  order: string
  workflow: Fields
  onWorkflow: (fields: Fields, value: unknown) => void
  fieldOptions: Record<string, { value: string; label: string }[]>
}) {
  const [count, setCount] = useState(1)
  const [key, setKey] = useState(() =>
    a.fields.includes('requestKey') ? crypto.randomUUID() : '',
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<unknown>()
  const [posted, setPosted] = useState(false)
  const [saved, setSaved] = useState<Fields>({})
  const initial: Fields = {
    ...workflow,
    orderId: order || workflow.orderId || '',
    locationId: defaultLocation,
    requestKey: key,
  }
  const [selection, setSelection] = useState('')
  const approval = a.fields.includes('stepId') && a.status !== 'CANCELLED'
  const parent = approval ? 'requestId' : a.fields.includes('batchId') ? 'orderId' : 'purchaseRequestItemId'
  const parents = fieldOptions[parent] ?? []
  const selected = [selection, initial[parent]].find(id => parents.some(p => p.value === id)) ?? parents[0]?.value
  const approvalPath = approval && selected && fieldOptions.approvalAccess
    ? '/projects/'+scope.projectId+'/purchase-requests/'+selected+'/approval' : undefined
  const approvalInfo = useQuery<{ approvalStepInstances: {id:string; stepOrder:number}[] } | null>(access, approvalPath)
  const activeStep = approvalInfo?.data?.approvalStepInstances[0]
  const [target, setTarget] = useState(initial.target || targets[0])
  const [record, setRecord] = useState(initial.targetId || '')
  const targetOptions = fieldOptions['target-' + target]
  const recordId = targetOptions?.some(option => option.value === record) ? record : targetOptions?.[0]?.value
  const documents = useQuery<{id:string; originalFileName:string; uploadedAt:string}[]>(
    access,
    a.fields.includes('documentId') && recordId
      ? '/projects/'+scope.projectId+'/documents/'+target+'/'+recordId : undefined,
  )
  const receipt = a.path.endsWith('/receipts')
  const fields = a.fields.split(' ').filter(Boolean)
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy || posted) return
    const form = new FormData(e.currentTarget)
    const fields: Fields = {},
      lines: Line[] = []
    for (const [name, value] of form)
      if (typeof value === 'string' && value.trim() && !name.includes('.'))
        fields[name] = value.trim()
    if (a.fields.includes('items'))
      for (let i = 0; i < count; i++) {
        const get = (k: string) => String(form.get(i + '.' + k) ?? '').trim()
        lines.push({
          itemCode: get('itemCode'),
          materialId: get('materialId'),
          description: get('description'),
          unit: get('unit'),
          quantity: get('quantity'),
          estimatedUnitCost: get('estimatedUnitCost') || undefined,
        })
      }
    setError('')
    setResult(undefined)
    try {
      if (approvalPath && activeStep) fields.stepId = activeStep.id
      const { path, method, body } = requestFor(a, scope, fields, lines)
      if (
        ((area === 'procurement' && method !== 'GET') ||
          path.endsWith('confirm-transfer')) &&
        !window.confirm(
          a.title +
            '? ' +
            (receipt
              ? 'Verify quantities and destination before posting.'
              : (a.note ?? 'Confirm this action.')),
        )
      )
        return
      setBusy(true)
      if (form.has('file')) {
        form.delete('target')
        form.delete('targetId')
        for (const k of ['kind', 'previousDocumentId'])
          if (!fields[k]) form.delete(k)
      }
      const download = path.endsWith('/content')
      const data = await api<unknown>(path, access.session, {
        method,
        body: form.has('file') ? form : body,
        headers: download ? { Accept: 'application/octet-stream' } : {},
      })
      if (download && data instanceof Blob) {
        const url = URL.createObjectURL(data)
        const link = document.createElement('a')
        link.href = url
        link.download = 'document-' + fields.documentId
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 30000)
        setResult('Download started')
      } else {
        setResult(data)
        setSaved(fields)
        onWorkflow(fields, data)
        if (receipt) setPosted(true)
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) access.expire()
      else
        setError(
          (err instanceof Error ? err.message : 'Request failed') +
            (err instanceof ApiError &&
            err.status === 409 &&
            (area === 'assessments' || area === 'material-demand')
              ? ' Check for unallocated project demand before retrying.'
              : ''),
        )
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <form onSubmit={submit} onChange={event => {
        const input = event.target
        if (!(input instanceof HTMLSelectElement)) return
        if (input.name === parent) setSelection(input.value)
        if (input.name === 'target') { setTarget(input.value); setRecord('') }
        if (input.name === 'targetId') setRecord(input.value)
      }}>
        <h2>{a.title}</h2>
        {a.note && <p>{a.note}</p>}
        {activeStep && <p>Active approval step {activeStep.stepOrder}</p>}
        {!!approvalInfo?.error && <p role="alert">Unable to verify the active approval step. Reload before deciding.</p>}
        <fieldset disabled={busy || posted || (!!approvalPath && (!approvalInfo || !!approvalInfo.error))}>
          <div className="planning-grid">
            {fields
              .filter((f) => f !== 'items' && !(f === 'stepId?' && (approvalPath || a.status === 'CANCELLED')))
              .map((f) => (
                <Input
                  key={receipt ? f + key : f}
                  field={f}
                  initial={initial[f] ?? ''}
                  options={f === 'targetId' ? targetOptions :
                    f === 'documentId' && recordId ? (documents?.data ?? []).map(d => ({ value:d.id, label:d.originalFileName+' / '+d.uploadedAt })) :
                    f === 'batchId' ? fieldOptions['batch-'+selected] ?? [] :
                    f === 'supplierCommitmentId' ? fieldOptions['commitment-'+selected] ?? [] : fieldOptions[f]}
                />
              ))}
          </div>
          {fields.includes('items') && (
            <>
              {Array.from({ length: count }, (_, i) => (
                <div key={i}>
                  <h3>Item {i + 1}</h3>
                  <div className="planning-grid">
                    {[
                      'itemCode',
                      'materialId',
                      'description',
                      'unit',
                      'quantity',
                      'estimatedUnitCost?',
                    ].map((f) => (
                      <Input key={f} field={f} prefix={i + '.'} options={fieldOptions[f.replace('?', '')]} />
                    ))}
                  </div>
                </div>
              ))}
              <button type="button" onClick={() => setCount(count + 1)}>
                Add line
              </button>{' '}
              <button
                type="button"
                disabled={count === 1}
                onClick={() => setCount(count - 1)}
              >
                Remove last line
              </button>
            </>
          )}
          <button
            type="submit"
            className="planning-primary"
            disabled={a.path.includes(':projectId') && !scope.projectId}
          >
            {busy
              ? 'Working…'
              : a.method === 'GET'
                ? 'Load ' + a.title
                : a.title}
          </button>
        </fieldset>
        {receipt && posted && (
          <button
            type="button"
            onClick={() => {
              setSelection('')
              setKey(crypto.randomUUID())
              setPosted(false)
              setResult(undefined)
            }}
          >
            Start a separate receipt
          </button>
        )}
      </form>
      {!!documents?.error && <p role="alert">Unable to load documents for this record.</p>}
      {error && <p role="alert">{error}</p>}
      {result !== undefined && (
        <section aria-live="polite">
          <h2>Result</h2>
          <p>
            Selected context / {a.title} / {scope.companyId}{' '}
            {scope.projectId && ' / ' + scope.projectId}{' '}
            {scope.siteId && ' / ' + scope.siteId}
          </p>
          {receipt && <p>Receipt key · {saved.requestKey}</p>}
          <Results value={result} area={area} />
          {area === 'what-if' && workflow.requestItemId && workflow.runId && (
            <a href={'/optimization?' + new URLSearchParams({company:scope.companyId,project:scope.projectId,site:scope.siteId,requestItem:workflow.requestItemId,runId:workflow.runId})}>
              Return to the saved recommendation
            </a>
          )}
          {a.path.endsWith('confirm-transfer') && saved.requestItemId && (
            <a href={'/transfer-logistics/'+saved.requestItemId}>Plan shipment for this reservation</a>
          )}
          {area === 'optimization' && workflow.requestItemId && workflow.runId && (
            <a href={`/what-if?company=${encodeURIComponent(scope.companyId)}&project=${encodeURIComponent(scope.projectId)}&site=${encodeURIComponent(scope.siteId)}&requestItem=${encodeURIComponent(workflow.requestItemId)}&runId=${encodeURIComponent(workflow.runId)}`}>
              Continue to What-if for this request
            </a>
          )}
          {area === 'optimization' && workflow.requestItemId && (
            <a href={`/material-matching?request=${encodeURIComponent(workflow.requestId ?? '')}&item=${encodeURIComponent(workflow.requestItemId)}`}>
              Open matching and reservation workflow
            </a>
          )}
          {area === 'procurement' && workflow.orderId && (
            <a href={`/procurement?company=${encodeURIComponent(scope.companyId)}&project=${encodeURIComponent(scope.projectId)}&site=${encodeURIComponent(scope.siteId)}&order=${encodeURIComponent(workflow.orderId)}`}>
              Continue with this purchase order
            </a>
          )}
        </section>
      )}
    </>
  )
}

function Context({
  area,
  access,
  grants,
  companyId,
  order,
}: Props & { companyId: string; order: string }) {
  const routeParams = new URLSearchParams(globalThis.location?.search ?? '')
  const [project, setProject] = useState(routeParams.get('project') ?? '')
  const [site, setSite] = useState(routeParams.get('site') ?? '')
  const [tab, setTab] = useState('')
  const [suppliers, setSuppliers] = useState<{value:string; label:string}[]>([])
  const [demands, setDemands] = useState<{value:string; label:string}[]>([])
  const [workflow, setWorkflow] = useState<Fields>(() => Object.fromEntries(
    ['requestItem', 'runId', 'requestId', 'order'].flatMap((key) => {
      const value = routeParams.get(key)
      const target = key === 'requestItem' ? 'requestItemId' : key === 'order' ? 'orderId' : key
      return value && new RegExp('^' + uuid + '$').test(value) ? [[target, value]] : []
    }),
  ))
  const [workflowRevision, setWorkflowRevision] = useState(0)
  const projects = useQuery<{ items: Project[] }>(
    access,
    '/projects?archived=false&page=1&pageSize=50&companyId=' +
      encodeURIComponent(companyId),
  )
  const projectId = new RegExp('^' + uuid + '$').test(project) ? project : ''
  const sites = useQuery<{ items: Place[] }>(
    access,
    projectId
      ? '/sites?projectId=' + projectId + '&page=1&pageSize=50'
      : undefined,
  )
  const siteId = new RegExp('^' + uuid + '$').test(site) ? site : ''
  const detail = useQuery<PlaceDetail>(
    access,
    siteId ? '/sites/' + siteId : undefined,
  )
  const catalog = useQuery<Material[]>(
    access,
    [
      'assessments',
      'material-demand',
      'procurement',
      'analytics',
      'predictive',
      'suppliers',
    ].includes(area)
      ? '/materials'
      : undefined,
  )
  const requests = useQuery<MaterialRequest[]>(
    access,
    projectId &&
      ['optimization', 'what-if', 'procurement'].includes(area) &&
      grants.some(
        (g) => g.companyId === companyId && g.code === 'material_requests.read',
      )
      ? '/material-requests?companyId=' + companyId + '&projectId=' + projectId
      : undefined,
    workflowRevision,
  )
  const procurementRead = grants.some(
    (g) => g.companyId === companyId && g.code === 'procurement.read',
  )
  const boqs = useQuery<{ id: string; code?: string; title?: string; status?: string }[]>(
    access,
    area === 'procurement' && projectId && grants.some((g) => g.code === 'boq.read' && g.companyId === companyId)
      ? `/projects/${projectId}/boqs`
      : undefined,
    workflowRevision,
  )
  const purchaseRequests = useQuery<{ id: string; clientReference?: string; status?: string; purchaseRequestItems?: {id:string; requestedQuantity:string; unit:string; commitments:{value:string; label:string}[]}[] }[]>(
    access,
    area === 'procurement' && projectId && procurementRead
      ? `/projects/${projectId}/purchase-requests`
      : undefined,
    workflowRevision,
  )
  const purchaseOrders = useQuery<{ id: string; orderNumber?: string; status?: string; batches:{value:string; label:string}[] }[]>(
    access,
    area === 'procurement' && projectId && procurementRead
      ? `/projects/${projectId}/purchase-orders`
      : undefined,
    workflowRevision,
  )
  const scope = { companyId, projectId, siteId }
  const options = actions(area, grants, scope)
  const active = options.find((a) => a.title === tab) ?? options[0]
  const requestItems = (requests?.data ?? []).flatMap((request) =>
    (request.materialRequestItems ?? [])
      .filter(() => !siteId || request.siteId === siteId)
      .map((item) => ({
        value: item.id,
        requestId: request.id,
        label: `${item.material?.name ?? item.materialId} · ${item.requestedQuantity} ${item.unit} · ${request.notes || request.status}`,
      })),
  )
  const fieldOptions: Record<string, { value: string; label: string }[]> = {
    materialId: (catalog?.data ?? []).map((material) => ({
      value: material.id,
      label: `${material.name} · ${material.baseUnit}`,
    })),
    locationId: detail?.data?.inventoryLocation
      ? [{ value: detail.data.inventoryLocation.id, label: detail.data.name }]
      : [],
    requestItemId: requestItems,
    ...(suppliers.length ? { supplierId: suppliers } : {}),
    demandId: demands.length ? demands : workflow.demandId
      ? [{ value: workflow.demandId, label: workflow.demandLabel ?? 'Latest selected demand' }]
      : [],
    purchaseRequestItemId: (purchaseRequests?.data ?? []).filter(r => r.status === 'APPROVED').flatMap(r =>
      (r.purchaseRequestItems ?? []).map(i => ({value:i.id, label: [r.clientReference ?? r.id.slice(0,8), i.requestedQuantity, i.unit].join(' ')}))),
    ...Object.fromEntries((purchaseRequests?.data ?? []).flatMap(r => (r.purchaseRequestItems ?? []).map(i => ['commitment-'+i.id, i.commitments]))),
    ...Object.fromEntries((purchaseOrders?.data ?? []).map(o => ['batch-'+o.id, o.batches])),
    runId: workflow.runId ? [{ value: workflow.runId, label: 'Latest optimization run' }] : [],
    boqId: (boqs?.data ?? []).map((row) => ({ value: row.id, label: `${row.code ?? row.id.slice(0, 8)} · ${row.title ?? row.status ?? 'BOQ'}` })),
    requestId: (purchaseRequests?.data ?? []).map((row) => ({ value: row.id, label: `${row.clientReference ?? row.id.slice(0, 8)} · ${row.status ?? 'Purchase request'}` })),
    orderId: (purchaseOrders?.data ?? []).map((row) => ({ value: row.id, label: `${row.orderNumber ?? row.id.slice(0, 8)} · ${row.status ?? 'Purchase order'}` })),
  }
  if (grants.some(g => g.companyId === companyId && g.code === 'approval.request.read' && (!g.projectId || g.projectId === projectId))) fieldOptions.approvalAccess = []
  if (boqs?.data) fieldOptions['target-boqs'] = fieldOptions.boqId
  if (purchaseRequests?.data) fieldOptions['target-purchase-requests'] = fieldOptions.requestId
  if (purchaseOrders?.data) fieldOptions['target-purchase-orders'] = fieldOptions.orderId
  const ids = new Map(
    grants
      .filter((g) => g.companyId === companyId && g.projectId)
      .map((g) => [g.projectId, g.projectId]),
  )
  for (const p of projects?.data?.items ?? [])
    if (p.companyId === companyId) ids.set(p.id, p.name)
  const places = new Map(
    grants
      .filter(
        (g) =>
          g.companyId === companyId && g.projectId === projectId && g.siteId,
      )
      .map((g) => [g.siteId, g.siteId]),
  )
  for (const p of sites?.data?.items ?? []) places.set(p.id, p.name)
  return (
    <>
      <div className="planning-grid">
        <label>
          Project
          <select
            value={project}
            onChange={(e) => {
              setProject(e.target.value)
              setSite('')
              setTab('')
              setWorkflow({}); setSuppliers([]); setDemands([])
            }}
          >
            <option value="">Select project</option>
            {[...ids].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <datalist id="catalog">
          {catalog?.data?.map((m) => (
            <option value={m.id} key={m.id}>
              {m.name} ({m.baseUnit})
            </option>
          ))}
        </datalist>
        <label>
          Site
          <select
            value={site}
            onChange={(e) => { setSite(e.target.value); setWorkflow({}); setSuppliers([]); setDemands([]) }}
          >
            <option value="">All project sites</option>
            {[...places].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
      </div>
      {projectId && (
        <p>
          {ids.get(projectId) ?? projectId}{' '}
          {siteId && ' / ' + (places.get(siteId) ?? siteId)}
        </p>
      )}
      {!!projects?.error && (
        <p>Project list unavailable. You can use an authorized project ID.</p>
      )}
      {!active ? (
        <p>Select an authorized project or site to view actions.</p>
      ) : (
        <>
          <nav aria-label="Operations">
            {options.map((o) => (
              <button
                key={o.title}
                aria-pressed={active === o}
                onClick={() => setTab(o.title)}
              >
                {o.title}
              </button>
            ))}
          </nav>
          {active.path.includes(':projectId') && !projectId ? (
            <p>Select a project to continue.</p>
          ) : (
            <Operation
              key={[projectId, siteId, active.title].join(':')}
              a={active}
              area={area}
              access={access}
              scope={scope}
              defaultLocation={detail?.data?.inventoryLocation?.id ?? ''}
              order={order}
              workflow={workflow}
              onWorkflow={(fields, value) => {
                const data = typeof value === 'object' && value !== null && !Array.isArray(value)
                  ? value as Record<string, unknown>
                  : undefined
                const next = { ...workflow, ...fields }
                const selectedItem = requestItems.find((item) => item.value === fields.requestItemId)
                if (selectedItem) next.requestId = selectedItem.requestId
                if (typeof data?.id === 'string') {
                  if (active.path === 'boqs' || active.path.endsWith('/boqs')) next.boqId = data.id
                  if (active.path.endsWith('/purchase-requests')) next.requestId = data.id
                  if (active.path.endsWith('/purchase-orders')) next.orderId = data.id
                }
                if (area === 'suppliers' && Array.isArray(data?.candidates)) {
                  setSuppliers(data.candidates.map(c => ({ value: c.id, label: c.name })))
                }
                if (Array.isArray(data?.bOQItems)) {
                  setDemands(data.bOQItems.filter(i => i.demand?.id).map(i => ({
                    value: i.demand.id, label: [i.itemCode,i.description,i.demand.requiredQuantity,i.unit].join(' '),
                  })))
                  const first = data.bOQItems[0]
                  if (typeof first === 'object' && first !== null) {
                    const item = first as Record<string, unknown>
                    const demand = typeof item.demand === 'object' && item.demand !== null
                      ? item.demand as Record<string, unknown>
                      : undefined
                    if (typeof demand?.id === 'string') {
                      next.demandId = demand.id
                      next.demandLabel = `${String(item.itemCode ?? 'BOQ demand')} · ${String(demand.requiredQuantity ?? '')}`
                    }
                  }
                }
                if (Array.isArray(data?.purchaseRequestItems)) {
                  const first = data.purchaseRequestItems[0]
                  if (typeof first === 'object' && first !== null && typeof (first as Record<string, unknown>).id === 'string') {
                    next.purchaseRequestItemId = String((first as Record<string, unknown>).id)
                    next.purchaseRequestLabel = `Purchase request item ${next.purchaseRequestItemId.slice(0, 8)}`
                  }
                }
                if (area === 'optimization' && typeof data?.runId === 'string') next.runId = data.runId
                else if (active.path.endsWith('/optimization-runs') && typeof data?.id === 'string') next.runId = data.id
                setWorkflow(next)
                setWorkflowRevision((value) => value + 1)
              }}
              fieldOptions={fieldOptions}
            />
          )}
        </>
      )}
    </>
  )
}
export default function Planning(props: Props) {
  const [demo, showDemo] = useState(false)
  const companies = [...new Set(props.grants.map((g) => g.companyId))]
  const query = new URLSearchParams(window.location.search)
  const [chosen, choose] = useState(query.get('company') ?? '')
  const companyId = companies.includes(chosen) ? chosen : companies[0]
  const companyList = useQuery<{ id: string; name: string }[]>(
    props.access,
    '/projects/companies',
  )
  return (
    <div className="planning">
      <header>
        <small>ReBuild / Material planning</small>
        <h1>{areas[props.area]}</h1>
        <label>
          Company
          <select value={companyId} onChange={(e) => choose(e.target.value)}>
            {companies.map((id) => (
              <option value={id} key={id}>
                {companyList?.data?.find((c) => c.id === id)?.name ?? id}
              </option>
            ))}
          </select>
        </label>
      </header>
      {props.area === 'material-demand' && (
        <details onToggle={(e) => showDemo(e.currentTarget.open)}>
          <summary>
            Separate example only / fictional projects and quantities
          </summary>
          {demo && (
            <Suspense fallback={<p>Loading example</p>}>
              <p>Demo only. No changes are saved to inventory.</p>
              <Example />
            </Suspense>
          )}
        </details>
      )}
      {companyId ? (
        <Context
          key={companyId}
          {...props}
          companyId={companyId}
          order={
            companyId === query.get('company') ? (query.get('order') ?? '') : ''
          }
        />
      ) : (
        <p>No active company access</p>
      )}
    </div>
  )
}
