import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, ApiError } from '../Projects/api'
import { Failure } from '../Projects/components'
import { useMutation, useQuery, type Access } from '../Projects/project-hooks'
import DamageCase from './DamageCase'
import { EvidencePhoto } from './damage-evidence'
import { uploadImage } from './damage-upload'
import {
  amount, label, mayAffectCommitments, person, quantityValid, reasons, statuses, time,
  type Alert, type CaseDetail, type CaseRow, type Dashboard, type Source, type Stock, type UnitTotal,
} from './damage-model'
import './damage-waste.css'

const path = '/damage-waste'
const tabs = ['Overview', 'Damage reports', 'Assessments', 'Recovery', 'Waste & disposal', 'Alerts', 'History'] as const
type Tab = typeof tabs[number]

export default function DamageWorkspace({ access, reportId }: { access: Access; reportId?: string }) {
  const [tab, setTab] = useState<Tab>('Overview')
  const [filters, setFilters] = useState('')
  const [revision, refresh] = useState(0)
  const [page, setPage] = useState(1)
  const stockParam = new URLSearchParams(globalThis.location?.search ?? '').get('stock')
  const initialStock = stockParam && /^[a-f0-9-]{36}$/i.test(stockParam) ? stockParam : undefined
  const [creating, setCreating] = useState(!!initialStock)
  const receiptLink = useMutation(access)
  const receiptId = new URLSearchParams(globalThis.location?.search ?? '').get('receipt')
  const queue = reportTab[tab]
  const result = useQuery<Dashboard>(access,
    reportId ? undefined : path + '?page=' + page + (queue ? '&queue=' + queue : '') + '&' + filters, revision)
  if (reportId) return <div className="dw-root"><DamageCase key={reportId} access={access} id={reportId} /></div>
  const data = result?.data
  const filter = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const query = new URLSearchParams()
    for (const [key, value] of new FormData(event.currentTarget)) if (String(value).trim()) query.set(key, String(value))
    setPage(1)
    setFilters(query.toString())
  }
  return <div className="dw-root">
    <header className="dw-heading">
      <div><h1>Damage &amp; Waste</h1><p>Quarantine, assess, and document material outcomes.</p></div>
      {data?.canReport && <button className="dw-primary" type="button" onClick={() => setCreating(true)}>Report damage</button>}
    </header>
    <nav className="dw-tabs" aria-label="Damage and waste">
      {tabs.map(value => <button key={value} type="button" aria-current={tab === value ? 'page' : undefined}
        onClick={() => { setTab(value); setPage(1) }}>{value}</button>)}
    </nav>
    {creating && <ReportForm access={access} initialStock={initialStock} close={() => { setCreating(false); refresh(value => value + 1) }} />}
    {data?.canReport && receiptId && /^[a-f0-9-]{36}$/i.test(receiptId) && <section className="dw-panel">
      <h2>Historical damaged receipt</h2>
      <p>Verify the receipt and link its damaged quantity at the destination.</p>
      <button type="button" className="dw-primary" disabled={receiptLink.busy}
        onClick={() => void receiptLink.submit<CaseDetail>(path + '/receipts/' + receiptId + '/report', 'POST',
          undefined, detail => location.assign(path + '/' + detail.id))}>Link damaged receipt</button>
      {receiptLink.error != null && <Failure error={receiptLink.error} />}
    </section>}
    <form className="dw-filter" onSubmit={filter}>
      <label>Material, batch or case<input name="search" type="search" placeholder="Search damage cases" /></label>
      <label>Status<select name="status"><option value="">All statuses</option>{statuses.map(value => <option key={value} value={value}>{label(value)}</option>)}</select></label>
      <label>Reason<select name="reason"><option value="">All reasons</option>{reasons.map(value => <option key={value} value={value}>{label(value)}</option>)}</select></label>
      <label>Project<select name="projectId" defaultValue=""><option value="">All projects</option>{uniqueOptions(data?.items, 'projectId', 'projectName')}</select></label>
      <label>Location<select name="locationId" defaultValue=""><option value="">All locations</option>{uniqueOptions(data?.items, 'locationId', 'locationName')}</select></label>
      <label>Material<select name="materialId" defaultValue=""><option value="">All materials</option>{uniqueOptions(data?.items, 'materialId', 'material')}</select></label>
      <label>Batch<select name="batchId" defaultValue=""><option value="">All batches</option>{uniqueOptions(data?.items, 'batchId', 'batchCode')}</select></label>
      <label>From<input name="from" type="date" /></label><label>Through<input name="to" type="date" /></label>
      <button type="submit">Apply filters</button>
      <button type="reset" onClick={() => { setFilters(''); setPage(1) }}>Clear</button>
    </form>
    {result?.error ? <Failure error={result.error} retry={() => refresh(value => value + 1)} />
      : !data ? <p role="status">Loading damage cases…</p> : <>
        {tab === 'Overview' && <Overview data={data} openAlerts={() => setTab('Alerts')} />}
        {tab === 'Alerts' && <section className="dw-panel"><h2>Operational alerts</h2>
          {data.alerts.length ? <AlertList alerts={data.alerts} /> : <p>No alerts in this scope.</p>}
          <small>Damage rate · {data.damageRate.explanation}</small>
        </section>}
        {tab !== 'Alerts' && <section className="dw-panel">
          <div className="dw-heading dw-compact"><h2>{tab === 'Overview' ? 'Recent damage cases' : tab}</h2><span>{data.total} scoped cases</span></div>
          <CaseTable rows={data.items} tab={tab} access={access} />
          {data.total > data.pageSize && <div className="dw-paging">
            <button disabled={page <= 1} onClick={() => setPage(value => value - 1)}>Previous</button>
            <span>Page {page} of {Math.ceil(data.total / data.pageSize)}</span>
            <button disabled={page * data.pageSize >= data.total} onClick={() => setPage(value => value + 1)}>Next</button>
          </div>}
        </section>}
      </>}
  </div>
}

function uniqueOptions(rows: CaseRow[] | undefined, id: keyof CaseRow, name: keyof CaseRow) {
  return [...new Map((rows ?? []).flatMap(row => row[id] ? [[String(row[id]), String(row[name])]] : [])).entries()]
    .map(([value, title]) => <option value={value} key={value}>{title}</option>)
}

const reportTab: Record<Tab, string> = {
  Overview: '', 'Damage reports': '', Assessments: 'assessments',
  Recovery: 'recovery', 'Waste & disposal': 'waste', Alerts: '', History: 'history',
}
function CaseTable({ rows, tab, access }: { rows: CaseRow[]; tab: Tab; access: Access }) {
  if (!rows.length) return <div className="dw-empty">No damage cases match these filters.</div>
  return <div className="dw-table-wrap"><table className="dw-table">
    <thead><tr><th>Material / batch</th><th>Project / location</th><th>Reason</th><th>Affected / remaining</th><th>Status</th><th>Reported by</th></tr></thead>
    <tbody>{rows.map(row => <tr key={row.id}>
      <td>{row.thumbnail && <div className="dw-row-photo"><EvidencePhoto entry={row.thumbnail} report={row.id} access={access} thumbnail /></div>}
        <a href={path + '/' + row.id + (reportTab[tab] ? '#' + reportTab[tab] : '')}>{row.material}</a>
        <small>{row.materialCode} · {row.batchCode}</small><small className="dw-case-code">{row.code}</small></td>
      <td>{row.projectName}<small>{row.locationName}</small></td><td>{label(row.reason)}</td>
      <td>{amount(row.reportedQuantity, row.unit)}<small>{amount(row.remaining, row.unit)} remaining</small></td>
      <td><span className="dw-status" data-state={row.status}>{label(row.status)}</span></td>
      <td>{person(row.reportedBy)}<small>{time(row.reportedAt)}</small></td>
    </tr>)}</tbody>
  </table></div>
}

export function Overview({ data, openAlerts }: { data: Dashboard; openAlerts: () => void }) {
  return <>
    <div className="dw-kpis">
      {[['Open cases', data.metrics.open], ['Awaiting assessment', data.metrics.awaiting], ['Operational alerts', data.alerts.length]]
        .map(([title, value]) => <div className="dw-kpi" key={title}><span>{title}</span><strong>{value}</strong></div>)}
    </div>
    <div className="dw-overview">
      <section className="dw-panel">
        <h2>Material outcomes</h2>
        {data.metrics.units.length ? data.metrics.units.map(row => <OutcomeBar row={row} key={row.unit} />) :
          <p>No recorded quantities in this scope.</p>}
      </section>
      <section className="dw-panel">
        <div className="dw-heading dw-compact"><h2>Needs attention</h2><button type="button" onClick={openAlerts}>All alerts</button></div>
        {data.alerts.length ? <AlertList alerts={data.alerts.slice(0, 3)} /> : <p>No operational alerts.</p>}
        {!!data.metrics.finances.length && <div className="dw-finances">
          <h3>Recorded costs and estimates</h3>
          {data.metrics.finances.map(row => <dl key={row.currency}>
            <dt>Recovery cost</dt><dd>{amount(row.recoveryCosts, row.currency)}</dd>
            <dt>Waste handling cost</dt><dd>{amount(row.wasteCosts, row.currency)}</dd>
            <dt>Recycling proceeds</dt><dd>{amount(row.proceeds, row.currency)}</dd>
            <dt>Latest comparison net estimates</dt><dd>{amount(row.estimatedNet, row.currency)}</dd>
          </dl>)}
        </div>}
      </section>
    </div>
  </>
}

function OutcomeBar({ row }: { row: UnitTotal }) {
  const outcomes = [
    ['Recovered', row.recovered, 'recovered'], ['Restricted', row.restricted, 'restricted'],
    ['Recycled', row.recycled, 'recycled'], ['Disposed', row.disposed, 'disposed'], ['Unresolved', row.remaining, 'remaining'],
  ]
  const total = outcomes.reduce((sum, [, value]) => sum + Number(value), 0)
  return <div className="dw-outcome">
    <header><strong>{row.unit}</strong><span>{row.diversion === null ? 'Diversion unavailable' : row.diversion + '% diversion'}</span></header>
    <div className="dw-bar" aria-hidden="true">{total > 0 && outcomes.filter(([, value]) => Number(value) > 0).map(([title, value, kind]) =>
      <span key={kind} data-kind={kind} title={title + ' ' + value} style={{ width: (Number(value) * 100 / total) + '%' }} />)}</div>
    <ul>{outcomes.map(([title, value, kind]) => <li key={kind}><i data-kind={kind} />{title} <strong>{value}</strong></li>)}</ul>
    <small>{amount(row.reported, row.unit)} reported · {amount(row.quarantined, row.unit)} quarantined · {amount(row.damaged, row.unit)} damaged in open cases</small>
  </div>
}
function AlertList({ alerts }: { alerts: Alert[] }) {
  return <ul className="dw-alerts">{alerts.map(alert => <li key={alert.id}>
    <strong>{alert.type}</strong><small>{alert.subject} · {alert.severity}</small>
    <p>{alert.explanation} {alert.action}.</p>
    <small>{alert.observed} observed · Threshold {alert.threshold} · {alert.window}</small>
    <div>{alert.supporting.slice(0, 3).map(item => <a key={item.id} href={path + '/' + item.id}>Case {item.code.slice(-8)}</a>)}</div>
  </li>)}</ul>
}

function ReportForm({ access, close, initialStock }: { access: Access; close: () => void; initialStock?: string }) {
  const [search, setSearch] = useState('')
  const [linkedStock, setLinkedStock] = useState(initialStock)
  const [stockPage, setStockPage] = useState(1)
  const [chosenLocation, setLocation] = useState('')
  const [chosenStock, setRow] = useState('')
  const [source, setSource] = useState<Source>('USABLE')
  const [quantity, setQuantity] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [previews, setPreviews] = useState<string[]>([])
  const [error, setError] = useState<unknown>()
  const [status, setStatus] = useState('')
  const [createdId, setCreatedId] = useState('')
  const operation = useRef({ key: crypto.randomUUID(), payload: '', reportId: '', uploaded: 0, files: [] as string[] })
  const pending = useRef(false)
  useEffect(() => () => { previews.forEach(url => URL.revokeObjectURL(url)) }, [previews])
  const response = useQuery<{ items: Stock[]; hasMore: boolean }>(access, path + '/stock?page=' + stockPage +
    (search ? '&search=' + encodeURIComponent(search) : '') + (linkedStock ? '&stockId=' + linkedStock : ''))
  const choices = response?.data?.items ?? []
  const linked = choices.find(stock => stock.id === linkedStock)
  const locationId = chosenLocation || linked?.locationId || ''
  const rowId = chosenStock || linked?.id || ''
  const locations = [...new Map(choices.map(row => [row.locationId, row.projectName + ' · ' + row.locationName])).entries()]
  const row = choices.find(stock => stock.id === rowId && stock.locationId === locationId)
  const valid = !!row && quantityValid(quantity, row.eligible[source])
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current || (!valid && !createdId)) return
    pending.current = true
    setError(undefined)
    const values = new FormData(event.currentTarget)
    setStatus('Saving damage report…')
    try {
      const request = { stockId: row?.id, quantity, source, reason: values.get('reason'), description: values.get('description') }
      let reportId = operation.current.reportId
      if (!reportId) {
        const payload = JSON.stringify(request)
        if (operation.current.payload !== payload) operation.current = {
          key: crypto.randomUUID(), payload, reportId: '', uploaded: 0, files: files.map(() => crypto.randomUUID()),
        }
        const detail = await api<CaseDetail>(path + '/reports', access.session, {
          method: 'POST', body: JSON.stringify({ ...request, requestKey: operation.current.key }),
        })
        reportId = detail.id
        operation.current.reportId = reportId
        setCreatedId(reportId)
      }
      for (let index = operation.current.uploaded; index < files.length; index++) {
        await uploadImage(access, reportId, 'INITIAL', undefined, files[index], operation.current.files[index],
          percent => setStatus('Uploading photo ' + (index + 1) + ' of ' + files.length + ' · ' + percent + '%'))
        operation.current.uploaded = index + 1
      }
      location.assign(path + '/' + reportId)
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) access.expire()
      else setError(failure)
    } finally {
      pending.current = false
      setStatus('')
    }
  }
  return <section className="dw-panel dw-create">
    <div className="dw-heading dw-compact"><h2>Report damage</h2><button onClick={close} disabled={!!status}>Close</button></div>
    {response?.error ? <Failure error={response.error} /> : <>
      <form className="dw-stock-search" onSubmit={event => {
        event.preventDefault()
        setSearch(String(new FormData(event.currentTarget).get('stockSearch') ?? ''))
        setLinkedStock(undefined)
        setLocation(''); setRow(''); setStockPage(1)
      }}>
        <label>Find material or batch<input name="stockSearch" type="search" disabled={!!status || !!createdId} /></label>
        <button disabled={!!status || !!createdId}>Find stock</button>
      </form>
      {!createdId && <div className="dw-paging">
        {!!response?.data && !choices.length && <span>No eligible stock found.</span>}
        {stockPage > 1 && <button onClick={() => { setStockPage(stockPage - 1); setLocation(''); setRow('') }}>Previous stock</button>}
        {response?.data?.hasMore && <button onClick={() => { setStockPage(stockPage + 1); setLocation(''); setRow('') }}>More stock</button>}
      </div>}
    </>}
    <form onSubmit={submit} className="dw-form">
      <fieldset disabled={!!status || !!createdId}>
        <legend>Inventory and affected quantity</legend>
        <label>Project and location<select required value={locationId} onChange={event => { setLocation(event.target.value); setRow('') }}>
          <option value="">Select a location</option>{locations.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select></label>
        <label>Material and batch<select required value={rowId} onChange={event => setRow(event.target.value)}>
          <option value="">Select stock</option>{choices.filter(stock => stock.locationId === locationId).map(stock =>
            <option key={stock.id} value={stock.id}>{stock.material} · {stock.materialCode} · {stock.batchCode}</option>)}
        </select></label>
        <label>Current condition<select value={source} onChange={event => setSource(event.target.value as Source)}>
          {(['USABLE', 'QUARANTINED', 'DAMAGED'] as const).map(value => <option key={value} value={value}>{label(value)}</option>)}
        </select></label>
        <label>Affected quantity{row ? ' (' + row.unit + ')' : ''}<input required inputMode="decimal" pattern="\d{1,15}(\.\d{1,3})?"
          value={quantity} onChange={event => setQuantity(event.target.value)} /></label>
        {row && <p className="dw-inline-info">{amount(row.eligible[source], row.unit)} eligible · {amount(row.physical, row.unit)} physically on hand</p>}
        {row && mayAffectCommitments(quantity, row.free, source) && <p className="dw-warning" role="status">This quantity exceeds uncommitted stock. Existing reservations or project allocations may be reduced.</p>}
        <label>Damage reason<select required name="reason" defaultValue=""><option value="">Select a reason</option>
          {reasons.map(value => <option key={value} value={value}>{label(value)}</option>)}</select></label>
        <label>Description<textarea name="description" required maxLength={4000} /></label>
        <label>Initial photos<input type="file" multiple accept="image/*" capture="environment" onChange={event => {
          const selected = Array.from(event.target.files ?? [])
          if (selected.length > 10) { setError(new Error('Select up to 10 photos.')); event.target.value = ''; setFiles([]); setPreviews([]) }
          else { setFiles(selected); setPreviews(selected.map(file => URL.createObjectURL(file))); setError(undefined) }
        }} /></label>
        {!!previews.length && <div className="dw-gallery dw-report-previews">{previews.map((url, index) =>
          <img key={url} src={url} alt={'Preview of ' + files[index].name} />)}</div>}
        {row && valid && <label className="dw-check"><input type="checkbox" required />Confirm {amount(quantity, row.unit)} of {row.material} from batch {row.batchCode}.</label>}
      </fieldset>
      {error !== undefined && <Failure error={error} />}
      {status && <p role="status">{status}</p>}
      {createdId && <a href={path + '/' + createdId}>Open saved report</a>}
      <button className="dw-primary" disabled={!!status || (!valid && !createdId)}>{createdId ? 'Retry remaining photos' : 'Review and submit report'}</button>
    </form>
  </section>
}
