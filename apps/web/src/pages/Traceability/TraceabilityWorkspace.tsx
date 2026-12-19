import { useState, type FormEvent } from 'react'
import { query } from '../Projects/api'
import { Failure } from '../Projects/components'
import { useQuery, type Access } from '../Projects/project-hooks'
import TraceabilityCodes from './TraceabilityCodes'
import TraceabilityPassport, { PassportSearch } from './TraceabilityPassport'
import TraceabilityScanner from './TraceabilityScanner'
import {
  human, name, tracePath, uuidPattern, when, type Alert, type Dashboard,
  type History, type Kind, type Page, type ScanRow, type Target,
} from './traceability-model'
import './traceability.css'

const sections = ['overview', 'scan', 'codes', 'passport', 'history', 'alerts'] as const
type Section = typeof sections[number]
const sectionName: Record<Section, string> = {
  overview: 'Overview', scan: 'Scan', codes: 'Codes & labels', passport: 'Material passport', history: 'Scan history', alerts: 'Alerts',
}
function formFilters(event: FormEvent<HTMLFormElement>) {
  event.preventDefault()
  return Object.fromEntries(Array.from(new FormData(event.currentTarget)).map(([key, value]) => [key, String(value)]))
}
export default function TraceabilityWorkspace({ access }: { access: Access }) {
  const locationQuery = new URLSearchParams(globalThis.location?.search ?? '')
  const inputCode = locationQuery.get('code')?.slice(0, 100)
  const shipment = locationQuery.get('shipment')
  const identifier = locationQuery.get('identifier')
  const [kind, id] = (locationQuery.get('passport') ?? '').split(':')
  const requested = locationQuery.get('tab') ?? ''
  const [tab, select] = useState<Section>(inputCode || shipment ? 'scan' : identifier ? 'codes' :
    id ? 'passport' : sections.find(value => value === requested) ?? 'overview')
  const [filters, setFilters] = useState<Record<string, string>>({})
  const dashboard = useQuery<Dashboard>(access, tracePath + '/dashboard' + query(tab === 'overview' || tab === 'alerts' ? filters : {}))
  const current = dashboard?.data
  return <div className="tr-root">
    <header className="tr-heading tr-header">
      <div><h1>Material traceability</h1><p>Identify materials and review their recorded journey.</p></div>
      {current?.capabilities.scan && <button type="button" className="tr-primary" onClick={() => select('scan')}>Scan a label</button>}
    </header>
    <nav className="tr-tabs" aria-label="Traceability">
      {sections.filter(section => section !== 'history' || current?.capabilities.history)
        .filter(section => section !== 'alerts' || current?.capabilities.alerts)
        .map(section => <button type="button" key={section} onClick={() => select(section)}
          aria-current={tab === section ? 'page' : undefined}>{sectionName[section]}</button>)}
    </nav>
    {dashboard?.error != null ? <Failure error={dashboard.error} /> : !current ? <p role="status">Loading the traceability workspace…</p> :
      tab === 'scan' ? <TraceabilityScanner access={access} canScan={current.capabilities.scan} initialCode={inputCode}
        shipmentId={shipment && uuidPattern.test(shipment) ? shipment : undefined} operation={locationQuery.get('operation') ?? undefined} />
      : tab === 'codes' ? <TraceabilityCodes access={access} capabilities={current.capabilities}
        initialId={identifier && uuidPattern.test(identifier) ? identifier : undefined} />
      : tab === 'passport' ? current.capabilities.passport ? id && uuidPattern.test(id) && (kind === 'BATCH' || kind === 'STOCK')
        ? <TraceabilityPassport access={access} id={id} kind={kind as Kind} /> : <PassportSearch access={access} />
        : <p>Material passport permission is required.</p>
      : tab === 'history' ? current.capabilities.history ? <ScanHistory access={access} /> : <p>Scan history permission is required.</p>
      : <>
        <DashboardFilters access={access} apply={setFilters} />
        {tab === 'alerts' ? current.capabilities.alerts ? <AlertPanel rows={current.alerts} /> : <p>Alert permission is required.</p>
          : <Overview data={current} />}
      </>}
  </div>
}

function DashboardFilters({ access, apply }: { access: Access; apply: (value: Record<string, string>) => void }) {
  const result = useQuery<Page<Target>>(access, tracePath + '/targets?kind=STOCK&pageSize=100')
  const rows = result?.data?.items ?? []
  const projects = [...new Map(rows.flatMap(row => row.location?.projectId ? [[row.location.projectId, row.location.projectName ?? 'Project']] : [])).entries()]
  const locations = [...new Map(rows.flatMap(row => row.location ? [[row.location.id, row.location.name]] : [])).entries()]
  const materials = [...new Map(rows.map(row => [row.material.id, row.material.name])).entries()]
  return <form className="tr-filter" onSubmit={event => apply(formFilters(event))}>
    {([['projectId', 'Project', projects], ['locationId', 'Location', locations], ['materialId', 'Material', materials]] as const)
      .map(([key, title, choices]) => <label key={key}>{title}<select name={key}><option value="">All authorized</option>
        {choices.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>)}
    <label>Identifier target<select name="kind"><option value="">Both</option><option value="BATCH">Batch</option><option value="STOCK">Stock</option></select></label>
    <label>From<input name="from" type="date" /></label><label>Through<input name="to" type="date" /></label>
    <button>Apply</button><button type="reset" onClick={() => apply({})}>Clear</button>
  </form>
}

export function Overview({ data }: { data: Dashboard }) {
  return <>
    <div className="tr-kpis">
      {([['Active QR', data.activeQr], ['Active Code 128', data.activeBarcodes], ['Revoked', data.revoked],
        ['Recorded scan success', data.scans.successRate === null ? 'Unavailable' : data.scans.successRate.toFixed(1) + '%']] as const).map(([title, value]) =>
        <div key={title}><span>{title}</span><strong>{value}</strong></div>)}
    </div>
    <div className="tr-overview">
      <section className="tr-panel">
        <h2>Identification coverage</h2>
        {([['Batches', data.batches], ['Inventory stock', data.stocks]] as const).map(([title, value]) =>
          <div key={title} className="tr-meter"><div className="tr-heading"><strong>{title}</strong>
            <span>{value.total ? value.covered + ' of ' + value.total : 'Unavailable'}</span></div>
            {value.total > 0 && <meter min={0} max={value.total} value={value.covered} aria-label={title + ' covered'} />}</div>)}
        <small>Coverage uses one or more active identifiers per authorized target.</small>
      </section>
      <section className="tr-panel">
        <h2>Scan results</h2>
        <dl className="tr-stats">{([['Successful', data.scans.success], ['Invalid', data.scans.invalid], ['Denied', data.scans.denied]] as const).map(([title, value]) =>
          <div key={title}><dt>{title}</dt><dd>{value}</dd></div>)}</dl>
        <small>Success rate uses recorded attempts visible within the selected scope.</small>
      </section>
    </div>
    {data.capabilities.history && <section className="tr-panel">
      <div className="tr-heading"><h2>Recent scans</h2><a href={tracePath + '?tab=history'}>Open scan history</a></div>
      <ScanRows rows={data.recent} />
    </section>}
    {data.capabilities.alerts && <AlertPanel rows={data.alerts.slice(0, 5)} />}
  </>
}

function AlertPanel({ rows }: { rows: Alert[] }) {
  return <section className="tr-panel"><h2>Operational alerts</h2>
    {rows.length ? <ul className="tr-list tr-alerts">{rows.map(row => <li key={row.id}>
      <div className="tr-heading"><strong>{row.label}</strong><span className="tr-chip">{human(row.severity)}</span></div>
      {(row.material || row.location) && <small>{[row.material, row.location].filter(Boolean).join(' · ')}</small>}
      <small>{row.count} recorded · Threshold {row.threshold} · Last 24 hours</small>
      <small>{row.review}</small>
      <small>Latest observation {when(row.at)}</small><a href={row.href}>Review source activity</a>
    </li>)}</ul> : <p>No traceability alerts in this scope.</p>}
  </section>
}
function ScanHistory({ access }: { access: Access }) {
  const [filters, filter] = useState<Record<string, string>>({})
  const [starts, begin] = useState<(string | undefined)[]>([undefined])
  const data = useQuery<History<ScanRow>>(access, tracePath + '/scans' + query({ ...filters, cursor: starts.at(-1), pageSize: 25 }))
  return <section className="tr-panel">
    <h2>Scan history</h2>
    <form className="tr-filter" onSubmit={event => { filter(formFilters(event)); begin([undefined]) }}>
      <label>Identifier or material<input type="search" name="search" /></label>
      <label>Result<select name="result"><option value="">All results</option>
        {['SUCCESS', 'INVALID', 'DENIED'].map(type => <option key={type} value={type}>{human(type)}</option>)}</select></label>
      <label>Scan type<select name="scanType"><option value="">All types</option>
        {['LOOKUP', 'DISPATCH', 'RECEIPT', 'TRANSFER', 'INVENTORY_CHECK', 'INSPECTION'].map(type => <option key={type} value={type}>{human(type)}</option>)}</select></label>
      <label>From<input name="from" type="date" /></label><label>Through<input name="to" type="date" /></label><button>Apply</button>
    </form>
    {data?.error != null ? <Failure error={data.error} /> : !data?.data ? <p role="status">Loading scan history…</p> :
      <ScanRows rows={data.data.items} />}
    <div className="tr-actions">
      <button disabled={starts.length < 2} onClick={() => begin(starts.slice(0, -1))}>Previous</button>
      <button disabled={!data?.data?.next} onClick={() => begin([...starts, data?.data?.next ?? undefined])}>Next</button>
    </div>
  </section>
}

function ScanRows({ rows }: { rows: ScanRow[] }) {
  return rows.length ? <div className="tr-table-wrap"><table>
        <thead><tr><th>Date / Operator</th><th>Material</th><th>Type / Input</th><th>Result</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.id}><td>{when(row.at)}<small>{name(row.actor)}</small></td>
          <td>{row.identifier ? <a href={tracePath + '?identifier=' + row.identifier.id}>{row.identifier.material.name}</a> : 'Unresolved'}
            <small>{row.location?.name ?? row.identifier?.batchCode}</small></td>
          <td>{human(row.scanType)}<small>{row.source ? human(row.source) : 'Unrecorded'}</small></td>
          <td><span className="tr-chip" data-status={row.result}>{human(row.result)}</span><small>{row.reasonCode && human(row.reasonCode)}</small></td>
        </tr>)}</tbody>
      </table></div> : <p>No recorded scans match these filters.</p>
}
