import { useState, type ReactNode } from 'react'
import { approvalLink } from '../Approvals/approval-outcome'
import { query } from '../Projects/api'
import { Dialog, Empty, Failure, Pager, Pending } from '../Projects/components'
import { useQuery } from '../Projects/project-hooks'
import {
  activeBatches,
  decodeBatches,
  decodeCategories,
  decodeMaterials,
} from './inventory-options'
import {
  displayDate,
  displayTime,
  eligibleLocations,
  inventoryLink,
  mutation,
  permissions,
  useInventoryForm,
  value,
  type Material,
  type Recommendation,
  type Stock,
  type StockPage,
  type WorkspaceProps,
} from './inventory-api'

export function Table({
  headings,
  children,
  label,
}: {
  headings: string[]
  children: ReactNode
  label: string
}) {
  return (
    <div
      className="inv-table-scroll"
      tabIndex={0}
      role="region"
      aria-label={label}
    >
      <table className="inv-table">
        <thead>
          <tr>
            {headings.map((name) => (
              <th scope="col" key={name}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

export function Choices({
  name,
  values,
  label,
  initial,
}: {
  name: string
  values: [string, string][]
  label: string
  initial?: string
}) {
  return (
    <label>
      {label}
      <select
        key={values.some(([id]) => id === initial) ? initial : undefined}
        name={name}
        defaultValue={initial}
      >
        {values.map(([id, text]) => (
          <option key={id} value={id}>
            {text}
          </option>
        ))}
      </select>
    </label>
  )
}

export function DecimalInput({
  name,
  label,
  initial,
  allowZero = false,
}: {
  name: string
  label: string
  initial?: string
  allowZero?: boolean
}) {
  return (
    <label>
      {label}
      <input
        name={name}
        type="text"
        inputMode="decimal"
        pattern="[0-9]{1,15}(\.[0-9]{1,3})?"
        defaultValue={initial}
        placeholder={allowZero ? '0.000' : '1.000'}
        required
        aria-describedby="inv-decimal-hint"
      />
    </label>
  )
}

export function InventoryStock(props: WorkspaceProps) {
  const { access, scope, context, revision } = props
  const params = new URLSearchParams(location.search)
  const [filters, setFilters] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      [
        'batchId',
        'locationId',
        'materialId',
        'q',
        'categoryId',
        'condition',
        'expiration',
        'status',
        'availability',
        'sort',
        'direction',
      ].flatMap((key) => {
        const item = params.get(key)
        return item ? [[key, item]] : []
      }),
    ),
  )
  const [stockId, setStockId] = useState(params.get('stockId') || '')
  const [opening, setOpening] = useState(false)
  const [page, setPage] = useState(1)
  const rows = useQuery<StockPage>(
    access,
    '/inventory/stock' + query({ ...scope, ...filters, page }),
    revision,
    { keepDataOnRefresh: true },
  )
  const materials = useQuery(access, '/materials', revision, {
    keepDataOnRefresh: true,
    decode: decodeMaterials,
  })
  const categories = useQuery(access, '/material-categories', revision, {
    keepDataOnRefresh: true,
    decode: decodeCategories,
  })
  const locations = eligibleLocations(context, scope)
  const canRegister = locations.some(
    (row) => row.active && row.capabilities.includes(permissions.register),
  )
  return (
    <div className="inv-stack">
      <section className="inv-panel">
        <div className="inv-section-head">
          <h2>Stock records</h2>
          {canRegister && (
            <button
              className="pm-primary"
              type="button"
              onClick={() => setOpening(true)}
            >
              Register or receive stock
            </button>
          )}
        </div>
        <form
          className="inv-grid-form"
          onSubmit={(event) => {
            event.preventDefault()
            const next = new FormData(event.currentTarget)
            setFilters(
              Object.fromEntries(
                [...next].map(([key, field]) => [key, String(field).trim()]),
              ),
            )
            setPage(1)
          }}
        >
          <label className="inv-wide">
            Search stock
            <input
              name="q"
              defaultValue={filters.q}
              type="search"
              placeholder="Material, batch, category, company, project, site or warehouse"
              maxLength={160}
            />
          </label>
          <Choices
            name="materialId"
            label="Material"
            initial={filters.materialId}
            values={[
              ['', 'All materials'],
              ...(materials?.data ?? []).map((r): [string, string] => [
                r.id,
                r.name,
              ]),
            ]}
          />
          <Choices
            name="locationId"
            label="Location"
            initial={filters.locationId}
            values={[
              ['', 'All locations'],
              ...locations.map((r): [string, string] => [r.id, r.name]),
            ]}
          />
          <Choices
            name="categoryId"
            label="Category"
            initial={filters.categoryId}
            values={[
              ['', 'All categories'],
              ...(categories?.data ?? []).map((r): [string, string] => [
                r.id,
                r.name,
              ]),
            ]}
          />
          <Choices
            name="condition"
            label="Condition"
            initial={filters.condition}
            values={[
              ['', 'All conditions'],
              ['usable', 'Usable'],
              ['quarantined', 'Quarantined'],
              ['damaged', 'Damaged'],
            ]}
          />
          <Choices
            name="availability"
            label="Availability"
            initial={filters.availability}
            values={[
              ['', 'All balances'],
              ['available', 'Available'],
              ['unavailable', 'Unavailable'],
              ['inconsistent', 'Inconsistent'],
            ]}
          />
          <Choices
            name="expiration"
            label="Expiration"
            initial={filters.expiration}
            values={[
              ['', 'All dates'],
              ['expiring', 'Expiring in 30 days'],
              ['expired', 'Expired'],
              ['current', 'Current'],
              ['none', 'No expiry date'],
            ]}
          />
          <Choices
            name="status"
            label="Status"
            initial={filters.status}
            values={[
              ['', 'Active and inactive'],
              ['active', 'Active'],
              ['inactive', 'Inactive'],
            ]}
          />
          <Choices
            name="sort"
            label="Sort by"
            initial={filters.sort}
            values={[
              ['updated', 'Last updated'],
              ['name', 'Material name'],
              ['quantity', 'Usable quantity'],
              ['expiry', 'Expiry date'],
            ]}
          />
          <Choices
            name="direction"
            label="Sort direction"
            initial={filters.direction}
            values={[
              ['', 'Default'],
              ['asc', 'Ascending'],
              ['desc', 'Descending'],
            ]}
          />
          <div className="inv-form-action">
            <button className="pm-primary">Apply filters</button>
            {filters.batchId && (
              <button
                type="button"
                onClick={() => {
                  setFilters({ ...filters, batchId: '' })
                  setPage(1)
                }}
              >
                Clear batch filter
              </button>
            )}
          </div>
        </form>
        <Failure error={rows?.error ?? materials?.error ?? categories?.error} />
        {!rows && <Pending />}
        {rows?.data &&
          (rows.data.items.length ? (
            <>
              <Table
                label="Inventory stock records"
                headings={[
                  'Material / batch',
                  'Location',
                  'State',
                  'Physical',
                  'Usable',
                  'Allocated',
                  'Reserved',
                  'Free',
                  'Available',
                ]}
              >
                {rows.data.items.map((r) => (
                  <tr key={r.id}>
                    <th scope="row">
                      <button
                        type="button"
                        className="inv-text-button"
                        onClick={() => setStockId(r.id)}
                      >
                        {r.batch.material.name}
                      </button>
                      <small>
                        {r.batch.batchCode} · {r.batch.material.baseUnit}
                      </small>
                    </th>
                    <td>
                      {r.location.name}
                      <small>{r.location.company.name}</small>
                    </td>
                    <td>
                      {r.issues.length
                        ? 'Inconsistent'
                        : !r.active
                          ? 'Inactive'
                          : r.expiration === 'expired'
                            ? 'Expired'
                            : 'Active'}
                    </td>
                    <td>{r.physicalQuantity}</td>
                    <td>{r.usableQuantity}</td>
                    <td>{r.allocatedQuantity}</td>
                    <td>{r.reservedQuantity}</td>
                    <td>{r.freeQuantity}</td>
                    <td>{r.availableQuantity}</td>
                  </tr>
                ))}
              </Table>
              <Pager {...rows.data} onPage={setPage} />
            </>
          ) : (
            <Empty>No stock records match these filters.</Empty>
          ))}
      </section>
      <Recommendations {...props} materials={materials?.data ?? []} />
      {stockId && (
        <StockDetails {...props} id={stockId} close={() => setStockId('')} />
      )}
      {opening && <OpeningStock {...props} close={() => setOpening(false)} />}
    </div>
  )
}

function StockDetails(
  props: WorkspaceProps & { id: string; close: () => void },
) {
  const { access, revision, context, id, close, change } = props
  const result = useQuery<Stock>(access, '/inventory/stock/' + id, revision, {
    keepDataOnRefresh: true,
  })
  const [mode, setMode] = useState('')
  const form = useInventoryForm(access, (message, approvalId) => {
    change(message, approvalId)
    setMode('')
  })
  const stock = result?.data
  const capabilities =
    context.locations.find((local) => local.id === stock?.location.id)
      ?.capabilities ?? []
  function openMode(next: string) {
    props.clearNotice()
    setMode(next)
  }
  return (
    <Dialog
      title={stock ? stock.batch.material.name : 'Stock details'}
      close={close}
      busy={form.busy}
    >
      <Failure error={result?.error} />
      {!result && <Pending />}
      {stock && (
        <>
          <p>
            {stock.batch.batchCode} · {stock.location.name} ·{' '}
            {stock.batch.material.baseUnit}
          </p>
          <p className="inv-muted">
            Received {displayDate(stock.batch.receivedAt)} · Manufactured{' '}
            {displayDate(stock.batch.manufacturedAt)} · Expires{' '}
            {displayDate(stock.batch.expiresAt)}
          </p>
          <p className="inv-muted">
            Last stock update {displayTime(stock.updatedAt)}
          </p>
          <dl className="inv-balances">
            {(
              [
                ['Physical on hand', 'physicalQuantity'],
                ['Usable', 'usableQuantity'],
                ['Quarantined', 'quarantinedQuantity'],
                ['Damaged', 'damagedQuantity'],
                ['Allocated', 'allocatedQuantity'],
                ['Reserved (all active)', 'reservedQuantity'],
                ['Reserved outside allocations', 'reservedWithoutAllocation'],
                ['Free before eligibility checks', 'freeQuantity'],
                ['Available', 'availableQuantity'],
              ] as const
            ).map(([label, field]) => (
              <div key={field}>
                <dt>{label}</dt>
                <dd>{stock[field]}</dd>
              </div>
            ))}
          </dl>
          {stock.issues.length > 0 && (
            <ul className="inv-issues">
              {stock.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
          {stock.allocationBalances.length > 0 && (
            <Table
              label="Allocation balances"
              headings={[
                'Allocated',
                'Reserved against allocation',
                'Remaining',
              ]}
            >
              {stock.allocationBalances.map((r, index) => (
                <tr key={index}>
                  <td>{r.allocatedQuantity}</td>
                  <td>{r.reservedQuantity}</td>
                  <td>{r.remainingQuantity}</td>
                </tr>
              ))}
            </Table>
          )}
          {!!stock.pendingAdjustments?.length && (
            <div>
              <h3>Your pending adjustments</h3>
              <ul>
                {stock.pendingAdjustments.map(({ approvalRequestId, approvalRequest }) => (
                  <li key={approvalRequestId}>
                    <a href={approvalLink(approvalRequestId)}>
                      Adjustment requested {displayTime(approvalRequest.requestedAt)}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="inv-actions">
            {stock.active && capabilities.includes(permissions.move) && (
              <>
                <button type="button" onClick={() => openMode('RECEIPT')}>
                  Receive
                </button>
                {stock.expiration !== 'expired' &&
                  stock.availableQuantity !== '0' &&
                  stock.allocatedQuantity === '0' &&
                  stock.reservedQuantity === '0' && (
                    <button type="button" onClick={() => openMode('ISSUE')}>
                      Issue
                    </button>
                  )}
              </>
            )}
            {stock.active && capabilities.includes(permissions.adjust) && (
              <button type="button" onClick={() => openMode('ADJUSTMENT')}>
                Adjust
              </button>
            )}
            {stock.location.active &&
              capabilities.includes(permissions.count) && (
                <button type="button" onClick={() => openMode('COUNT')}>
                  Record count
                </button>
              )}
            {capabilities.includes(permissions.inspections) && (
              <a
                href={inventoryLink('inspections', {
                  ...props.scope,
                  stockId: id,
                })}
              >
                Inspection history
              </a>
            )}
            {capabilities.includes(permissions.movements) && (
              <a
                href={inventoryLink('movements', {
                  ...props.scope,
                  batchId: stock.batch.id,
                })}
              >
                Batch movements
              </a>
            )}
          </div>
          {mode && (
            <form
              key={mode}
              onSubmit={(event) =>
                void form.submit(
                  event,
                  (data, requestKey) => {
                    if (mode === 'COUNT')
                      return mutation(
                        access,
                        '/inventory/inspections',
                        'POST',
                        {
                          stockId: id,
                          requestKey,
                          conditionNotes: value(data, 'reason'),
                          observed: {
                            usableQuantity: value(data, 'usableQuantity'),
                            quarantinedQuantity: value(
                              data,
                              'quarantinedQuantity',
                            ),
                            damagedQuantity: value(data, 'damagedQuantity'),
                          },
                        },
                      )
                    return mutation(access, '/stock-movements', 'POST', {
                      inventoryStockId: id,
                      requestKey,
                      movementType: mode,
                      quantity: value(data, 'quantity'),
                      reason: value(data, 'reason') || undefined,
                      condition: value(data, 'condition') || undefined,
                      direction: value(data, 'direction') || undefined,
                    })
                  },
                  mode === 'COUNT'
                    ? 'Physical count recorded.'
                    : 'Movement recorded and balances refreshed.',
                  mode === 'ADJUSTMENT' ? 'Adjustment' : undefined,
                )
              }
            >
              <fieldset className="inv-grid-form" disabled={form.busy}>
                <legend>
                  {mode === 'COUNT'
                    ? 'Physical count'
                    : mode === 'ISSUE'
                      ? 'Issue usable stock'
                      : mode === 'RECEIPT'
                        ? 'Receive stock'
                        : 'Adjust stock'}
                </legend>
                <small className="inv-wide" id="inv-decimal-hint">
                  Enter up to three decimal places in{' '}
                  {stock.batch.material.baseUnit}.
                </small>
                {mode === 'COUNT' ? (
                  <>
                    <DecimalInput
                      allowZero
                      name="usableQuantity"
                      label="Observed usable"
                    />
                    <DecimalInput
                      allowZero
                      name="quarantinedQuantity"
                      label="Observed quarantined"
                    />
                    <DecimalInput
                      allowZero
                      name="damagedQuantity"
                      label="Observed damaged"
                    />
                  </>
                ) : (
                  <DecimalInput name="quantity" label="Quantity" />
                )}
                {(mode === 'RECEIPT' || mode === 'ADJUSTMENT') && (
                  <Choices
                    name="condition"
                    label="Condition"
                    values={[
                      ...(stock.expiration === 'expired' && mode === 'RECEIPT'
                        ? []
                        : [['usable', 'Usable'] as [string, string]]),
                      ['quarantined', 'Quarantined'],
                      ['damaged', 'Damaged'],
                    ]}
                  />
                )}
                {mode === 'ADJUSTMENT' && (
                  <Choices
                    name="direction"
                    label="Direction"
                    values={[
                      ['increase', 'Increase'],
                      ['decrease', 'Decrease'],
                    ]}
                  />
                )}
                <label className="inv-wide">
                  {mode === 'COUNT' ? 'Condition notes' : 'Reason'}
                  <textarea
                    name="reason"
                    maxLength={mode === 'COUNT' ? 2000 : 1000}
                    required={mode === 'ADJUSTMENT'}
                  />
                </label>
                {mode !== 'COUNT' && (
                  <label className="inv-check inv-wide">
                    <input type="checkbox" name="confirmed" required /> I
                    confirm this movement and quantity.
                  </label>
                )}
                <button className="pm-primary">
                  {form.busy
                    ? 'Saving…'
                    : mode === 'COUNT'
                      ? 'Save count'
                      : 'Record movement'}
                </button>
              </fieldset>
              <Failure error={form.error} />
            </form>
          )}
        </>
      )}
    </Dialog>
  )
}

function OpeningStock({
  access,
  context,
  scope,
  revision,
  change,
  close,
}: WorkspaceProps & { close: () => void }) {
  const locations = eligibleLocations(context, scope).filter(
    (r) => r.active && r.capabilities.includes(permissions.register),
  )
  const [locationId, setLocation] = useState(locations[0]?.id ?? '')
  const [opening, setOpening] = useState(false)
  const [batchRefresh, setBatchRefresh] = useState(0)
  const selected = locations.find((row) => row.id === locationId)
  const canReadBatches = context.companyCapabilities.some(
    (row) =>
      row.companyId === selected?.company.id &&
      row.code === permissions.batchRead,
  )
  const batches = useQuery(
    access,
    canReadBatches
      ? '/material-batches' + query({ companyId: selected?.company.id })
      : undefined,
    revision + batchRefresh,
    { decode: decodeBatches },
  )
  const batchOptions = activeBatches(batches?.data ?? [])
  const canSubmit = !!selected && (!canReadBatches || batchOptions.length > 0)
  const form = useInventoryForm(access, (message) => {
    change(message)
    close()
  })
  return (
    <Dialog
      title="Register stock or record an opening balance"
      close={close}
      busy={form.busy}
    >
      <form
        onSubmit={(event) => {
          if (!canSubmit) {
            event.preventDefault()
            return
          }
          void form.submit(
            event,
            (data, requestKey) => {
              const batchId = value(data, 'batchId')
              return opening
                ? mutation(access, '/stock-movements', 'POST', {
                    batchId,
                    locationId,
                    requestKey,
                    movementType: 'RECEIPT',
                    quantity: value(data, 'quantity'),
                    condition: value(data, 'condition'),
                  })
                : mutation(access, '/inventory-stock', 'POST', {
                    batchId,
                    locationId,
                    requestKey,
                  })
            },
            opening
              ? 'Opening balance recorded as a receipt.'
              : 'Zero-balance stock record registered.',
          )
        }}
      >
        <fieldset className="inv-grid-form" disabled={form.busy}>
          <label>
            Location
            <select
              value={locationId}
              onChange={(event) => {
                setLocation(event.target.value)
                setOpening(false)
              }}
            >
              {locations.map((local) => (
                <option key={local.id} value={local.id}>
                  {local.name} · {local.company.name}
                </option>
              ))}
            </select>
          </label>
          {canReadBatches ? (
            <label>
              Batch
              <select
                key={locationId}
                name="batchId"
                required
                defaultValue=""
                disabled={!batchOptions.length}
              >
                <option value="" disabled>
                  Select an active batch
                </option>
                {batchOptions.map((batch) => (
                  <option key={batch.id} value={batch.id}>
                    {batch.material.name} · {batch.batchCode} ·{' '}
                    {batch.material.baseUnit}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label>
              Authorized batch ID
              <input name="batchId" required placeholder="Batch UUID" />
            </label>
          )}
          {selected?.capabilities.includes(permissions.move) && (
            <label className="inv-check inv-wide">
              <input
                type="checkbox"
                name="opening"
                checked={opening}
                onChange={(event) => setOpening(event.target.checked)}
              />{' '}
              Record an opening receipt
            </label>
          )}
          {opening && (
            <>
              <DecimalInput name="quantity" label="Opening quantity" />
              <Choices
                name="condition"
                label="Condition"
                values={[
                  ['usable', 'Usable'],
                  ['quarantined', 'Quarantined'],
                  ['damaged', 'Damaged'],
                ]}
              />
              <label className="inv-check inv-wide">
                <input type="checkbox" required /> I confirm the opening
                quantity and condition.
              </label>
            </>
          )}
          <button className="pm-primary" disabled={!canSubmit}>
            {form.busy ? 'Saving…' : 'Register stock'}
          </button>
        </fieldset>
        {canReadBatches && !batches && <Pending>Loading batches…</Pending>}
        {batches?.data && !batchOptions.length && (
          <Empty>No active batches are available for this company.</Empty>
        )}
        <Failure
          error={batches?.error}
          retry={() => setBatchRefresh((previous) => previous + 1)}
        />
        <Failure error={form.error} />
      </form>
    </Dialog>
  )
}

function Recommendations({
  access,
  scope,
  revision,
  materials,
}: WorkspaceProps & { materials: Material[] }) {
  const [filters, setFilters] = useState<Record<string, string>>()
  const result = useQuery<Recommendation>(
    access,
    filters
      ? '/inventory/recommendations' + query({ ...scope, ...filters })
      : undefined,
    revision,
  )
  return (
    <section className="inv-panel">
      <h2>Batch recommendations</h2>
      <form
        className="inv-grid-form"
        onSubmit={(event) => {
          event.preventDefault()
          setFilters(
            Object.fromEntries(
              [...new FormData(event.currentTarget)].map(([key, val]) => [
                key,
                String(val),
              ]),
            ),
          )
        }}
      >
        <label>
          Material
          <select name="materialId" defaultValue="" required>
            <option value="" disabled>
              Choose a material
            </option>
            {materials
              .filter(
                (material) => material.isActive && material.category.isActive,
              )
              .map((material) => (
                <option key={material.id} value={material.id}>
                  {material.name} · {material.baseUnit}
                </option>
              ))}
          </select>
        </label>
        <Choices
          name="strategy"
          label="Selection rule"
          values={[
            ['FIFO', 'FIFO · Earliest receipt'],
            ['FEFO', 'FEFO · Earliest expiry'],
          ]}
        />
        <DecimalInput name="quantity" label="Required quantity" />
        <div className="inv-form-action">
          <button className="pm-primary">Find batches</button>
        </div>
      </form>
      <Failure error={result?.error} />
      {filters && !result && <Pending />}
      {result?.data && (
        <>
          <p role="status">
            {result.data.covered
              ? 'Eligible stock covers the required quantity.'
              : `Short by ${result.data.remainingQuantity} ${materials.find(({ id }) => id === filters?.materialId)?.baseUnit ?? ''}.`}
          </p>
          {result.data.items.length ? (
            <Table
              label="Recommended batches"
              headings={[
                'Batch',
                'Location',
                'Ranking date',
                'Available',
                'Suggested quantity',
                'Reason',
              ]}
            >
              {result.data.items.map((row) => (
                <tr key={row.stockId}>
                  <th scope="row">
                    <a
                      href={inventoryLink('stock', {
                        ...scope,
                        stockId: row.stockId,
                      })}
                    >
                      {row.batch.batchCode}
                    </a>
                  </th>
                  <td>{row.location.name}</td>
                  <td>{displayDate(row.rankingDate)}</td>
                  <td>{row.availableQuantity}</td>
                  <td>{row.suggestedQuantity}</td>
                  <td>{row.explanation}</td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty>No eligible batches were found.</Empty>
          )}
        </>
      )}
    </section>
  )
}
