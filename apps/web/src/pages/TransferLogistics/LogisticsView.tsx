import { lazy, Suspense, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import type { MapPin } from '../Projects/LocationMap'
import type { Coordinates } from '../Projects/coordinates'
import {
  actionLabels, amountLabel, currentEtaLabel, deliveryMilestones, distanceLabel, durationLabel, eventLabel, kmLabel, remainingTime, routeFeedback, statusLabel, timeLabel, trackingLabels,
  type Action, type Driver, type Place, type Route, type Shipment, type Source, type Trip, type Workspace,
} from './logistics-model'

const LocationMap = lazy(() => import('../Projects/LocationMap'))

function Metric({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>
}

export function TrackingMetrics({ trip }: { trip: Trip }) {
  return <>
    <Metric label="Remaining distance">{kmLabel(trip.remainingDistanceKm)}</Metric>
    <Metric label="Remaining time">{remainingTime(trip.remainingSeconds)}</Metric>
    <Metric label={currentEtaLabel(trip)}>{trip.estimatedArrivalAt ? timeLabel(trip.estimatedArrivalAt) : 'Unavailable'}</Metric>
    {trip.plannedArrivalAt && <Metric label="Planned ETA">{timeLabel(trip.plannedArrivalAt)}</Metric>}
  </>
}

export function Status({ status }: { status: string }) {
  return <span className={`logistics-pill logistics-status-${status.toLowerCase()}`}>{statusLabel(status)}</span>
}

function PlaceName({ place }: { place?: Place }) {
  return place ? <><strong>{place.name}</strong><small>{place.project ?? place.kind}</small></> : <>Select a source</>
}

export function RouteMap({ route, source, destination, tracking }: {
  route?: Route; source?: Place; destination: Place; tracking?: Shipment['tracking']
}) {
  const pathKey = JSON.stringify(route?.path ?? [])
  const pickupKey = JSON.stringify(route?.pickup ?? null)
  const destinationKey = JSON.stringify(route?.destination ?? null)
  const sourceName = source?.name
  const { path, pins } = useMemo(() => {
    const path = JSON.parse(pathKey) as Coordinates[]
    const pickup = (JSON.parse(pickupKey) as Coordinates | null) ?? path[0]
    const finish = (JSON.parse(destinationKey) as Coordinates | null) ?? path.at(-1)
    const pins: MapPin[] = []
    if (pickup) pins.push({ ...pickup, id: 'source', title: sourceName ?? 'Pickup', kind: 'pickup', active: true })
    if (finish) pins.push({ ...finish, id: 'destination', title: destination.name, kind: 'destination', active: true })
    return { path, pins }
  }, [pathKey, pickupKey, destinationKey, sourceName, destination.name])
  const position = tracking?.position
  const vehicle = position ? { ...position, label: trackingLabels[tracking.mode], simulated: tracking.mode === 'DEMO' } : undefined
  return <section className="logistics-card logistics-map" aria-label="Route overview">
    <header><div><h2>Route overview</h2><small>{route?.provider === 'OSRM' ? 'Planned road route · OSRM' : path.length ? 'Planned straight line · 40 km/h' : 'Planned route unavailable'}</small></div>
    </header>
    <div className="logistics-map-body">
      {pins.length || position
        ? <Suspense fallback={<div className="logistics-map-placeholder">Loading route map…</div>}>
            <LocationMap points={pins} route={path} vehicle={vehicle} />
          </Suspense>
        : <div className="logistics-map-placeholder">{source ? 'Add site or warehouse coordinates to show the route.' : 'Select a reservation or shipment to see its route.'}</div>}
    </div>
    <div className="logistics-map-footer">
      <span><i className="logistics-dot pickup" />Pickup</span>
      <span><i className="logistics-dot dropoff" />Destination</span>
      {position && tracking && <span><i className={`logistics-dot ${tracking.mode === 'DEMO' ? 'demo' : 'vehicle'}`} />{trackingLabels[tracking.mode]}</span>}
    </div>
  </section>
}

export function LogisticsView({ workspace, source, shipment, selectedShipmentId, busy, loadingShipment, error, drivers, success, onSource, onShipment, onCreate, onAction, onPosition, onAssign, onReceipt }: {
  workspace: Workspace; source?: Source; shipment?: Shipment; selectedShipmentId?: string
  busy: boolean; loadingShipment: boolean; error?: ReactNode; success?: string; drivers?: Driver[]
  onSource: (id: string) => void; onShipment: (id: string) => void
  onCreate: (quantity: string, demo: boolean) => void; onAction: (action: Action) => void
  onPosition: (position: Coordinates) => void
  onAssign?: (driverId: string | null) => void
  onReceipt?: (receipt: ReceiptInput) => void
}) {
  const pickup = shipment?.source ?? source?.location
  const route = shipment?.route ?? source?.route
  const { unit } = workspace
  const progress = shipment?.tracking.progress
  const milestones = shipment ? deliveryMilestones(shipment.status, shipment.events) : []
  const trackingFeedback = shipment && routeFeedback(shipment)
  const linkedSource = selectedShipmentId == null

  return <div className="logistics-dashboard">
    <section className="logistics-card logistics-summary" aria-label="Shipment summary">
      <div className="logistics-summary-heading">
        <div><small>Requested material</small><h2>{workspace.material}</h2></div>
        <div className="logistics-badges">
          <Status status={shipment?.status ?? (linkedSource ? 'AWAITING_PLAN' : 'LOADING')} />
          {shipment && <span className={`logistics-pill logistics-mode-${shipment.tracking.mode.toLowerCase()}`}>
            {trackingLabels[shipment.tracking.mode]}
          </span>}
        </div>
      </div>
      <dl className="logistics-metrics">
        <Metric label="Quantity">{amountLabel(shipment?.quantity ?? workspace.requestedQuantity, unit)}</Metric>
        <Metric label="Pickup"><PlaceName place={pickup} /></Metric>
        <Metric label="Destination"><PlaceName place={workspace.destination} /></Metric>
        <Metric label="Planned distance">{distanceLabel(route)}</Metric>
        <Metric label={shipment?.estimatedArrivalAt ? currentEtaLabel(shipment) : 'Planned travel'}>
          {shipment?.estimatedArrivalAt ? timeLabel(shipment.estimatedArrivalAt) : durationLabel(route)}
        </Metric>
      </dl>
    </section>
    <div className="logistics-columns">
      <aside className="logistics-card logistics-queue" aria-label="Transfer operations">
        <h2>Operations</h2>
        <h3>Shipments <small>{workspace.transfers.length}</small></h3>
        {workspace.transfers.length ? <ul>{workspace.transfers.map(row => <li key={row.id}>
          <button type="button" disabled={busy} aria-pressed={selectedShipmentId === row.id} onClick={() => onShipment(row.id)}>
            <strong>{row.source.name}</strong><small>{amountLabel(row.quantity, unit)} · {statusLabel(row.status)}</small>
          </button>
        </li>)}</ul> : <p className="logistics-empty">No shipments yet.</p>}
        <h3>Reservations <small>{workspace.sources.length}</small></h3>
        {workspace.sources.length ? <ul>{workspace.sources.map(row => <li key={row.id}>
          <button type="button" disabled={busy} aria-pressed={linkedSource && source?.id === row.id} onClick={() => onSource(row.id)}>
            <strong>{row.location.name}</strong>
            <small>{amountLabel(row.quantity, unit)} · {distanceLabel(row.route)}</small>
            <small>{row.batchCode}</small>
            {workspace.recommendations?.some(choice => choice.id === row.id) || workspace.recommendedSourceId === row.id
              ? <span className="logistics-recommended">Recommended</span> : null}
            {row.blocker && <small className="logistics-unavailable">{row.blocker}</small>}
          </button>
        </li>)}</ul> : <p className="logistics-empty">No active reservations.</p>}
      </aside>
      <div className="logistics-center">
        <RouteMap route={route} source={pickup} destination={workspace.destination} tracking={shipment?.tracking} />
        {shipment && <section className="logistics-card logistics-timeline" aria-label="Activity timeline">
          <h2>Activity</h2>
          <ol>{shipment.events.map(event => <li key={event.id}>
            <span>{eventLabel(event.type)}</span><time dateTime={event.occurredAt}>{new Date(event.occurredAt).toLocaleString([], {
              month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
            })}</time>
          </li>)}</ol>
        </section>}
      </div>
      <aside className="logistics-card logistics-detail" aria-label="Shipment details">
        <h2>{shipment ? 'Shipment details' : 'Transfer plan'}</h2>
        {error}
        {success && <p className="logistics-success" role="status">{success}</p>}
        {loadingShipment && <p role="status">Loading shipment…</p>}
        {shipment && <div className="logistics-detail-shipment">
          <strong>{shipment.material}</strong>
          <Status status={shipment.status} />
          <dl className="logistics-detail-metrics">
            <Metric label="Pickup">{shipment.source.name}</Metric>
            <Metric label="Destination">{shipment.destination.name}</Metric>
            <Metric label="Shipment quantity">{amountLabel(shipment.quantity, unit)}</Metric>
            {shipment.status === 'IN_TRANSIT' ? <TrackingMetrics trip={shipment} />
              : <Metric label="Planned travel">{durationLabel(shipment.route)}</Metric>}
          </dl>
        </div>}
        <dl className="logistics-detail-metrics">
          <Metric label="Requested">{amountLabel(workspace.requestedQuantity, unit)}</Metric>
          <Metric label="Active holds">{amountLabel(workspace.reservedQuantity, unit)}</Metric>
          {(shipment || source) && <Metric label={shipment ? 'Shipment batch' : 'Source batch'}>{shipment?.batchCode ?? source?.batchCode}</Metric>}
          {shipment?.dispatchedQuantity != null && <>
            <Metric label="Dispatched">{amountLabel(shipment.dispatchedQuantity, unit)}</Metric>
            <Metric label="In transit">{amountLabel(shipment.inTransitQuantity ?? '0', unit)}</Metric>
            <Metric label="Usable received">{amountLabel(shipment.receivedQuantity ?? '0', unit)}</Metric>
            <Metric label="Damaged received">{amountLabel(shipment.receivedDamagedQuantity ?? '0', unit)}</Metric>
            {shipment.receivedQuarantinedQuantity && shipment.receivedQuarantinedQuantity !== '0' &&
              <Metric label="Quarantined">{amountLabel(shipment.receivedQuarantinedQuantity, unit)}</Metric>}
          </>}
        </dl>
        {shipment ? <>
          <dl className="logistics-detail-metrics">
            <Metric label="Approval">{shipment.approval
              ? <a href={`/approvals/requests/${shipment.approval.id}`}>{statusLabel(shipment.approval.status)}</a>
              : 'No request yet'}</Metric>
            <Metric label="Driver">{shipment.driver ? `${shipment.driver.firstName} ${shipment.driver.lastName}` : 'Unassigned'}</Metric>
          </dl>
          {shipment.canAssignDriver && drivers && <form className="logistics-form" key={shipment.driver?.id ?? shipment.id} onSubmit={event => {
            event.preventDefault()
            onAssign?.(String(new FormData(event.currentTarget).get('driverId') ?? '') || null)
          }}>
            <label>Driver assignment
              <select name="driverId" defaultValue={shipment.driver?.id ?? ''} disabled={busy}>
                <option value="">Unassigned</option>
                {drivers.map(driver => <option key={driver.id} value={driver.id}>{driver.firstName} {driver.lastName}</option>)}
              </select>
            </label>
            <button disabled={busy}>Save assignment</button>
          </form>}
          <div className="logistics-progress">
            <h3>Delivery milestones</h3>
            <ol>{milestones.map(({ state, label, reached, current }) => <li key={state} data-reached={reached}
              aria-current={current ? 'step' : undefined}>{label}</li>)}</ol>
            {progress != null && shipment.tracking.mode !== 'NONE' && !shipment.tracking.stale && <label>{shipment.tracking.mode === 'DEMO' ? 'Demo route progress' : 'Estimated route progress'} · {Math.round(progress * 100)}%
              <progress max={1} value={progress} /></label>}
            {shipment.tracking.updatedAt && <small>Last reported {timeLabel(shipment.tracking.updatedAt)}</small>}
            {shipment.tracking.accuracyMeters != null && <small className="logistics-note">Accuracy ±{Math.round(shipment.tracking.accuracyMeters)} m</small>}
            {trackingFeedback && <p className="logistics-unavailable" role="status">{trackingFeedback}</p>}
            {shipment.arrivalSource && <p className="logistics-note">{shipment.arrivalSource === 'GPS' ? 'GPS arrival detected'
              : shipment.arrivalSource === 'DEMO' ? 'Simulated arrival' : 'Arrival recorded manually'}</p>}
          </div>
          <div className="logistics-actions">
            {shipment.actions.map((action, index) => <button type="button" key={action}
              className={index === 0 ? 'pm-primary' : ''} disabled={busy} onClick={() => onAction(action)}>
              {actionLabels[action]}
            </button>)}
          </div>
          {shipment.canReportPosition && <PositionForm key={shipment.id} disabled={busy} onPosition={onPosition} />}
          {shipment.canReceive && <ReceiptForm key={`${shipment.id}:${shipment.inTransitQuantity}`}
            unit={unit} remaining={shipment.inTransitQuantity ?? '0'} busy={busy} onReceipt={onReceipt} />}
          {shipment.scanHref && <a href={shipment.scanHref}>Validate a material label</a>}
          {!!shipment.damageReceipts?.length && <details>
            <summary>Damage reports and receipts</summary>
            <ul>{shipment.damageReceipts.map(receipt => <li key={receipt.id}>
              {amountLabel(receipt.damagedQuantity, unit)} · {new Date(receipt.receivedAt).toLocaleString()}{' '}
              {receipt.damageReport ? <a href={'/damage-waste/' + receipt.damageReport.id}>{receipt.damageReport.reportCode ?? 'View damage report'}</a>
                : shipment.canLinkDamage ? <a href={'/damage-waste?receipt=' + receipt.id}>Review historical receipt for linking</a> : null}
            </li>)}</ul>
          </details>}
        </> : linkedSource && source ? <>
          <dl className="logistics-detail-metrics"><Metric label="Reserved at pickup">{amountLabel(source.quantity, unit)}</Metric></dl>
          {workspace.recommendations?.find(choice => choice.id === source.id) && <p className="logistics-note">
            {workspace.recommendationType} · {workspace.recommendations.find(choice => choice.id === source.id)?.reason}
          </p>}
          {source.canPlan ? <form key={source.id} className="logistics-form" onSubmit={event => {
            event.preventDefault()
            const data = new FormData(event.currentTarget)
            onCreate(String(data.get('quantity')), data.get('demo') === 'on')
          }}>
            <label>Transfer quantity ({unit})<input name="quantity" type="number" min="0.001" max={source.quantity}
              step="0.001" defaultValue={workspace.recommendations?.find(choice => choice.id === source.id)?.quantity ?? source.quantity} required disabled={busy} /></label>
            {workspace.canCreateDemo && <label className="logistics-check"><input type="checkbox" name="demo" disabled={busy} /> Enable demo simulation</label>}
            <button className="pm-primary" disabled={busy}>Create transfer</button>
          </form> : <p className="logistics-empty">{source.blocker ?? 'You have read access to this reservation.'}</p>}
        </> : linkedSource && <p className="logistics-empty">Choose a source reservation to plan a shipment.</p>}
      </aside>
    </div>
  </div>
}

function PositionForm({ disabled, onPosition }: {
  disabled: boolean; onPosition: (position: Coordinates) => void
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    onPosition({ latitude: Number(data.get('latitude')), longitude: Number(data.get('longitude')) })
  }
  return <details className="logistics-location">
    <summary>Update location</summary>
    <form onSubmit={submit} className="logistics-form">
      <div className="logistics-coordinate-fields">
        <label>Latitude<input name="latitude" inputMode="decimal" type="number" step="any" min="-90" max="90" required disabled={disabled} /></label>
        <label>Longitude<input name="longitude" inputMode="decimal" type="number" step="any" min="-180" max="180" required disabled={disabled} /></label>
      </div>
      <button disabled={disabled}>Save manual location</button>
    </form>
  </details>
}

export type ReceiptInput = { requestKey: string; usableQuantity: string; damagedQuantity: string; notes: string }

function ReceiptForm({ unit, remaining, busy, onReceipt }: { unit: string; remaining: string; busy: boolean; onReceipt?: (input: ReceiptInput) => void }) {
  const [requestKey] = useState(() => crypto.randomUUID())
  return <form className="logistics-form logistics-receipt" onSubmit={event => {
    event.preventDefault()
    const row = new FormData(event.currentTarget)
    onReceipt?.({ requestKey, usableQuantity: String(row.get('usable')), damagedQuantity: String(row.get('damaged')), notes: String(row.get('notes')) })
  }}>
    <h3>Verify receipt</h3>
    <small>{amountLabel(remaining, unit)} still in transit</small>
    <label>Usable received ({unit})<input name="usable" type="number" min="0" max={remaining} step="0.001" required disabled={busy} /></label>
    <label>Damaged received ({unit})<input name="damaged" type="number" min="0" max={remaining} step="0.001" defaultValue="0" required disabled={busy} /></label>
    <label>Receipt notes<textarea name="notes" rows={2} maxLength={1000} disabled={busy} /></label>
    <button className="pm-primary" disabled={busy}>Confirm receipt</button>
  </form>
}
