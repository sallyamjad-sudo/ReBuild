import { useEffect, useRef, useState } from 'react'
import { Failure } from '../Projects/components'
import type { Coordinates } from '../Projects/coordinates'
import { useMutation, useQuery, type Access } from '../Projects/project-hooks'
import { LogisticsView, type ReceiptInput } from './LogisticsView'
import { actionLabels, amountLabel, type Action, type Driver, type Shipment, type Workspace } from './logistics-model'
import './logistics.css'

const base = '/transfer-logistics'
type Queue = {
  page: number; pageSize: number; total: number
  items: { id: string; requestName: string | null; material: string; requestedQuantity: string; unit: string; destination: string; project: string }[]
}
type Selection = { type: 'shipment' | 'source'; id: string }

export default function LogisticsWorkspace({ access, requestItemId }: { access: Access; requestItemId?: string }) {
  if (requestItemId) return <ItemWorkspace key={requestItemId} access={access} id={requestItemId} />
  return <TransferIndex access={access} />
}

function TransferIndex({ access }: { access: Access }) {
  const [page, setPage] = useState(1)
  const result = useQuery<Queue>(access, `${base}?page=${page}`)
  return <div className="logistics-page">
    <header className="logistics-heading">
      <div><h1>Transfer logistics</h1><p>Plan and track shipments from reserved materials.</p></div>
      <a href="/material-matching">Material matching</a>
    </header>
    <section className="logistics-card logistics-index" aria-label="Requests with reservations">
      <h2>Reserved requests</h2>
      <Failure error={result?.error} />
      {!result && <p role="status">Loading reserved requests…</p>}
      {result?.data && !result.data.items.length && <p>Confirm a material match to see its reservations here.</p>}
      {result?.data?.items.map(item => <a className="logistics-index-row" href={`${base}/${item.id}`} key={item.id}>
        <div><strong>{item.material}</strong>{item.requestName && <small>{item.requestName}</small>}</div>
        <span>{amountLabel(item.requestedQuantity, item.unit)}</span>
        <div><strong>{item.destination}</strong><small>{item.project}</small></div>
        <span className="logistics-index-open">Open workspace <span aria-hidden="true">→</span></span>
      </a>)}
      {result?.data && result.data.total > result.data.pageSize && <div className="logistics-pagination">
        <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
        <span>Page {page} of {Math.ceil(result.data.total / result.data.pageSize)}</span>
        <button type="button" disabled={page * result.data.pageSize >= result.data.total} onClick={() => setPage(page + 1)}>Next</button>
      </div>}
    </section>
  </div>
}

function ItemWorkspace({ access, id }: { access: Access; id: string }) {
  const [selection, setSelection] = useState<Selection | undefined>(() => {
    const shipment = new URLSearchParams(location.search).get('shipment')
    return shipment ? { type: 'shipment', id: shipment } : undefined
  })
  const [revision, refresh] = useState(0)
  const [trackingRevision, refreshTracking] = useState(0)
  const [success, setSuccess] = useState<string>()
  const simulatedArrival = useRef<string | undefined>(undefined)
  const path = `${base}/request-items/${id}`
  const result = useQuery<Workspace>(access, path, revision, { keepDataOnRefresh: true })
  const workspace = result?.data
  const selected = selection ?? (workspace?.transfers[0] ? { type: 'shipment', id: workspace.transfers[0].id } : undefined)
  const shipmentId = selected?.type === 'shipment' ? selected.id : undefined
  const source = workspace?.sources.find(row => row.id === (selected?.type === 'source' ? selected.id : workspace?.recommendedSourceId))
    ?? workspace?.sources[0]
  const shipmentPath = shipmentId ? `${base}/transfers/${shipmentId}` : undefined
  const detail = useQuery<Shipment>(access, shipmentPath, revision + trackingRevision, {
    keepDataOnRefresh: true, retainDataOnTransientError: true,
  })
  // Keep the confirmed balance visible while the detail query still holds the pre-receipt row.
  const [receiptUpdate, setReceiptUpdate] = useState<{ previous: Shipment; current: Shipment }>()
  const shipment = receiptUpdate && receiptUpdate.previous === detail?.data
    ? receiptUpdate.current
    : detail?.data
  const driverOptions = useQuery<Driver[]>(access, shipment?.canAssignDriver ? `${shipmentPath}/drivers` : undefined, revision)
  const mutation = useMutation(access)
  const inTransit = shipment?.status === 'IN_TRANSIT'
  const running = shipment?.tracking.running
  const busy = mutation.busy

  useEffect(() => {
    if (!shipment || busy || (!inTransit && !['PENDING_APPROVAL', 'READY_TO_DISPATCH'].includes(shipment.status))) return
    const interval = window.setInterval(() => refreshTracking(value => value + 1), running ? 1200 : 5000)
    return () => window.clearInterval(interval)
  }, [shipment?.id, shipment?.status, running, busy, inTransit, shipment])

  const { submit } = mutation
  const demoArrivalId = shipment?.actions.includes('DEMO_ARRIVE') ? shipment.id : undefined
  useEffect(() => {
    if (!demoArrivalId || busy || simulatedArrival.current === demoArrivalId) return
    simulatedArrival.current = demoArrivalId
    void submit<Shipment>(`${base}/transfers/${demoArrivalId}/actions`, 'POST', { action: 'DEMO_ARRIVE' }, () => {
      setSuccess('Simulated arrival recorded.')
      refresh(value => value + 1)
    })
  }, [demoArrivalId, busy, submit])

  function choose(next: Selection) {
    setSelection(next)
    setSuccess(undefined)
  }

  function onCreate(quantity: string, demo: boolean) {
    if (!source) return
    void mutation.submit<Shipment>(`${path}/transfers`, 'POST', { reservationId: source.id, quantity, demo }, row => {
      choose({ type: 'shipment', id: row.id })
      setSuccess('Transfer plan created.')
      refresh(value => value + 1)
    })
  }

  function onAction(action: Action) {
    if (!shipmentPath) return
    setSuccess(undefined)
    void mutation.submit<Shipment>(`${shipmentPath}/actions`, 'POST', { action }, row => {
      setSuccess(row.status === 'PENDING_APPROVAL' ? 'Approval requested.' : `${actionLabels[action]} recorded.`)
      refresh(value => value + 1)
    })
  }

  function onPosition(position: Coordinates) {
    if (!shipmentPath || busy) return
    setSuccess(undefined)
    void mutation.submit<Shipment>(`${shipmentPath}/position`, 'POST', { source: 'MANUAL', ...position }, () => {
      setSuccess('Manual location saved.')
      refreshTracking(value => value + 1)
    })
  }

  function onAssign(driverId: string | null) {
    if (!shipmentPath) return
    setSuccess(undefined)
    void submit<Shipment>(`${shipmentPath}/driver`, 'POST', { driverId }, () => {
      setSuccess('Driver assignment saved.')
      refresh(value => value + 1)
    })
  }

  function onReceipt(receipt: ReceiptInput) {
    if (!shipmentPath) return
    setSuccess(undefined)
    void submit<Shipment>(`${shipmentPath}/receipts`, 'POST', receipt, row => {
      if (shipment) setReceiptUpdate({ previous: shipment, current: row })
      setSuccess(row.status === 'COMPLETED' ? 'Receipt complete.' : 'Partial receipt recorded.')
      refresh(value => value + 1)
    })
  }

  return <div className="logistics-page">
    <header className="logistics-heading">
      <div><h1>Transfer logistics</h1>{workspace?.requestName && <p>{workspace.requestName}</p>}</div>
      <a href={base}>All reserved requests</a>
    </header>
    <Failure error={result?.error} />
    {!result && <p role="status">Loading transfer workspace…</p>}
    {workspace && <LogisticsView workspace={workspace} source={source} shipment={shipment} selectedShipmentId={shipmentId}
      busy={busy} loadingShipment={!!shipmentId && !detail} onSource={row => choose({ type: 'source', id: row })}
      onShipment={row => choose({ type: 'shipment', id: row })} onCreate={onCreate} onAction={onAction} onPosition={onPosition}
      onAssign={onAssign} onReceipt={onReceipt} drivers={driverOptions?.data} success={success}
      error={<><Failure error={mutation.error ?? detail?.error ?? driverOptions?.error} />
        {!!detail?.error && shipment && <p role="status">Connection interrupted. Showing the last shipment update.</p>}</>} />}
  </div>
}
