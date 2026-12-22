import { useState, type FormEvent } from 'react'
import { EvidencePhoto } from '../DamageWaste/damage-evidence'
import type { Evidence } from '../DamageWaste/damage-model'
import { Failure } from '../Projects/components'
import { useQuery, type Access } from '../Projects/project-hooks'
import { query } from '../Projects/api'
import { LabelTools } from './TraceabilityCodes'
import {
  human, name, passportHref, quantity, tracePath, when, type Actor, type Code, type Event,
  type History, type Kind, type Material, type Page, type Place, type Target,
} from './traceability-model'

type Balance = { physical: string; usable: string; quarantined: string; damaged: string; reserved: string; available: string }
type Passport = {
  id: string; kind: Kind; material: Material; batch: { id: string; code: string; supplier?: string; manufacturedAt?: string;
    receivedAt?: string; expiresAt?: string; isActive: boolean };
  specifications: { attribute: { name: string; unit?: string }; value: unknown }[];
  stocks: (Balance & { id: string; location: Place; issues: string[]; inventoryHref?: string })[]; totals: Balance;
  identifiers: Code[]; canPrint: boolean; timeline: History<Event>;
  reservations: { id: string; status: string; quantity: string; actor: Actor; location?: string; reservedAt: string;
    releasedAt?: string; request?: { project: string; href: string; matchResultId?: string };
    damageImpacts: { quantity: string; previousQuantity: string; report: { id: string; reportCode?: string } }[] }[];
  shipments: { id: string; status: string; source: Place; destination: Place; planned: string; dispatched: string;
    inTransit: string; usableReceived: string; damagedReceived: string; quarantinedReceived: string;
    assignedDriver?: Actor; dispatchedAt?: string; requestedBy: Actor; href: string }[];
  damage: { id: string; reportCode?: string; reason: string; status: string; reportedQuantity: string; heldQuantity?: string;
    evidence: Evidence[]; damageAssessments: { id: string; condition: string; assessedQuantity: string; restrictions?: string;
      recommendations?: string; alternativeApplication?: string; materialRecoverys: { id: string; recoveryType: string; status: string;
        quantity: string; verifiedQuantity?: string; intendedApplication?: string }[];
      wasteRecords: { id: string; wasteType: string; quantity: string; status: string; completedAt?: string; approvalRequestId?: string }[];
    }[];
  }[];
  approvals: { id: string; operationType: string; status: string; executionStatus?: string; requestedAt: string; workflow: { name: string } }[];
}

const tabs = ['Inventory', 'Timeline', 'Custody', 'Reservations', 'Transfers', 'Damage & recovery', 'Approvals', 'Identifiers'] as const
type Tab = typeof tabs[number]
const fields: (keyof Balance)[] = ['physical', 'usable', 'quarantined', 'damaged', 'reserved', 'available']
const labels: Record<keyof Balance, string> = {
  physical: 'On hand', usable: 'Usable', quarantined: 'Quarantined', damaged: 'Damaged', reserved: 'Reserved', available: 'Available',
}

export function PassportSearch({ access }: { access: Access }) {
  const [kind, setKind] = useState<Kind>('BATCH')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const result = useQuery<Page<Target>>(access, tracePath + '/targets' + query({ kind, search, page }))
  return <section className="tr-panel">
    <h2>Find a material passport</h2>
    <form className="tr-filter" onSubmit={event => {
      event.preventDefault(); setSearch(String(new FormData(event.currentTarget).get('search') ?? '')); setPage(1)
    }}>
      <label>Target<select value={kind} onChange={event => { setKind(event.target.value as Kind); setPage(1) }}>
        <option value="BATCH">Material batch</option><option value="STOCK">Inventory stock</option>
      </select></label>
      <label>Material name, catalog code or batch<input type="search" name="search" /></label>
      <button className="tr-primary">Find passports</button>
    </form>
    {result?.error != null ? <Failure error={result.error} /> : !result?.data ? <p role="status">Loading authorized materials…</p> :
      result.data.items.length ? <ul className="tr-list">{result.data.items.map(row => <li key={row.id}>
        <a href={passportHref(row.kind, row.id)}>{row.material.name} · {row.batchCode}</a>
        <small>{row.material.code}{row.location && <> · {row.location.name}</>}</small>
      </li>)}</ul> : <p>No materials match.</p>}
    <div className="tr-actions">
      <button disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
      <button disabled={!result?.data?.hasMore} onClick={() => setPage(page + 1)}>Next</button>
    </div>
  </section>
}

export function TimelineList({ records, unit, custody }: { records: Event[]; unit: string; custody: boolean }) {
  if (!records.length) return <p>{custody ? 'No documented handoff or handling event is available in this scope.' : 'No recorded events match.'}</p>
  return <ol className="tr-list tr-timeline">{records.map(row => <li key={row.id}>
    <div className="tr-heading"><strong>{human(row.type)}</strong><time dateTime={row.at}>{when(row.at)}</time></div>
    <small>{[row.location?.name, row.destination?.name && 'to ' + row.destination.name, name(row.actor)].filter(Boolean).join(' · ') || 'Location or actor unavailable'}</small>
    {row.quantity != null && <span>{quantity(row.quantity, unit)}</span>}
    {row.notes && <small>{human(row.notes)}</small>}
    {row.href && <a href={row.href}>Open source record</a>}
  </li>)}</ol>
}

export function PassportView({ data, tab, access, onLabel }: { data: Passport; tab: Tab; access: Access; onLabel: (code: Code) => void }) {
  const unit = data.material.baseUnit
  if (tab === 'Inventory') return <>
    <div className="tr-kpis">{fields.map(field => <div key={field}><span>{labels[field]}</span><strong>{quantity(data.totals[field], unit)}</strong></div>)}</div>
    <section className="tr-panel"><h3>Authorized stock locations</h3>
      {data.stocks.length ? <div className="tr-table-wrap"><table>
        <thead><tr><th>Location / Project</th>{fields.map(field => <th key={field}>{labels[field]}</th>)}</tr></thead>
        <tbody>{data.stocks.map(row => <tr key={row.id}>
          <td>{row.inventoryHref ? <a href={row.inventoryHref}>{row.location.name}</a> : row.location.name}
            <small>{row.location.projectName ?? 'Company warehouse'}</small>{row.issues.map(issue => <small key={issue}>{issue}</small>)}</td>
          {fields.map(field => <td key={field}>{quantity(row[field], unit)}</td>)}
        </tr>)}</tbody>
      </table></div> : <p>No authorized inventory stock records.</p>}
    </section>
  </>
  if (tab === 'Timeline' || tab === 'Custody') return <>
    {tab === 'Custody' && <p>Recorded handoffs and handling actions can have gaps. Driver assignment, GPS arrival and scans are excluded from handoff evidence.</p>}
    <TimelineList records={data.timeline.items} unit={unit} custody={tab === 'Custody'} />
  </>
  if (tab === 'Reservations') return data.reservations.length ? <ul className="tr-list">{data.reservations.map(row => <li key={row.id}>
    <strong>{quantity(row.quantity, unit)} · {human(row.status)}</strong>
    <small>{name(row.actor)} · {when(row.reservedAt)}</small>
    {row.releasedAt && <small>Closed {when(row.releasedAt)}</small>}
    {row.request && <a href={row.request.href}>Open material request · {row.request.project}</a>}
    {row.damageImpacts.map(impact => <small key={impact.report.id}>
      Damage affected {quantity(impact.quantity, unit)} of {quantity(impact.previousQuantity, unit)} previously reserved{' '}
      <a href={'/damage-waste/' + impact.report.id}>{impact.report.reportCode ?? 'Open damage report'}</a>
    </small>)}
  </li>)}</ul> : <p>No reservations in this scope.</p>
  if (tab === 'Transfers') return data.shipments.length ? <ul className="tr-list">{data.shipments.map(row => <li key={row.id}>
    <div className="tr-heading"><a href={row.href}>{row.source.name} → {row.destination.name}</a><span className="tr-chip">{human(row.status)}</span></div>
    <div className="tr-caption">Planned {quantity(row.planned, unit)} · Dispatched {quantity(row.dispatched, unit)} · In transit {quantity(row.inTransit, unit)}</div>
    <small>Usable received {quantity(row.usableReceived, unit)} · Damaged received {quantity(row.damagedReceived, unit)} · Quarantined received {quantity(row.quarantinedReceived, unit)}</small>
    {row.assignedDriver && <small>Assigned driver · {name(row.assignedDriver)}</small>}
  </li>)}</ul> : <p>No shipments in this scope.</p>
  if (tab === 'Damage & recovery') return data.damage.length ? <ul className="tr-list">{data.damage.map(report => <li key={report.id}>
    <div className="tr-heading"><a href={'/damage-waste/' + report.id}>{report.reportCode || human(report.reason)}</a><span className="tr-chip">{human(report.status)}</span></div>
    <small>{human(report.reason)} · {quantity(report.reportedQuantity, unit)} reported</small>
    {report.heldQuantity && <small>{quantity(report.heldQuantity, unit)} held</small>}
    {report.damageAssessments.map(assessment => <details key={assessment.id}>
      <summary>{human(assessment.condition)} · {quantity(assessment.assessedQuantity, unit)}</summary>
      {assessment.recommendations && <p>{assessment.recommendations}</p>}{assessment.restrictions && <p>{assessment.restrictions}</p>}
      {assessment.materialRecoverys.map(row => <p key={row.id}>{human(row.recoveryType)} · {human(row.status)} · {quantity(row.verifiedQuantity ?? row.quantity, unit)}
        {row.intendedApplication && <> · {row.intendedApplication}</>}</p>)}
      {assessment.wasteRecords.map(row => <p key={row.id}>{human(row.wasteType)} · {human(row.status)} · {quantity(row.quantity, unit)}
        {row.approvalRequestId && <> · <a href={'/approvals/requests/' + row.approvalRequestId}>Approval</a></>}</p>)}
    </details>)}
    {!!report.evidence.length && <div className="dw-gallery tr-evidence">{report.evidence.map(entry =>
      <EvidencePhoto key={entry.id} access={access} report={report.id} entry={entry} />)}</div>}
  </li>)}</ul> : <p>No damage or recovery history in this scope.</p>
  if (tab === 'Approvals') return data.approvals.length ? <ul className="tr-list">{data.approvals.map(row => <li key={row.id}>
    <a href={'/approvals/requests/' + row.id}>{row.workflow.name}</a>
    <small>{human(row.operationType)} · {human(row.status)} · {when(row.requestedAt)}</small>
  </li>)}</ul> : <p>No approval history in this scope.</p>
  return data.identifiers.length ? <ul className="tr-list">{data.identifiers.map(row => <li key={row.id}>
    <a href={tracePath + '?identifier=' + row.id}>{row.value}</a>
    <small>{row.type === 'QR' ? 'QR' : 'Code 128'} · {human(row.status)}</small>
    {data.canPrint && row.status === 'ACTIVE' && <button onClick={() => onLabel(row)}>Preview label</button>}
  </li>)}</ul> : <p>No identifiers issued.</p>
}

export default function TraceabilityPassport({ access, kind, id }: { access: Access; kind: Kind; id: string }) {
  const [tab, setTab] = useState<Tab>('Inventory')
  const [filter, setFilter] = useState<{ category?: string; from?: string; to?: string; locationId?: string }>({})
  const [starts, setStarts] = useState<(string | undefined)[]>([undefined])
  const [label, setLabel] = useState<Code>()
  const category = tab === 'Custody' ? 'custody' : tab === 'Timeline' ? filter.category : undefined
  const report = useQuery<Passport>(access, tracePath + '/passports/' + kind + '/' + id + query({
    ...filter, category, cursor: starts.at(-1), pageSize: 25,
  }), 0, { keepDataOnRefresh: true })
  if (report?.error != null) return <Failure error={report.error} />
  if (!report?.data) return <p role="status">Loading material passport…</p>
  const data = report.data
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    setFilter({ category: String(values.get('category') ?? ''), from: String(values.get('from') ?? ''),
      to: String(values.get('to') ?? ''), locationId: String(values.get('locationId') ?? '') })
    setStarts([undefined])
  }
  return <>
    <section className="tr-passport">
      <div className="tr-heading"><div><small>Digital material passport</small><h2>{data.material.name}</h2>
        <p>{data.material.code} · Batch {data.batch.code} · {data.material.category?.name}</p></div>
        <span className="tr-chip">{kind === 'BATCH' ? 'Material batch' : 'Inventory stock'}</span></div>
      <dl>
        <div><dt>Supplier</dt><dd>{data.batch.supplier || 'Unavailable'}</dd></div>
        <div><dt>Manufactured</dt><dd>{data.batch.manufacturedAt?.slice(0, 10) ?? 'Unavailable'}</dd></div>
        <div><dt>Received</dt><dd>{data.batch.receivedAt ? when(data.batch.receivedAt) : 'Unavailable'}</dd></div>
        <div><dt>Expires</dt><dd>{data.batch.expiresAt?.slice(0, 10) ?? 'Unavailable'}</dd></div>
      </dl>
      {!!data.specifications.length && <details><summary>Material specifications</summary>
        {data.specifications.map(row => <p key={row.attribute.name}>{row.attribute.name} · {typeof row.value === 'string' ? row.value : JSON.stringify(row.value)} {row.attribute.unit}</p>)}
      </details>}
    </section>
    <nav className="tr-tabs" aria-label="Passport sections">{tabs.map(section => <button key={section} type="button" aria-current={section === tab ? 'page' : undefined}
      onClick={() => { setTab(section); setStarts([undefined]); setFilter({}) }}>{section}</button>)}</nav>
    {(tab === 'Timeline' || tab === 'Custody') && <form className="tr-panel tr-filter" key={tab} onSubmit={apply}>
      {tab === 'Timeline' && <label>Event category<select name="category">
        <option value="">All events</option>{['identity', 'inventory', 'transfer', 'damage', 'reservations', 'approvals', 'scans'].map(value =>
          <option value={value} key={value}>{human(value)}</option>)}</select></label>}
      <label>Location<select name="locationId"><option value="">All authorized locations</option>{data.stocks.map(row =>
        <option value={row.location.id} key={row.id}>{row.location.name}</option>)}</select></label>
      <label>From<input name="from" type="date" /></label><label>Through<input name="to" type="date" /></label><button>Apply</button>
    </form>}
    <PassportView data={data} tab={tab} access={access} onLabel={setLabel} />
    {(tab === 'Timeline' || tab === 'Custody') && <div className="tr-actions">
      <button disabled={starts.length <= 1} onClick={() => setStarts(starts.slice(0, -1))}>Previous</button>
      <button disabled={!data.timeline.next} onClick={() => setStarts([...starts, data.timeline.next ?? undefined])}>Next</button>
    </div>}
    {label && <LabelTools access={access} selected={[label]} close={() => setLabel(undefined)} />}
  </>
}
