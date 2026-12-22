import { useEffect, useState } from 'react'
import { api, ApiError } from '../Projects/api'
import { Failure } from '../Projects/components'
import { useMutation, useQuery, type Access } from '../Projects/project-hooks'
import { RouteMap, Status, TrackingMetrics } from './LogisticsView'
import { amountLabel, durationLabel, routeFeedback, statusLabel, timeLabel, trackingLabels, type Trip } from './logistics-model'
import './logistics.css'

type DriverTrip = Trip & { canStartTrip: boolean; canTrack: boolean }
const driverPath = '/transfer-logistics/driver/shipments'

export function DriverTripView({ trip, busy, tracking, feedback, onStart, onEnable, onPause }: {
  trip: DriverTrip; busy: boolean; tracking: boolean; feedback?: string;
  onStart: () => void; onEnable: () => void; onPause: () => void
}) {
  return <section className="driver-trip">
    <section className="logistics-card logistics-detail">
      <div className="logistics-summary-heading"><h2>{trip.material}</h2><Status status={trip.status} /></div>
      <dl className="logistics-detail-metrics">
        <div><dt>Quantity</dt><dd>{amountLabel(trip.quantity, trip.unit)}</dd></div>
        <div><dt>Pickup</dt><dd>{trip.source.name}</dd></div>
        <div><dt>Destination</dt><dd>{trip.destination.name}</dd></div>
        {trip.destination.address && <div><dt>Address</dt><dd>{trip.destination.address}</dd></div>}
        {trip.status === 'IN_TRANSIT' ? <TrackingMetrics trip={trip} />
          : <div><dt>Planned travel</dt><dd>{durationLabel(trip.route)}</dd></div>}
        <div><dt>Tracking</dt><dd>{trip.demoShipment ? 'Demo shipment' : trackingLabels[trip.tracking.mode]}</dd></div>
        {trip.tracking.updatedAt && <div><dt>Last update</dt><dd>{timeLabel(trip.tracking.updatedAt)}</dd></div>}
        {trip.tracking.accuracyMeters != null && <div><dt>Accuracy</dt><dd>±{Math.round(trip.tracking.accuracyMeters)} m</dd></div>}
      </dl>
      {trip.arrivalSource && <p role="status">{trip.arrivalSource === 'GPS' ? 'GPS arrival recorded.' : 'Arrival recorded.'} Destination staff will verify receipt.</p>}
      {routeFeedback(trip) && <p role="status">{routeFeedback(trip)}</p>}
      {feedback && <p role="status" className="logistics-note">{feedback}</p>}
      {trip.canStartTrip && <button className="pm-primary" disabled={busy} onClick={onStart}>Start trip</button>}
      {trip.canTrack && (tracking ? <button onClick={onPause}>Pause GPS sharing</button>
        : <button className="pm-primary" disabled={busy} onClick={onEnable}>Enable GPS sharing</button>)}
    </section>
    <RouteMap route={trip.route} source={trip.source} destination={trip.destination} tracking={trip.tracking} />
  </section>
}

export default function DriverWorkspace({ access }: { access: Access }) {
  const [selected, setSelected] = useState(() => new URLSearchParams(location.search).get('shipment') ?? undefined)
  const [revision, refresh] = useState(0)
  const items = useQuery<DriverTrip[]>(access, driverPath, revision, { keepDataOnRefresh: true, retainDataOnTransientError: true })
  const id = items?.data?.find(row => row.id === selected)?.id ?? items?.data?.[0]?.id
  const detail = useQuery<DriverTrip>(access, id ? driverPath + '/' + id : undefined, revision, {
    keepDataOnRefresh: true, retainDataOnTransientError: true,
  })
  const trip = detail?.data
  const [trackingId, setTrackingId] = useState<string>()
  const [feedback, setFeedback] = useState<string>()
  const [online, setOnline] = useState(() => navigator.onLine)
  const mutation = useMutation(access)
  const { session, expire } = access
  const enabled = !!id && trackingId === id && trip?.canTrack === true && online && !detail?.error

  useEffect(() => {
    const connected = () => { setOnline(true); refresh(value => value + 1) }
    const disconnected = () => setOnline(false)
    window.addEventListener('online', connected)
    window.addEventListener('offline', disconnected)
    return () => {
      window.removeEventListener('online', connected)
      window.removeEventListener('offline', disconnected)
    }
  }, [])

  useEffect(() => {
    const timer = window.setInterval(() => refresh(value => value + 1), 6500)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!enabled || !id) return
    const controller = new AbortController()
    let pending = false
    let lastSent = 0
    function stop() {
      controller.abort()
      navigator.geolocation.clearWatch(watch)
      window.clearInterval(heartbeat)
    }
    function failed(error: GeolocationPositionError) {
      if (controller.signal.aborted) return
      const explanation = error.code === 1 ? 'Location permission denied. Enable it in browser settings to resume.'
        : error.code === 3 ? 'Waiting for a fresh location fix.'
          : 'Device location is unavailable. Check GPS and connectivity.'
      setFeedback(explanation)
      if (error.code === 1) { stop(); setTrackingId(undefined) }
    }
    function update(position: GeolocationPosition) {
      if (controller.signal.aborted || pending || Date.now() - lastSent < 5500) return
      if (!navigator.onLine) { setFeedback('Connection lost. GPS sharing will resume when you reconnect.'); return }
      pending = true
      lastSent = Date.now()
      const { latitude, longitude, accuracy: accuracyMeters } = position.coords
      void api<DriverTrip>('/transfer-logistics/transfers/' + id + '/position', session, {
        method: 'POST', body: JSON.stringify({ source: 'LIVE', latitude, longitude, accuracyMeters,
          observedAt: new Date(position.timestamp).toISOString() }), signal: controller.signal,
      }).then(row => {
        if (controller.signal.aborted) return
        setFeedback(row.canTrack ? 'GPS sharing active.' : 'Arrival recorded. GPS sharing ended.')
        if (!row.canTrack) { stop(); setTrackingId(undefined) }
        refresh(value => value + 1)
      }).catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status === 401) { stop(); expire(); return }
        if (error instanceof ApiError && [403, 404].includes(error.status)) {
          stop(); setTrackingId(undefined); setFeedback('Trip access changed. GPS sharing ended.')
        } else {
          setFeedback(error instanceof ApiError ? error.message : 'Connection lost. GPS sharing will retry.')
        }
        refresh(value => value + 1)
      }).finally(() => { pending = false })
    }
    const options = { enableHighAccuracy: true, maximumAge: 0, timeout: 12_000 }
    const watch = navigator.geolocation.watchPosition(update, failed, options)
    const heartbeat = window.setInterval(() => {
      if (!controller.signal.aborted) navigator.geolocation.getCurrentPosition(update, failed, options)
    }, 12_000)
    return stop
  }, [enabled, id, session, expire])

  function enable() {
    if (!id || !trip?.canTrack) return
    if (!window.isSecureContext || !navigator.geolocation) {
      setFeedback('GPS is available over HTTPS or localhost. Ask dispatch to record a manual location.')
      return
    }
    setFeedback('Waiting for device permission and a location fix.')
    setTrackingId(id)
  }

  return <div className="logistics-page driver-page">
    <header className="logistics-heading"><div><h1>Driver dashboard</h1><p>Assigned deliveries</p></div></header>
    <Failure error={items?.error ?? detail?.error ?? mutation.error} />
    {!items && <p role="status">Loading assigned shipments…</p>}
    {items?.data?.length === 0 && <p className="logistics-card">No shipments assigned.</p>}
    {!!items?.data?.length && <label>Shipment<select value={id} disabled={mutation.busy} onChange={event => {
      setSelected(event.target.value); setTrackingId(undefined); setFeedback(undefined)
    }}>
      {items.data.map(row => <option key={row.id} value={row.id}>{row.destination.name} · {statusLabel(row.status)} · {amountLabel(row.quantity, row.unit)}</option>)}
    </select></label>}
    {trip && <DriverTripView trip={trip} busy={mutation.busy || !online} tracking={enabled}
      feedback={!online ? 'Connection lost. GPS sharing is paused until you reconnect.' : feedback} onEnable={enable}
      onPause={() => { setTrackingId(undefined); setFeedback('GPS sharing paused.') }}
      onStart={() => void mutation.submit(driverPath + '/' + trip.id + '/start', 'POST', {}, () => {
        setFeedback('Trip started. Enable GPS sharing to report your location.')
        refresh(value => value + 1)
      })} />}
  </div>
}
