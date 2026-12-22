import { Bars } from './Bars'
import type {
  Assessment,
  Run,
  Area,
  SupplierComparison,
  Forecast,
  Simulation,
} from './contracts'
import { label } from './contracts'
function record(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
function text(v: unknown) {
  if (v === null || v === undefined) return 'Unavailable'
  if (v === 'INSUFFICIENT_DATA') return 'Insufficient data'
  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
  return String(v)
}
function chart(values: unknown[]) {
  const rows = values.filter(record)
  if (
    !rows.length ||
    !rows.every(
      (r) =>
        typeof r.unit === 'string' &&
        typeof r.name === 'string' &&
        typeof r.value === 'string' &&
        /^-?\d+(\.\d+)?$/.test(r.value) &&
        Number.isFinite(Number(r.value)),
    )
  )
    return null
  return [...new Set(rows.map((r) => r.unit))].map((unit) => (
    <Bars
      key={String(unit)}
      rows={rows
        .filter((r) => r.unit === unit)
        .map((r, i) => ({
          label:
            i +
            1 +
            '. ' +
            r.name +
            (record(r.dimensions)
              ? ' ' + Object.values(r.dimensions).join(' ')
              : ''),
          value: Number(r.value),
          display: r.value + ' ' + unit,
        }))}
    />
  ))
}
export function Evidence({ value }: { value: unknown }) {
  if (Array.isArray(value))
    return value.length ? (
      <>
        {chart(value)}
        {value.map((v, i) => (
          <div className="ev-row" key={i}>
            <Evidence value={v} />
          </div>
        ))}
      </>
    ) : (
      <span>No records</span>
    )
  if (!record(value)) return <span>{text(value)}</span>
  const pairs = Object.entries(value).filter(
    ([k]) =>
      !/(password|secret|token|email|phone|latitude|longitude|routeGeometry|private|base64|rawPayload)/i.test(
        k,
      ),
  )
  return pairs.length ? (
    <dl>
      {pairs.map(([key, v]) => (
        <div key={key}>
          <dt>{label(key)}</dt>
          <dd>
            <Evidence value={v} />
          </dd>
        </div>
      ))}
    </dl>
  ) : (
    <span>No records</span>
  )
}
export function Results({ area, value }: { area: Area; value: unknown }) {
  if (
    (area === 'assessments' || area === 'material-demand') &&
    record(value) &&
    'availableQuantity' in value
  ) {
    const a = value as unknown as Assessment
    return (
      <>
        <p>
          Location {a.locationId} · {a.assessmentDate}
        </p>
        <div className="planning-stats">
          {(
            [
              'availableQuantity',
              'projectedDemand',
              'safetyStock',
              'surplusQuantity',
              'shortageQuantity',
            ] as const
          ).map((k) => (
            <div key={k}>
              <small>{label(k)}</small>
              <strong>{text(a[k])}</strong>
            </div>
          ))}
        </div>
        <p>Material {a.materialId} · quantities in the catalog base unit</p>
      </>
    )
  }
  if (
    area === 'suppliers' &&
    record(value) &&
    Array.isArray(value.candidates) &&
    Array.isArray(value.ranking)
  ) {
    const r = value as unknown as SupplierComparison
    return (
      <>
        <h3>
          Comparable quotes / {r.requiredQuantity} {r.material.baseUnit}
        </h3>
        {!r.ranking.length && (
          <p>Insufficient evidence for a cost comparison</p>
        )}
        <div className="planning-stats">
          {r.candidates.map((c) => {
            const offer = r.ranking.find((q) => q.supplierId === c.id)
            return (
              <div key={c.id}>
                <small>{c.name}</small>
                <strong>
                  {offer ? offer.total + ' ' + r.currencyCode : 'Unavailable'}
                </strong>
                {c.evidenceCount} quotations / {text(c.coverage)}
              </div>
            )
          })}
        </div>
        <details>
          <summary>Quotes and eligibility</summary>
          <Evidence value={value} />
        </details>
      </>
    )
  }
  if (
    area === 'what-if' &&
    record(value) &&
    record(value.baseline) &&
    Array.isArray(value.scenarios)
  ) {
    const r = value as unknown as Simulation
    return (
      <>
        <h3>Simulation only / no reservations or orders</h3>
        <p>Baseline: {r.baseline.recommendedCategory ?? 'No recommendation'}</p>
        {r.scenarios.map((s, i) => (
          <div className="ev-row" key={i}>
            <strong>{s.name}</strong>
            <p>{s.result.recommendedCategory ?? 'No recommendation'}</p>
            <p>
              Change in comparable cost:{' '}
              {s.comparison.cost.comparable
                ? s.comparison.cost.absolute + ' ' + r.baseline.currencyCode
                : text(s.comparison.cost.reason)}
            </p>
            <Evidence value={s.comparison} />
          </div>
        ))}
        <details>
          <summary>Baseline and scenario evidence</summary>
          <Evidence value={value} />
        </details>
      </>
    )
  }
  if (
    area === 'predictive' &&
    record(value) &&
    Array.isArray(value.materials)
  ) {
    const r = value as unknown as Forecast
    return (
      <>
        <h3>Statistical outlook</h3>
        {!r.materials.length && <p>Insufficient data</p>}
        {r.materials.map((m) => (
          <div className="ev-row" key={m.material.id}>
            <strong>
              {m.material.name} / {m.material.baseUnit}
            </strong>
            <p>Available now: {text(m.currentAvailableQuantity)}</p>
            <p>Demand estimate: {text(m.demand.quantity ?? m.demand.status)}</p>
            <p>
              Consumption estimate:{' '}
              {text(m.consumption.quantity ?? m.consumption.status)}
            </p>
          </div>
        ))}
        <details>
          <summary>History and backtesting</summary>
          <Evidence value={value} />
        </details>
      </>
    )
  }
  if (area === 'optimization' && record(value) && Array.isArray(value.plans)) {
    const r = value as unknown as Run
    return (
      <>
        <h3>Recommendation · {r.recommendedCategory ?? 'Unavailable'}</h3>
        <p>
          Run {r.runId} · Snapshot only. Confirmation rechecks current
          availability.
        </p>
        <div className="planning-scroll">
          <table>
            <thead>
              <tr>
                {[
                  'Option',
                  'Transfer',
                  'Purchase',
                  'Remaining',
                  'Cost',
                  'Distance / arrival',
                ].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {r.plans.map((p, i) => (
                <tr key={i}>
                  <td>{p.category}</td>
                  <td>{p.transferQuantity}</td>
                  <td>{p.purchaseQuantity}</td>
                  <td>{p.remaining}</td>
                  <td>
                    {p.totalCost} {r.currencyCode}
                  </td>
                  <td>
                    {p.shipments?.map((s) => (
                      <p key={s.sourceId}>
                        {s.quantity} / {s.trips} trips /{' '}
                        {s.route?.distanceMeters != null
                          ? s.route.distanceMeters + ' m'
                          : 'Distance unavailable'}{' '}
                        / {s.arrival}
                      </p>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <details>
          <summary>Routes, quantities and evidence</summary>
          <Evidence value={value} />
        </details>
      </>
    )
  }
  return (
    <>
      {area === 'what-if' && <h3>Simulation · no reservations or orders</h3>}
      {area === 'predictive' && <h3>Statistical outlook</h3>}
      <Evidence value={value} />
    </>
  )
}
