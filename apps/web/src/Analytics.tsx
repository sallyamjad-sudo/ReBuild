import { useState } from 'react'
import { anomalies, demoOrders, forecastMaterial, materials, money, number, projects, units } from './data'
import { Action, Alert, Badge, Card, DateRange, Field, Stat, Table, WorkflowSection } from './ui'
import { Bars, TrendChart } from './Charts'

type Scope = { project: string; material: string }

export function Analytics({ scope, setScope }: { scope: Scope; setScope: (scope: Scope) => void }) {
  const [filters, setFilters] = useState({ from: '2026-11-01', to: '2026-11-30' })
  const [invalid, setInvalid] = useState(false)
  const rows = [
    ['2026-11-03', 'Current inventory', 'Rebar', 58, 't', 'Stock ledger', projects[0]],
    ['2026-11-07', 'Assessments', 'Cement', 285, 'bags', 'Approved assessment', projects[1]],
    [
      demoOrders[0].date,
      'Procurement',
      demoOrders[0].material,
      demoOrders[0].quantity,
      'bags',
      'Sample issued purchase order',
      projects[1],
    ],
    ['2026-11-17', 'Inbound transfers', 'Rebar', 80, 't', 'Sample transfer record', projects[0]],
    ['2026-11-24', 'Recovery', 'Rebar', 16, 't', 'Sample recovery ticket', projects[0]],
  ].filter(
    ([date, , material, , , , project]) =>
      date >= filters.from &&
      date <= filters.to &&
      (!scope.project || scope.project === project) &&
      (!scope.material || scope.material === material),
  )
  const procurementSubtotal = rows
    .filter(([, category]) => category === 'Procurement')
    .reduce((sum, [, , , quantity]) => sum + Number(quantity) * demoOrders[0].unitRate, 0)
  const recovery = rows.filter(([, category]) => category === 'Recovery')
  const materialMix = materials.map((material, index) => {
    const volume = rows.filter((row) => row[2] === material).reduce((sum, row) => sum + Number(row[3]), 0)
    return { label: material, value: volume, display: volume + ' ' + units[index] }
  })
  return (
    <>
      <Card title="Reporting filters">
        <form
          className="module-form filter-form"
          onSubmit={(event) => {
            event.preventDefault()
            const data = new FormData(event.currentTarget)
            const from = String(data.get('from'))
            const to = String(data.get('to'))
            setInvalid(from > to)
            if (from <= to) {
              setFilters({ from, to })
              setScope({ project: String(data.get('project')), material: String(data.get('material')) })
            }
          }}
        >
          <DateRange />
          <label className="field">
            Project
            <select name="project" defaultValue={scope.project}>
              <option value="">All projects</option>
              {projects.map((project) => (
                <option key={project}>{project}</option>
              ))}
            </select>
          </label>
          <label className="field">
            Material
            <select name="material" defaultValue={scope.material}>
              <option value="">All materials</option>
              {materials.map((material) => (
                <option key={material}>{material}</option>
              ))}
            </select>
          </label>
          <Action submit>Apply filters</Action>
        </form>
        {invalid && (
          <Alert title="Check date range">The end date must fall on or after the start date.</Alert>
        )}
      </Card>
      <WorkflowSection
        id="reporting"
        title="Reporting & inventory"
        detail="Demand, stock, procurement, and evidence for the selected reporting range."
        initialOpen
      >
        <div className="stats-grid">
          {['Current inventory', 'Assessments', 'Procurement', 'Inbound transfers'].map((label, index) => (
            <Stat
              key={label}
              label={label}
              value={rows.filter((row) => row[1] === label).length}
              icon={['stock', 'analytics', 'procurement', 'optimization'][index]}
              note="Sample records in range"
            />
          ))}
        </div>
        <Card
          title="Sample procurement material subtotal"
          subtitle="Issued records in the selected period / ILS / freight excluded"
        >
          <div className="panel-body">{money(procurementSubtotal)}</div>
        </Card>
        <div className="grid two">
          <Card
            title="Material volume by category"
            subtitle="Bars show record counts because units differ by material."
          >
            <Bars
              rows={materialMix.map((item) => ({
                ...item,
                value: rows.filter((row) => row[2] === item.label).length,
              }))}
            />
          </Card>
          <Card
            title="Demand & requests"
            subtitle="Fixed six-month illustration, independent of reporting filters"
          >
            <TrendChart label="Demand and requests" />
          </Card>
          <Card title="Inventory & procurement" subtitle="Recorded events by activity">
            <Bars
              rows={['Current inventory', 'Procurement', 'Inbound transfers'].map((label) => ({
                label,
                value: rows.filter((row) => row[1] === label).length,
              }))}
            />
          </Card>
        </div>
        <Card
          title="Evidence register"
          subtitle={(scope.material || 'All materials') + ' · ' + filters.from + ' to ' + filters.to}
        >
          <Table
            columns={['Date', 'Activity', 'Material', 'Project', 'Quantity', 'Evidence']}
            rows={rows.map(([date, category, material, value, unit, evidence, project]) => [
              date,
              category,
              material,
              project,
              number(Number(value)) + ' ' + unit,
              <Badge>{String(evidence)}</Badge>,
            ])}
          />
        </Card>
      </WorkflowSection>
      <WorkflowSection
        id="sustainability"
        title="Recovery & sustainability"
        detail="Evidence, recovery, and measurement gaps."
      >
        <div className="stats-grid">
          <Stat
            label="Sample recovered material"
            value={recovery.length ? '16 t' : '—'}
            icon="leaf"
            note={<Badge>{recovery.length ? 'Sample evidence' : 'INSUFFICIENT_DATA'}</Badge>}
          />
          <Stat
            label="Recycling rate"
            value="—"
            icon="optimization"
            note={<Badge>INSUFFICIENT_DATA</Badge>}
          />
          <Stat label="Disposal diverted" value="—" icon="stock" note={<Badge>NOT_MEASURABLE</Badge>} />
          <Stat label="Avoided emissions" value="—" icon="leaf" note={<Badge>NOT_MEASURABLE</Badge>} />
        </div>
        <Card title="Recovery, recycling & disposal" subtitle="Evidence within the selected filters">
          <Table
            columns={['Measure', 'Observed', 'Evidence']}
            rows={[
              [
                'Recovery',
                recovery.length ? '16 t' : '—',
                <Badge>{recovery.length ? 'Sample ticket' : 'INSUFFICIENT_DATA'}</Badge>,
              ],
              ['Recycling', '—', <Badge>INSUFFICIENT_DATA</Badge>],
              ['Disposal', '—', <Badge>NOT_MEASURABLE</Badge>],
            ]}
          />
        </Card>
        <Alert title="Coverage gaps">
          Recycling and disposal records are incomplete. Avoided emissions require verified material factors
          and a comparable baseline.
        </Alert>
      </WorkflowSection>
    </>
  )
}

export function Predictive({ scope }: { scope: Scope }) {
  const [forecastFilters, setForecastFilters] = useState({
    weeks: 8,
    days: 30,
  })
  const [anomalyWeeks, setAnomalyWeeks] = useState(8)
  const filters = {
    ...forecastFilters,
    project: scope.project || projects[0],
    material: scope.material || materials[0],
  }
  const { sufficient, index, stock, forecast, depletion, shortage } = forecastMaterial(
    filters.project,
    filters.material,
    filters.weeks,
    filters.days,
  )
  const matches = (anomalyWeeks >= 8 ? anomalies : []).filter(
    ([, , project, material]) =>
      (!scope.project || project === scope.project) && (!scope.material || material === scope.material),
  )
  return (
    <>
      <WorkflowSection
        id="forecast"
        title="Demand forecast"
        detail="History and horizon controls are independent of reporting dates."
      >
        <Card title="Forecast inputs" subtitle={filters.project + ' / ' + filters.material}>
          <form
            className="module-form"
            onSubmit={(event) => {
              event.preventDefault()
              const values = new FormData(event.currentTarget)
              setForecastFilters({
                weeks: Number(values.get('weeks')),
                days: Number(values.get('days')),
              })
            }}
          >
            <div className="fields">
              <Field
                label="History (weeks)"
                name="weeks"
                type="number"
                min={1}
                max={52}
                value={filters.weeks}
              />
              <Field
                label="Forecast horizon (days)"
                name="days"
                type="number"
                min={1}
                max={365}
                value={filters.days}
              />
            </div>
            <Action submit>Apply filters</Action>
          </form>
        </Card>
        {sufficient ? (
          <>
            <div className="stats-grid">
              <Stat label="Forecast demand" value={number(forecast) + ' ' + units[index]} icon="predictive" />
              <Stat label="Available stock" value={number(stock) + ' ' + units[index]} icon="stock" />
              <Stat
                label="Estimated depletion"
                value={depletion > filters.days ? 'Beyond horizon' : 'In ' + depletion + ' days'}
                icon="clock"
              />
              <Stat
                label="Potential shortage"
                value={number(shortage) + ' ' + units[index]}
                icon="warning"
                tone="sand"
              />
            </div>
            <div className="grid two">
              <Card title="Demand and stock issue trends" subtitle="Illustrative historical trend">
                <TrendChart period="Last 3 months" />
              </Card>
              <Card title="Potential shortage" subtitle={filters.project + ' · ' + filters.material}>
                <Bars
                  rows={[
                    { label: 'Forecast demand', value: forecast },
                    { label: 'Available stock', value: stock },
                    { label: 'Potential shortage', value: shortage },
                  ]}
                />
                <div className="panel-body">
                  Reference history: {filters.weeks} weeks of sample demand and stock-issue observations.
                </div>
              </Card>
            </div>
          </>
        ) : (
          <Alert title="INSUFFICIENT_DATA">
            A forecast requires at least six weeks of usable sample history for the selected project and
            material.
          </Alert>
        )}
      </WorkflowSection>
      <WorkflowSection
        id="anomalies"
        title="Anomaly detection"
        detail="Review sample alerts and their severity."
      >
        <Card title="Reference window">
          <form
            className="module-form filter-form"
            onSubmit={(event) => {
              event.preventDefault()
              setAnomalyWeeks(Number(new FormData(event.currentTarget).get('weeks')))
            }}
          >
            <Field
              label="Anomaly history (weeks)"
              name="weeks"
              type="number"
              min={1}
              max={52}
              value={anomalyWeeks}
            />
            <Action submit>Apply anomaly history</Action>
          </form>
        </Card>
        <Card
          title="Anomalies"
          subtitle={(scope.project || 'All projects') + ' / ' + (scope.material || 'All materials')}
        >
          <Table
            columns={['Category', 'Severity', 'Project', 'Material', 'Evidence']}
            rows={matches.map(([category, severity, project, material, evidence]) => [
              category,
              <Badge>{severity}</Badge>,
              project,
              material,
              evidence,
            ])}
          />
        </Card>
        <Alert title="Evidence coverage">
          Alerts are sample observations compared with an eight-week reference.{' '}
          {matches.length
            ? 'Review the source evidence before acting.'
            : 'No matched observations are available for these filters.'}
        </Alert>
      </WorkflowSection>
    </>
  )
}
