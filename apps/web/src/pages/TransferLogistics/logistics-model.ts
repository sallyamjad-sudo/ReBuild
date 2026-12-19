import type { Coordinates } from '../Projects/coordinates'

export type Place = { id: string | null; name: string; project: string | null; kind: string; address: string | null }
export type Route = { provider: 'OSRM' | 'STRAIGHT_LINE' | 'UNAVAILABLE'; path: Coordinates[]; distanceKm: number | null; travelMinutes: number | null; pickup?: Coordinates; destination?: Coordinates }
export type Source = {
  id: string; location: Place; quantity: string; batchCode: string; route: Route
  confirmed: boolean; canPlan: boolean; blocker: string | null
}
type ShipmentRow = { id: string; status: string; source: Place; quantity: string }
export type Workspace = {
  id: string; requestName: string | null; material: string; unit: string; requestedQuantity: string
  reservedQuantity: string; destination: Place; sources: Source[]; recommendedSourceId: string | null
  transfers: ShipmentRow[]
  recommendationType?: string
  recommendations?: { id: string; quantity: string; reason: string }[]
  canCreateDemo?: boolean
}
export type TrackingMode = 'NONE' | 'DEMO' | 'LIVE' | 'MANUAL'
export type Trip = ShipmentRow & {
  material: string; unit: string; destination: Place; route: Route; estimatedArrivalAt: string | null
  tracking: { mode: TrackingMode; running: boolean; position: Coordinates | null; progress: number | null; updatedAt: string | null; stale?: boolean; accuracyMeters?: number | null
    routeMatch?: 'ON_ROUTE' | 'OFF_ROUTE' | 'LOW_ACCURACY' | 'ROUTE_UNAVAILABLE' | null }
  remainingDistanceKm?: number | null; remainingSeconds?: number | null
  plannedArrivalAt?: string | null
  estimateBasis?: 'LIVE_ROAD' | 'ROAD_PROJECTION' | 'STRAIGHT_LINE_PROJECTION' | 'MANUAL_PROJECTION' | 'SIMULATION' | null
  arrivalSource?: 'GPS' | 'DEMO' | 'MANUAL' | null
  demoShipment?: boolean
}
export type Driver = { id: string; firstName: string; lastName: string }
export type Shipment = Trip & {
  requestedQuantity: string; reservedQuantity: string
  batchCode: string; actions: Action[]; canReportPosition: boolean
  events: { id: string; type: string; occurredAt: string }[]
  driver?: Driver | null; canAssignDriver?: boolean; canReceive?: boolean
  approval?: { id: string; status: string; executionStatus: string } | null
  dispatchedQuantity?: string; inTransitQuantity?: string; receivedQuantity?: string
  receivedDamagedQuantity?: string; receivedQuarantinedQuantity?: string
  damageReceipts?: { id: string; receivedAt: string; damagedQuantity: string; damageReport: { id: string; reportCode: string } | null }[]
  canLinkDamage?: boolean
  scanHref?: string | null
}

export const actionLabels = {
  READY: 'Prepare for dispatch', DISPATCH: 'Dispatch', START_DEMO: 'Start demo tracking',
  STOP_DEMO: 'Stop demo tracking', ARRIVE: 'Mark arrived', COMPLETE: 'Complete transfer', CANCEL: 'Cancel plan',
  DEMO_ARRIVE: 'Record demo arrival',
}
export type Action = keyof typeof actionLabels

export const trackingLabels: Record<TrackingMode, string> = {
  NONE: 'Awaiting location', DEMO: 'Demo simulation', LIVE: 'Live update', MANUAL: 'Manual location update',
}

const milestones = [
  ['DRAFT', 'Planned'], ['READY_TO_DISPATCH', 'Loading'], ['IN_TRANSIT', 'In transit'],
  ['ARRIVED', 'Arrived'], ['COMPLETED', 'Delivered'],
] as const

export function deliveryMilestones(status: string, events: Shipment['events']) {
  const codes = new Set(events.map(event => event.type))
  const cancelled = status === 'CANCELLED' || status === 'REJECTED'
  const phase = status === 'PARTIALLY_RECEIVED' ? 'ARRIVED' : status
  const rank = milestones.findIndex(([state]) => state === phase)
  const hasPartial = status === 'PARTIALLY_RECEIVED' || (status === 'COMPLETED' && codes.has('PARTIAL_RECEIPT'))
  const reached = Math.max(0, rank, cancelled && codes.has('READY') ? 1 : 0)
  return milestones.flatMap(([state, label], index) => {
    const milestone = { state, label, reached: index <= reached,
      current: !cancelled && status !== 'PARTIALLY_RECEIVED' && index === reached }
    return state === 'COMPLETED' && hasPartial
      ? [{ state: 'PARTIALLY_RECEIVED', label: 'Partially received', reached: true, current: status === 'PARTIALLY_RECEIVED' }, milestone]
      : [milestone]
  })
}

const eventLabels: Record<string, string> = {
  PLANNED: 'Transfer planned', READY: 'Ready to dispatch', DISPATCHED: 'Dispatched',
  DEMO_STARTED: 'Demo simulation started', DEMO_STOPPED: 'Demo simulation paused',
  LIVE_LOCATION: trackingLabels.LIVE, MANUAL_LOCATION: trackingLabels.MANUAL,
  ARRIVED: 'Arrived at destination', COMPLETED: 'Received into stock', CANCELLED: 'Plan cancelled',
  APPROVAL_REQUESTED: 'Transfer approval requested', APPROVED: 'Transfer approved', REJECTED: 'Transfer rejected',
  DRIVER_ASSIGNED: 'Driver assignment updated', GPS_ARRIVED: 'GPS arrival detected', DEMO_ARRIVED: 'Demo arrival',
  PARTIAL_RECEIPT: 'Partial receipt recorded',
}

export const statusLabel = (status: string) =>
  status === 'READY_TO_DISPATCH' ? 'Ready to dispatch'
    : status === 'PARTIALLY_RECEIVED' ? 'Partially received'
    : milestones.find(([value]) => value === status)?.[1] ?? status.replaceAll('_', ' ').toLowerCase()
export const eventLabel = (event: string) => eventLabels[event] ?? statusLabel(event)
export const kmLabel = (distance?: number | null) => distance == null ? 'Unavailable' : `${distance.toLocaleString(undefined, { maximumFractionDigits: 2 })} km`
export const distanceLabel = (route?: Route) => kmLabel(route?.distanceKm)
export const durationLabel = (route?: Route) => route?.travelMinutes == null ? 'Unavailable' : `${route.travelMinutes} min`
export const remainingTime = (seconds?: number | null) => seconds == null ? 'Unavailable' : seconds < 60 ? `${seconds} s` : `${Math.ceil(seconds / 60)} min`
export const amountLabel = (amount: string, unit: string) => `${amount} ${unit}`
export const timeLabel = (value: string) => new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

export function currentEtaLabel(trip: Trip) {
  if (trip.estimateBasis === 'SIMULATION') return 'Demo ETA'
  if (trip.estimateBasis === 'MANUAL_PROJECTION') return 'Manual ETA'
  if (trip.estimateBasis === 'STRAIGHT_LINE_PROJECTION') return 'Straight-line ETA'
  return 'Live ETA'
}

export function routeFeedback(trip: Trip) {
  if (trip.status !== 'IN_TRANSIT') return null
  const { stale, routeMatch, mode } = trip.tracking
  if (stale) return routeMatch === 'OFF_ROUTE'
    ? 'Last position was off the planned route. Waiting for a fresh update.'
    : 'Location updates are stale.'
  if (routeMatch === 'LOW_ACCURACY') return 'Waiting for a more accurate GPS fix.'
  if (routeMatch === 'OFF_ROUTE') return trip.estimateBasis === 'LIVE_ROAD'
    ? 'Off the planned route. Estimates use a new road route.'
    : 'Off the planned route. Current road estimates are unavailable.'
  if (routeMatch === 'ROUTE_UNAVAILABLE' && mode === 'LIVE') return trip.estimateBasis === 'LIVE_ROAD'
    ? 'Estimates use a road route from the latest GPS fix.'
    : 'Current road estimates are unavailable.'
  return null
}
