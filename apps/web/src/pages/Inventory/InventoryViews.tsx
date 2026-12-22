import { useCallback, useMemo, useState } from 'react'
import { api, ApiError, query, type Page } from '../Projects/api'
import { Dialog, Empty, Failure, Pager, Pending } from '../Projects/components'
import LocationMap, { type MapPin } from '../Projects/LocationMap'
import type { Coordinates } from '../Projects/coordinates'
import { useQuery } from '../Projects/project-hooks'
import { Choices, DecimalInput, Table } from './InventoryStock'
import { decimalDifference } from './inventory-decimals'
import { approvalLink } from '../Approvals/approval-outcome'
import { decodeMaterials } from './inventory-options'
import {
  displayTime,
  eligibleLocations,
  inventoryLink,
  mutation,
  permissions,
  useInventoryForm,
  value,
  type Alert,
  type Inspection,
  type Movement,
  type Nearby,
  type NearbyLocation,
  type Overview,
  type Stock,
  type WorkspaceProps,
} from './inventory-api'

function AlertList({
  alerts,
  scope,
}: {
  alerts: Alert[]
  scope: WorkspaceProps['scope']
}) {
  if (!alerts.length)
    return <Empty>No alerts match the selected filters.</Empty>
  return (
    <ul className="inv-alert-list">
      {alerts.map((r) => (
        <li key={r.id} className={`inv-alert inv-${r.severity}`}>
          <div>
            <span className="inv-tag">{r.severity}</span>
            <strong>
              {r.material} · {r.location}
            </strong>
          </div>
          <p>{r.explanation}</p>
          <small>
            {r.type.replaceAll('-', ' ')} · {r.quantity} {r.unit}
            {r.minimumQuantity
              ? ` · Minimum ${r.minimumQuantity} ${r.unit}`
              : ''}
          </small>
          <a
            href={inventoryLink('stock', {
              ...scope,
              stockId: r.stockId,
              locationId: r.locationId,
              materialId: r.materialId,
            })}
          >
            View affected stock
          </a>
        </li>
      ))}
    </ul>
  )
}

function MovementTable({
  movements,
  context,
}: {
  movements: Movement[]
  context: WorkspaceProps['context']
}) {
  if (!movements.length)
    return <Empty>No stock movements were recorded in this scope.</Empty>
  const names = new Map(context.locations.map((r) => [r.id, r.name]))
  return (
    <Table
      label="Stock movements"
      headings={[
        'Timestamp',
        'Material',
        'Type',
        'Quantity',
        'Source',
        'Destination',
        'Reference / reason',
      ]}
    >
      {movements.map((r) => (
        <tr key={r.id}>
          <td>{displayTime(r.createdAt)}</td>
          <th scope="row">
            {r.batch.material.name}
            <small>{r.batch.material.code}</small>
          </th>
          <td>{r.movementType}</td>
          <td>
            {r.quantity} {r.batch.material.baseUnit}
            <small>{r.condition}</small>
          </td>
          <td>
            {r.sourceLocationId
              ? (names.get(r.sourceLocationId) ?? r.sourceLocationId)
              : '—'}
          </td>
          <td>
            {r.destinationLocationId
              ? (names.get(r.destinationLocationId) ?? r.destinationLocationId)
              : '—'}
          </td>
          <td>
            <code>{r.referenceId ?? r.id}</code>
            {r.reason && <small>{r.reason}</small>}
          </td>
        </tr>
      ))}
    </Table>
  )
}

export function InventoryOverview({
  access,
  scope,
  context,
  revision,
}: WorkspaceProps) {
  const response = useQuery<Overview>(
    access,
    '/inventory/overview' + query(scope),
    revision,
    { keepDataOnRefresh: true },
  )
  const [unit, setUnit] = useState('')
  const [metric, setMetric] = useState<
    'availableQuantity' | 'physicalQuantity' | 'quarantinedQuantity'
  >('availableQuantity')
  if (response?.error) return <Failure error={response.error} />
  if (!response?.data) return <Pending />
  const data = response.data
  const selectedUnit = data.byUnit.some((row) => row.unit === unit)
    ? unit
    : data.byUnit[0]?.unit
  const chart = data.locations.map((r) => ({
    id: r.id,
    name: r.name,
    total:
      r.byUnit.find((row) => row.unit === selectedUnit)?.quantities[metric] ??
      '0',
  }))
  const maximum = chart.reduce(
    (largest, { total }) => Math.max(largest, Math.abs(Number(total))),
    1,
  )
  const indicators = [
    'low-stock',
    'out-of-stock',
    'expiring',
    'expired',
    'quarantined',
    'damaged',
  ]
  const canReadMovements = eligibleLocations(context, scope).some((row) =>
    row.capabilities.includes(permissions.movements),
  )
  return (
    <div className="inv-stack">
      <div className="inv-stat-grid">
        {(
          [
            ['Materials', data.counts.materials],
            ['Batches', data.counts.batches],
            ['Stock records', data.counts.stockRecords],
            ['Locations', data.counts.locations],
          ] as const
        ).map(([name, count]) => (
          <div className="inv-stat" key={name}>
            <span>{name}</span>
            <strong>{count.toLocaleString()}</strong>
          </div>
        ))}
      </div>
      <div className="inv-indicators">
        {indicators.map((type) => (
          <a key={type} href={inventoryLink('alerts', { ...scope, type })}>
            <strong>{data.alerts.filter((r) => r.type === type).length}</strong>{' '}
            {type.replaceAll('-', ' ')}
          </a>
        ))}
      </div>
      <div className="inv-overview-grid">
        <section className="inv-panel">
          <div className="inv-section-head">
            <h2>Stock by location</h2>
            <small>Updated {displayTime(data.asOf)}</small>
          </div>
          {selectedUnit ? (
            <>
              <div className="inv-actions">
                <label>
                  Unit
                  <select
                    value={selectedUnit}
                    onChange={(event) => setUnit(event.target.value)}
                  >
                    {data.byUnit.map((r) => (
                      <option key={r.unit} value={r.unit}>
                        {r.unit}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Measure
                  <select
                    value={metric}
                    onChange={(event) =>
                      setMetric(event.target.value as typeof metric)
                    }
                  >
                    <option value="availableQuantity">Available</option>
                    <option value="physicalQuantity">Physical on hand</option>
                    <option value="quarantinedQuantity">Quarantined</option>
                  </select>
                </label>
              </div>
              <ul
                className="inv-chart"
                aria-label={`Location comparison in ${selectedUnit}`}
              >
                {chart.map(({ id, name, total }) => (
                  <li key={id}>
                    <a
                      href={inventoryLink('stock', {
                        ...scope,
                        locationId: id,
                      })}
                    >
                      {name}
                    </a>
                    <div className="inv-bar-track" aria-hidden="true">
                      <span
                        style={{
                          width: `${(Math.abs(Number(total)) / maximum) * 100}%`,
                        }}
                      />
                    </div>
                    <span>
                      {total} {selectedUnit}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <Empty>No balances have been recorded for these locations.</Empty>
          )}
        </section>
        <section className="inv-panel">
          <div className="inv-section-head">
            <h2>Priority alerts</h2>
            <a href={inventoryLink('alerts', scope)}>All alerts</a>
          </div>
          <AlertList scope={scope} alerts={data.alerts.slice(0, 4)} />
        </section>
      </div>
      <section className="inv-panel">
        <h2>Quantity breakdown</h2>
        {data.byUnit.length ? (
          <Table
            label="Inventory quantities by unit"
            headings={[
              'Unit',
              'Physical',
              'Usable',
              'Allocated',
              'Reserved',
              'Free',
              'Available',
              'Quarantined',
              'Damaged',
            ]}
          >
            {data.byUnit.map(({ unit, quantities: r }) => (
              <tr key={unit}>
                <th scope="row">{unit}</th>
                <td>{r.physicalQuantity}</td>
                <td>{r.usableQuantity}</td>
                <td>{r.allocatedQuantity}</td>
                <td>{r.reservedQuantity}</td>
                <td>{r.freeQuantity}</td>
                <td>{r.availableQuantity}</td>
                <td>{r.quarantinedQuantity}</td>
                <td>{r.damagedQuantity}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No quantities are available in this scope.</Empty>
        )}
        {data.byMaterial.length > 0 && (
          <Table
            label="Inventory quantities by material"
            headings={[
              'Material',
              'Unit',
              'Physical',
              'Usable',
              'Allocated',
              'Reserved',
              'Free',
              'Available',
            ]}
          >
            {data.byMaterial.map(({ material, quantities: r }) => (
              <tr key={material.id}>
                <th scope="row">
                  <a
                    href={inventoryLink('stock', {
                      ...scope,
                      materialId: material.id,
                    })}
                  >
                    {material.name}
                  </a>
                </th>
                <td>{material.baseUnit}</td>
                <td>{r.physicalQuantity}</td>
                <td>{r.usableQuantity}</td>
                <td>{r.allocatedQuantity}</td>
                <td>{r.reservedQuantity}</td>
                <td>{r.freeQuantity}</td>
                <td>{r.availableQuantity}</td>
              </tr>
            ))}
          </Table>
        )}
      </section>
      {canReadMovements && (
        <section className="inv-panel">
          <div className="inv-section-head">
            <h2>Recent movements</h2>
            <a href={inventoryLink('movements', scope)}>Movement history</a>
          </div>
          <MovementTable context={context} movements={data.recentMovements} />
        </section>
      )}
    </div>
  )
}

export function InventoryAlerts(props: WorkspaceProps) {
  const { access, scope, context, revision, change } = props
  const [severity, setSeverity] = useState('')
  const [type, setType] = useState(
    new URLSearchParams(location.search).get('type') ?? '',
  )
  const [edit, setEdit] = useState(false)
  const [selected, setSelected] = useState<{
    locationId: string
    materialId: string
    minimum: string
  }>()
  const data = useQuery<Overview>(
    access,
    '/inventory/overview' + query(scope),
    revision,
    { keepDataOnRefresh: true },
  )
  const materials = useQuery(access, '/materials', revision, {
    decode: decodeMaterials,
  })
  const locations = eligibleLocations(context, scope).filter(
    (r) => r.canConfigure && r.capabilities.includes(permissions.threshold),
  )
  const form = useInventoryForm(access, (message) => {
    change(message)
    setEdit(false)
  })
  return (
    <div className="inv-stack">
      <section className="inv-panel">
        <div className="inv-section-head">
          <h2>Inventory alerts</h2>
          {locations.length > 0 && (
            <button
              className="pm-primary"
              type="button"
              onClick={() => {
                setSelected(undefined)
                setEdit(true)
              }}
            >
              Set minimum stock
            </button>
          )}
        </div>
        <div className="inv-actions">
          <label>
            Severity
            <select
              value={severity}
              onChange={(event) => setSeverity(event.target.value)}
            >
              <option value="">All severities</option>
              <option value="critical">Critical</option>
              <option value="warning">Warning</option>
              <option value="info">Info</option>
            </select>
          </label>
          <label>
            Alert type
            <select
              value={type}
              onChange={(event) => setType(event.target.value)}
            >
              <option value="">All alert types</option>
              {[
                'low-stock',
                'out-of-stock',
                'expiring',
                'expired',
                'quarantined',
                'damaged',
                'inactive',
                'inconsistent',
              ].map((item) => (
                <option key={item} value={item}>
                  {item.replaceAll('-', ' ')}
                </option>
              ))}
            </select>
          </label>
        </div>
        {!data && <Pending />}
        <Failure error={data?.error} />
        {data?.data && (
          <AlertList
            alerts={data.data.alerts.filter(
              (r) =>
                (!severity || severity === r.severity) &&
                (!type || type === r.type),
            )}
            scope={scope}
          />
        )}
      </section>
      <section className="inv-panel">
        <h2>Minimum stock by location</h2>
        {data?.data?.thresholds.length ? (
          <Table
            label="Stock thresholds"
            headings={['Material', 'Location', 'Minimum', 'Actions']}
          >
            {data.data.thresholds.map((r) => (
              <tr key={r.locationId + r.material.id}>
                <th scope="row">{r.material.name}</th>
                <td>
                  {
                    context.locations.find(({ id }) => id === r.locationId)
                      ?.name
                  }
                </td>
                <td>
                  {r.minimumQuantity} {r.material.baseUnit}
                </td>
                <td>
                  {locations.some(({ id }) => id === r.locationId) && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelected({
                          locationId: r.locationId,
                          materialId: r.material.id,
                          minimum: r.minimumQuantity,
                        })
                        setEdit(true)
                      }}
                    >
                      Edit minimum
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          data?.data && <Empty>No thresholds have been configured.</Empty>
        )}
      </section>
      {edit && (
        <Dialog
          title="Set minimum stock"
          close={() => setEdit(false)}
          busy={form.busy}
        >
          <p>
            Set the minimum in the material’s base unit. Enter zero to remove
            the minimum.
          </p>
          <form
            onSubmit={(event) =>
              void form.submit(
                event,
                (data) =>
                  mutation(access, '/inventory/thresholds', 'PUT', {
                    locationId: value(data, 'locationId'),
                    materialId: value(data, 'materialId'),
                    minimumQuantity: value(data, 'minimum'),
                  }),
                'Stock threshold saved.',
              )
            }
          >
            <fieldset className="inv-grid-form" disabled={form.busy}>
              <Choices
                name="locationId"
                label="Location"
                initial={selected?.locationId}
                values={locations.map((row) => [row.id, row.name])}
              />
              <Choices
                name="materialId"
                label="Material and unit"
                initial={selected?.materialId}
                values={(materials?.data ?? [])
                  .filter((r) => r.isActive || r.id === selected?.materialId)
                  .map((row) => [row.id, `${row.name} · ${row.baseUnit}`])}
              />
              <DecimalInput
                name="minimum"
                label="Minimum quantity"
                initial={selected?.minimum}
                allowZero
              />
              <button
                className="pm-primary"
                disabled={!materials?.data?.length}
              >
                Save minimum
              </button>
            </fieldset>
            <Failure error={form.error ?? materials?.error} />
          </form>
        </Dialog>
      )}
    </div>
  )
}

export function InventoryMap({ access, scope, revision }: WorkspaceProps) {
  const [materialId, setMaterial] = useState('')
  const [reference, setReference] = useState<Coordinates>()
  const [rank, setRank] = useState('distance')
  const [highlight, setHighlight] = useState('')
  const [notice, setNotice] = useState('')
  const materials = useQuery(access, '/materials', revision, {
    decode: decodeMaterials,
  })
  const data = useQuery<Nearby>(
    access,
    '/inventory/map' + query({ ...scope, materialId, rank, ...reference }),
    revision,
    { keepDataOnRefresh: true },
  )
  const unit = materials?.data?.find(({ id }) => id === materialId)?.baseUnit
  const pins = useMemo<MapPin[]>(
    () =>
      (data?.data?.items ?? []).map((r) => ({
        id: r.id,
        kind: r.kind,
        active: r.active,
        latitude: Number(r.latitude),
        longitude: Number(r.longitude),
        title:
          r.availableQuantity === null
            ? r.name
            : `${r.name} · ${r.availableQuantity} ${unit ?? ''} available`,
      })),
    [data?.data, unit],
  )
  const selectReference = useCallback((input: Coordinates) => {
    setReference({
      latitude: Number(input.latitude.toFixed(6)),
      longitude: Number(input.longitude.toFixed(6)),
    })
    setNotice('Reference location set.')
  }, [])
  const selectPin = useCallback((id: string) => {
    setHighlight(id)
    document
      .getElementById('inventory-location-' + id)
      ?.scrollIntoView({ block: 'nearest' })
  }, [])
  function locate() {
    if (!navigator.geolocation) {
      setNotice(
        'Device location is unavailable. Choose a point on the map or enter coordinates.',
      )
      return
    }
    setNotice('Waiting for device location permission…')
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => selectReference(coords),
      () =>
        setNotice(
          'Device location was unavailable or permission was declined.',
        ),
      { timeout: 12000, maximumAge: 0 },
    )
  }
  const locationList = (rows: NearbyLocation[]) => (
    <ul className="inv-map-list">
      {rows.map((r) => (
        <li
          id={'inventory-location-' + r.id}
          className={highlight === r.id ? 'inv-highlight' : undefined}
          key={r.id}
        >
          <button
            type="button"
            aria-pressed={highlight === r.id}
            onClick={() => setHighlight(r.id)}
          >
            {r.name}
          </button>
          <small>
            {r.project?.name ?? r.company.name}
            {r.availableQuantity !== null
              ? ` · ${r.availableQuantity} ${unit ?? ''} available`
              : ''}
          </small>
          {r.distanceKm !== null && (
            <small>{r.distanceKm.toFixed(1)} km straight-line</small>
          )}
          <a
            href={inventoryLink('stock', {
              ...scope,
              locationId: r.id,
              materialId,
            })}
          >
            View stock
          </a>
        </li>
      ))}
    </ul>
  )
  return (
    <section className="inv-panel">
      <h2>Locations and nearby stock</h2>
      <div className="inv-actions">
        <label>
          Material availability
          <select
            value={materialId}
            onChange={(event) => {
              setMaterial(event.target.value)
              setHighlight('')
            }}
          >
            <option value="">All authorized locations</option>
            {materials?.data
              ?.filter((r) => r.isActive)
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} · {r.baseUnit}
                </option>
              ))}
          </select>
        </label>
        <label>
          Rank by
          <select
            value={rank}
            onChange={(event) => setRank(event.target.value)}
          >
            <option value="distance">Straight-line distance</option>
            <option value="quantity">Available quantity</option>
          </select>
        </label>
        <button type="button" onClick={locate}>
          Use my device location
        </button>
        {reference && (
          <button
            type="button"
            onClick={() => {
              setReference(undefined)
              setNotice('Reference location cleared.')
            }}
          >
            Clear reference
          </button>
        )}
      </div>
      <p>
        Choose a reference point on the map, enter coordinates, or explicitly
        allow device location. Distances are straight-line estimates.
      </p>
      <form
        className="inv-grid-form"
        key={
          reference ? `${reference.latitude},${reference.longitude}` : 'empty'
        }
        onSubmit={(event) => {
          event.preventDefault()
          const fields = new FormData(event.currentTarget)
          selectReference({
            latitude: Number(fields.get('latitude')),
            longitude: Number(fields.get('longitude')),
          })
        }}
      >
        <label>
          Reference latitude
          <input
            type="number"
            name="latitude"
            min="-90"
            max="90"
            step="any"
            required
            defaultValue={reference?.latitude}
          />
        </label>
        <label>
          Reference longitude
          <input
            type="number"
            name="longitude"
            min="-180"
            max="180"
            step="any"
            required
            defaultValue={reference?.longitude}
          />
        </label>
        <div className="inv-form-action">
          <button>Set reference</button>
        </div>
      </form>
      {notice && <p role="status">{notice}</p>}
      <Failure error={data?.error ?? materials?.error} />
      <div className="inv-map-grid">
        <LocationMap
          points={pins}
          reference={reference}
          onSelect={selectReference}
          onPinSelect={selectPin}
          highlightedId={highlight}
        />
        <div>
          <h3>Mapped locations</h3>
          {!data ? (
            <Pending />
          ) : data.data?.items.length ? (
            locationList(data.data.items)
          ) : (
            <Empty>No matching locations with coordinates.</Empty>
          )}
          <h3>Locations without coordinates</h3>
          {data?.data?.missingCoordinates.length ? (
            locationList(data.data.missingCoordinates)
          ) : (
            <Empty>No matching locations without coordinates.</Empty>
          )}
        </div>
      </div>
    </section>
  )
}

export function InventoryMovements({
  access,
  scope,
  context,
  revision,
}: WorkspaceProps) {
  const batchId =
    new URLSearchParams(location.search).get('batchId') || undefined
  const [filters, setFilters] = useState<Record<string, string>>({})
  const [page, setPage] = useState(1)
  const result = useQuery<Page<Movement>>(
    access,
    '/inventory/movements' + query({ ...scope, ...filters, batchId, page }),
    revision,
    { keepDataOnRefresh: true },
  )
  return (
    <section className="inv-panel">
      <h2>{batchId ? 'Batch movement history' : 'Movement history'}</h2>
      <form
        className="inv-grid-form"
        onSubmit={(event) => {
          event.preventDefault()
          setFilters(
            Object.fromEntries(
              [...new FormData(event.currentTarget)].map(([name, item]) => [
                name,
                String(item),
              ]),
            ),
          )
          setPage(1)
        }}
      >
        <label>
          From (UTC)
          <input type="date" name="from" />
        </label>
        <label>
          Through (UTC)
          <input type="date" name="to" />
        </label>
        <Choices
          name="type"
          label="Movement type"
          values={[
            ['', 'All movement types'],
            ['RECEIPT', 'Receipt'],
            ['ISSUE', 'Issue'],
            ['ADJUSTMENT', 'Adjustment'],
            ['TRANSFER', 'Transfer'],
            ['DISPOSAL', 'Disposal'],
          ]}
        />
        <div className="inv-form-action">
          <button>Filter movements</button>
          {batchId && (
            <a href={inventoryLink('movements', scope)}>Clear batch filter</a>
          )}
        </div>
      </form>
      {!result && <Pending />}
      <Failure error={result?.error} />
      {result?.data && (
        <>
          <MovementTable movements={result.data.items} context={context} />
          <Pager {...result.data} onPage={setPage} />
        </>
      )}
    </section>
  )
}

export function InventoryInspections(props: WorkspaceProps) {
  const { access, scope, revision, context } = props
  const stockId =
    new URLSearchParams(location.search).get('stockId') || undefined
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [inspection, setInspection] = useState<Inspection>()
  const data = useQuery<Page<Inspection>>(
    access,
    '/inventory/inspections' + query({ ...scope, stockId, status, page }),
    revision,
    { keepDataOnRefresh: true },
  )
  return (
    <section className="inv-panel">
      <div className="inv-section-head">
        <h2>Physical counts and reconciliation</h2>
        <a href={inventoryLink('stock', scope)}>Open stock records</a>
      </div>
      <p>
        Record a count from a stock record. Review discrepancies here before
        applying condition-level adjustments.
      </p>
      <label>
        Review status
        <select
          value={status}
          onChange={(event) => {
            setStatus(event.target.value)
            setPage(1)
          }}
        >
          <option value="">All statuses</option>
          <option value="PENDING">Pending</option>
          <option value="REQUIRES_REVIEW">Requires review</option>
          <option value="COMPLETED">Completed</option>
        </select>
      </label>
      {stockId && (
        <a href={inventoryLink('inspections', scope)}>Clear stock filter</a>
      )}
      {!data && <Pending />}
      <Failure error={data?.error} />
      {data?.data &&
        (data.data.items.length ? (
          <>
            <Table
              label="Physical inventory counts"
              headings={[
                'Counted',
                'Stock record',
                'Recorded',
                'Observed',
                'Status',
                'Actions',
              ]}
            >
              {data.data.items.map((r) => (
                <tr key={r.id}>
                  <td>{displayTime(r.inspectedAt)}</td>
                  <th scope="row">
                    <a
                      href={inventoryLink('stock', {
                        ...scope,
                        stockId: r.inventoryStockId,
                      })}
                    >
                      {r.inventoryStockId.slice(0, 8)}
                    </a>
                  </th>
                  <td>{r.recordedQuantity ?? '—'}</td>
                  <td>{r.observedQuantity ?? '—'}</td>
                  <td>{r.resolution ?? r.status.replaceAll('_', ' ')}</td>
                  <td>
                    <button
                      type="button"
                      onClick={() => {
                        props.clearNotice()
                        setInspection(r)
                      }}
                    >
                      {context.locations.some((l) =>
                        l.capabilities.includes(permissions.review),
                      ) && r.status !== 'COMPLETED'
                        ? 'Open count'
                        : 'View details'}
                    </button>
                  </td>
                </tr>
              ))}
            </Table>
            <Pager {...data.data} onPage={setPage} />
          </>
        ) : (
          <Empty>No physical counts match these filters.</Empty>
        ))}
      {inspection && (
        <InspectionDetails
          {...props}
          inspection={inspection}
          close={() => setInspection(undefined)}
        />
      )}
    </section>
  )
}

function InspectionDetails({
  access,
  context,
  revision,
  change,
  inspection,
  close,
}: WorkspaceProps & { inspection: Inspection; close: () => void }) {
  const stock = useQuery<Stock>(
    access,
    '/inventory/stock/' + inspection.inventoryStockId,
    revision,
  )
  const location = context.locations.find(
    (site) => site.id === stock?.data?.location.id,
  )
  const canReview =
    inspection.status !== 'COMPLETED' &&
    !inspection.reconciliationPending &&
    !!inspection.observedConditions &&
    location?.canReview &&
    location?.capabilities.includes(permissions.review)
  const canApply =
    location?.canSettle && location.capabilities.includes(permissions.adjust)
  const form = useInventoryForm(access, (message, approvalId) => {
    change(message, approvalId)
    close()
  })
  return (
    <Dialog title="Physical inventory count" close={close} busy={form.busy}>
      <p>
        {stock?.data?.batch.material.name} · {stock?.data?.batch.batchCode} ·{' '}
        {stock?.data?.location.name}
      </p>
      <p>{inspection.conditionNotes || 'No condition notes were recorded.'}</p>
      <Failure error={stock?.error} />
      <Table
        label="Count by condition"
        headings={[
          'Condition',
          'Recorded quantity',
          'Observed quantity',
          'Difference',
        ]}
      >
        {(['usable', 'quarantined', 'damaged'] as const).map((condition) => {
          const field = `${condition}Quantity` as const
          const recorded = inspection.recordedConditions?.[field]
          const observed = inspection.observedConditions?.[field]
          return (
            <tr key={condition}>
              <th scope="row">{condition}</th>
              <td>{recorded ?? '—'}</td>
              <td>{observed ?? '—'}</td>
              <td>
                {recorded !== undefined && observed !== undefined
                  ? decimalDifference(observed, recorded)
                  : '—'}
              </td>
            </tr>
          )
        })}
      </Table>
      {inspection.reconciliationPending && (
        <p className="pm-feedback">
          Reconciliation is awaiting approval.
          {inspection.approvalRequestId && (
            <>
              {' '}
              <a href={approvalLink(inspection.approvalRequestId)}>
                View approval request
              </a>
            </>
          )}
        </p>
      )}
      {canReview && (
        <form
          onSubmit={(event) =>
            void form.submit(
              event,
              (data, requestKey) =>
                mutation(
                  access,
                  '/inventory/inspections/' + inspection.id + '/review',
                  'POST',
                  {
                    decision: value(data, 'decision'),
                    reason: value(data, 'reason'),
                    requestKey,
                  },
                ),
              'Inspection reviewed.',
              'Reconciliation',
            )
          }
        >
          <fieldset className="inv-grid-form" disabled={form.busy}>
            <Choices
              name="decision"
              label="Resolution"
              values={[
                ['DISMISS', 'Dismiss without adjustment'],
                ...(canApply
                  ? [
                      ['APPLY', 'Apply condition adjustments'] as [
                        string,
                        string,
                      ],
                    ]
                  : []),
              ]}
            />
            <label>
              Review reason
              <textarea name="reason" required maxLength={1000} />
            </label>
            <label className="inv-check inv-wide">
              <input type="checkbox" name="confirmed" required /> I reviewed
              this count and confirm the selected resolution.
            </label>
            <button className="pm-primary">Confirm resolution</button>
          </fieldset>
          <Failure error={form.error} />
        </form>
      )}
    </Dialog>
  )
}

export function InventoryReports({ access, scope, context }: WorkspaceProps) {
  const locations = eligibleLocations(context, scope)
  const [report, setReport] = useState('stock')
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const codes = new Set(locations.flatMap((r) => r.capabilities))
  const reports = [
    {
      id: 'stock',
      name: 'Inventory by material, batch and location',
      view: 'stock',
    },
    {
      id: 'availability',
      name: 'Stock availability by material and location',
      view: 'overview',
    },
    { id: 'expiration', name: 'Batch expiration', view: 'stock' },
    ...(codes.has(permissions.movements)
      ? [{ id: 'movements', name: 'Stock movement history', view: 'movements' }]
      : []),
    ...(codes.has(permissions.inspections)
      ? [
          {
            id: 'discrepancies',
            name: 'Physical count discrepancies',
            view: 'inspections',
          },
        ]
      : []),
  ]
  const selected = reports.find((row) => row.id === report)
  return (
    <section className="inv-panel">
      <h2>Inventory reports</h2>
      <form
        className="inv-grid-form"
        onSubmit={async (event) => {
          event.preventDefault()
          if (busy) return
          const fields = new FormData(event.currentTarget)
          setBusy(true)
          setError(undefined)
          setMessage('')
          try {
            const data = await api<{ csv: string }>(
              '/inventory/export' +
                query({
                  ...scope,
                  report,
                  locationId: value(fields, 'locationId'),
                  from: value(fields, 'from'),
                  to: value(fields, 'to'),
                  type: value(fields, 'type'),
                  expiration: value(fields, 'expiration'),
                }),
              access.session,
            )
            const url = URL.createObjectURL(
              new Blob([data.csv], { type: 'text/csv;charset=utf-8' }),
            )
            const link = document.createElement('a')
            link.href = url
            link.download = `rebuild-inventory-${report}.csv`
            link.click()
            setTimeout(() => URL.revokeObjectURL(url), 1000)
            setMessage('CSV report downloaded.')
          } catch (error) {
            if (error instanceof ApiError && error.status === 401)
              access.expire()
            setError(error)
          } finally {
            setBusy(false)
          }
        }}
      >
        <label>
          Report
          <select
            value={report}
            onChange={(event) => {
              setReport(event.target.value)
              setMessage('')
            }}
          >
            {reports.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
        <Choices
          name="locationId"
          label="Location"
          values={[
            ['', 'All selected locations'],
            ...locations.map((row): [string, string] => [row.id, row.name]),
          ]}
        />
        {report === 'movements' && (
          <>
            <label>
              From (UTC)
              <input name="from" type="date" />
            </label>
            <label>
              Through (UTC)
              <input name="to" type="date" />
            </label>
            <Choices
              name="type"
              label="Movement type"
              values={[
                ['', 'All movement types'],
                ['RECEIPT', 'Receipt'],
                ['ISSUE', 'Issue'],
                ['ADJUSTMENT', 'Adjustment'],
                ['TRANSFER', 'Transfer'],
                ['DISPOSAL', 'Disposal'],
              ]}
            />
          </>
        )}
        {report === 'expiration' && (
          <Choices
            name="expiration"
            label="Expiration window"
            values={[
              ['', 'All recorded expiry dates'],
              ['expired', 'Expired'],
              ['expiring', 'Expiring in 30 days'],
              ['current', 'Current'],
            ]}
          />
        )}
        <div className="inv-form-action">
          <button className="pm-primary" disabled={busy}>
            {busy ? 'Preparing…' : 'Download CSV'}
          </button>
          {selected && (
            <a
              href={inventoryLink(selected.view, {
                ...scope,
                expiration: report === 'expiration' ? 'expiring' : undefined,
              })}
            >
              View in inventory
            </a>
          )}
        </div>
      </form>
      {message && <p role="status">{message}</p>}
      <Failure error={error} />
    </section>
  )
}
