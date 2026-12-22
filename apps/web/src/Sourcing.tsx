import { workspacePath } from './workspaceRoutes'
import { useState } from 'react'
import {
  currencies,
  demoCurrency,
  demoSupplierFactor,
  demoUnitPrices,
  materials,
  money,
  projects,
  supplierNames,
  transferSource,
  units,
} from './data'
import { Action, Alert, Badge, Card, Empty, Field, Header, Stat, Table, Tabs } from './ui'
import { Bars } from './Charts'
import { supplierReference, transferMaterials } from './assets/photography'

export type SourcingInputs = {
  quantity: number
  deadline: string
  price: number
  ready: string
  capacity: number
  exclude: string
  transport: number
}
const baseline: SourcingInputs = {
  quantity: 120,
  deadline: '2026-12-21',
  price: demoUnitPrices.Rebar,
  ready: '2026-12-10',
  capacity: 28,
  exclude: 'None',
  transport: 0,
}

function readInputs(form: HTMLFormElement): SourcingInputs {
  const data = new FormData(form)
  return {
    quantity: Number(data.get('quantity')),
    deadline: String(data.get('deadline')),
    price: Number(data.get('price')),
    ready: String(data.get('ready')),
    capacity: Number(data.get('capacity')),
    exclude: String(data.get('exclude')),
    transport: Number(data.get('transport')),
  }
}

function calculate(inputs: SourcingInputs, useTransfer = true) {
  const transfer =
    useTransfer && inputs.exclude !== 'Site transfer' ? Math.min(inputs.quantity, inputs.capacity) : 0
  const backup = inputs.exclude === 'Primary supplier'
  const ready = backup ? '2026-12-14' : inputs.ready
  const purchase =
    inputs.exclude !== 'Supplier purchase' && ready <= inputs.deadline ? inputs.quantity - transfer : 0
  const transport = transfer * inputs.transport
  const material = purchase * inputs.price * (backup ? demoSupplierFactor[1] : 1)
  const handling = transfer * 12
  return {
    transfer,
    purchase,
    transport,
    material,
    handling,
    backup,
    quantity: transfer + purchase,
    total: transport + material + handling,
  }
}

export function Optimization({
  part,
  shortage,
  project,
  material,
  deadline,
  onBaseline,
}: {
  part?: string
  shortage: number
  project: string
  material: string
  deadline: string
  onBaseline: (inputs: SourcingInputs, unit: string, label: string) => void
}) {
  const [run, setRun] = useState({
    request: 'REQ-308 · Rebar',
    currency: demoCurrency,
    deadline: baseline.deadline,
    contextKey: '',
    context: undefined as { quantity: number; project: string; material: string } | undefined,
  })
  const [tab, setTab] = useState('Summary')
  const [selected, setSelected] = useState(0)
  const isCement = run.request.includes('Cement')
  const contextOption = 'Use selected assessment shortage'
  const contextKey = JSON.stringify([project, material, shortage, deadline])
  const quantity = run.context?.quantity ?? (isCement ? 285 : 120)
  const unit = run.context ? units[materials.indexOf(run.context.material)] : isCement ? 'bags' : 't'
  const destination = run.context?.project ?? (isCement ? projects[1] : projects[0])
  const inputs = {
    ...baseline,
    quantity,
    deadline: run.deadline,
    ...(isCement ? { price: demoUnitPrices.Cement, capacity: 80 } : {}),
    ...(run.context
      ? {
          price: demoUnitPrices[run.context.material],
          capacity:
            run.context.material === 'Rebar' ? baseline.capacity : run.context.material === 'Cement' ? 80 : 0,
        }
      : {}),
  }
  const plans = [true, false]
    .map((useTransfer) => ({
      ...calculate(inputs, useTransfer),
      title: useTransfer ? 'Transfer + purchase' : 'Purchase only',
    }))
    .sort((a, b) => b.quantity - a.quantity || a.total - b.total)
  const plan = plans[selected]
  const format = (value: number) => money(value, run.currency)
  const shipments = [
    ...(plan.transfer
      ? [
          [
            transferSource,
            <Badge>Transfer</Badge>,
            plan.transfer + ' ' + unit,
            format(plan.transport + plan.handling),
          ],
        ]
      : []),
    ...(plan.purchase
      ? [[supplierNames[0], <Badge>Purchase</Badge>, plan.purchase + ' ' + unit, format(plan.material)]]
      : []),
  ]
  if (part !== 'results')
    return (
      <>
        <Card
          title="Optimization run"
          subtitle="Compare demo fulfillment and material and handling subtotals."
        >
          <form
            key={contextKey}
            className="module-form"
            onSubmit={(event) => {
              event.preventDefault()
              const data = new FormData(event.currentTarget)
              setRun({
                request: String(data.get('request')),
                contextKey,
                currency: String(data.get('currency')),
                deadline: String(data.get('deadline')),
                context:
                  data.get('request') === contextOption && shortage > 0
                    ? { quantity: shortage, project, material }
                    : undefined,
              })
              setSelected(0)
              setTab('Summary')
              window.location.hash = workspacePath('/optimization/results')
            }}
          >
            <div className="fields">
              <Field
                label="Request item"
                name="request"
                options={
                  shortage > 0
                    ? [contextOption, 'REQ-308 · Rebar', 'REQ-309 · Cement']
                    : ['REQ-308 · Rebar', 'REQ-309 · Cement']
                }
                value={run.contextKey === contextKey ? run.request : shortage > 0 ? contextOption : undefined}
              />
              <Field label="Currency code" name="currency" options={currencies} value={run.currency} />
              <Field
                label="Delivery deadline"
                name="deadline"
                type="date"
                value={run.contextKey !== contextKey && shortage > 0 ? deadline : run.deadline}
              />
            </div>
            <Action submit>Run optimization</Action>
          </form>
        </Card>
      </>
    )
  return (
    <>
      <Header
        nested
        title="Optimization results"
        subtitle={run.request + ' · ' + destination + ' · Delivery by ' + run.deadline}
      >
        <Action to="/optimization" variant="secondary">
          Edit run
        </Action>
      </Header>
      <div className="grid two">
        {plans.map((item, index) => (
          <Card
            key={item.title}
            className={selected === index ? 'selected-card' : ''}
            title={item.title}
            action={
              <Badge>
                {index === 0
                  ? item.quantity === quantity
                    ? 'Lowest demo subtotal'
                    : 'Best available'
                  : 'Alternative'}
              </Badge>
            }
          >
            <div className="panel-body">
              <span className="eyebrow">RANK {index + 1}</span>
              <h3>{format(item.total)}</h3>
              <p>
                {item.quantity} of {quantity} {unit} fulfilled
              </p>
              <Action variant="secondary" onClick={() => setSelected(index)}>
                {selected === index ? 'Viewing plan' : 'View plan'}
              </Action>
            </div>
          </Card>
        ))}
      </div>
      <Card
        title={plan.title}
        action={
          <Action
            variant="secondary"
            onClick={() => {
              onBaseline(
                { ...inputs, capacity: plan.transfer, exclude: plan.transfer ? 'None' : 'Site transfer' },
                unit,
                destination + ' / ' + plan.title,
              )
              window.location.hash = workspacePath('/simulator')
            }}
          >
            Use selected plan as baseline
          </Action>
        }
      >
        <Tabs
          items={['Summary', 'Cost breakdown', 'Source lines', 'Map view']}
          value={tab}
          onChange={setTab}
        />
        {tab === 'Summary' && (
          <div className="panel-body">
            <strong>{plan.quantity === quantity ? 'Fully fulfilled' : 'Partial fulfillment'}</strong>
            <p>
              {plan.transfer} {unit} available for transfer and {plan.purchase} {unit} available for purchase.{' '}
              {quantity - plan.quantity} {unit} still required.
            </p>
          </div>
        )}
        {tab === 'Cost breakdown' && (
          <Bars
            rows={[
              ['Material purchase', plan.material],
              ['Site handling', plan.handling],
              ['Subtotal before freight', plan.total],
            ].map(([label, value]) => ({
              label: String(label),
              value: Number(value),
              display: format(Number(value)),
            }))}
          />
        )}
        {tab === 'Source lines' && (
          <Table columns={['Source', 'Type', 'Quantity', 'Demo subtotal']} rows={shipments} />
        )}
        {tab === 'Map view' && (
          <Empty
            title="Road routing unavailable"
            visual={
              <figure className="route-photo-figure">
                <img
                  {...transferMaterials}
                  className="empty-photo"
                  sizes="(max-width: 460px) 76vw, 320px"
                  alt="Steel reinforcement and timber formwork at a construction site in Amman"
                  loading="lazy"
                  decoding="async"
                />
                <figcaption className="photo-credit">
                  Amman, Jordan ·{' '}
                  <a href="https://commons.wikimedia.org/wiki/File:Building_construction_in_Amman.JPG">
                    High Contrast
                  </a>{' '}
                  · <a href="https://creativecommons.org/licenses/by/3.0/de/">CC BY 3.0 DE</a> · Cropped
                </figcaption>
              </figure>
            }
            detail={
              'No verified route, travel time, distance, or freight estimate is available for ' +
              destination +
              '. See Source lines for the proposed origins.'
            }
          />
        )}
      </Card>
      <Alert title="Demo cost coverage">
        Subtotals include materials and sample handling. Freight is unavailable.
      </Alert>
      <Alert title="Excluded or unverified candidates">
        {supplierNames[2]} has no readiness date in the demo.
        {inputs.ready > inputs.deadline &&
          ' The primary supplier is also excluded under the sample readiness and deadline dates.'}
      </Alert>
      <Card title="Shipments">
        <Table columns={['Origin', 'Movement', 'Quantity', 'Demo subtotal']} rows={shipments} />
      </Card>
    </>
  )
}

const initialScenarios = [
  { id: 1, name: 'Higher demand', inputs: { ...baseline, quantity: 150 } },
  { id: 2, name: 'Supplier price change', inputs: { ...baseline, price: 255 } },
]

export function Simulator({
  part,
  selectedBaseline,
  resetBaseline,
}: {
  part?: string
  selectedBaseline?: { inputs: SourcingInputs; unit: string; label: string }
  resetBaseline?: () => void
}) {
  const unit = selectedBaseline?.unit ?? 't'
  const referenceInputs = selectedBaseline?.inputs ?? baseline
  const scenarioKey = selectedBaseline ? JSON.stringify(selectedBaseline) : 'sample'
  const startingScenarios = selectedBaseline
    ? [
        {
          id: 1,
          name: 'Higher demand',
          inputs: { ...referenceInputs, quantity: Math.ceil(referenceInputs.quantity * 1.25) },
        },
        {
          id: 2,
          name: 'Supplier price increase',
          inputs: { ...referenceInputs, price: Math.round(referenceInputs.price * 116) / 100 },
        },
      ]
    : initialScenarios
  const [scenarioSets, setScenarioSets] = useState<Record<string, typeof initialScenarios>>({})
  const scenarios = scenarioSets[scenarioKey] ?? startingScenarios
  const saveScenarios = (items: typeof initialScenarios) =>
    setScenarioSets((previous) => ({ ...previous, [scenarioKey]: items }))
  const [nextId, setNextId] = useState(3)
  const reference = calculate(referenceInputs)
  const sourcesFor = (plan: ReturnType<typeof calculate>) => [
    ...(plan.transfer ? [transferSource] : []),
    ...(plan.purchase ? [supplierNames[plan.backup ? 1 : 0]] : []),
  ]
  const referenceSources = sourcesFor(reference)
  return (
    <>
      <Header
        nested
        title={part === 'results' ? 'Scenario comparison' : 'What-If Simulator'}
        subtitle={
          selectedBaseline
            ? 'Baseline: ' + selectedBaseline.label + '. Scenarios are saved for this baseline.'
            : 'Compare proposed changes with the sample rebar sourcing baseline.'
        }
      >
        {selectedBaseline && (
          <Action variant="quiet" onClick={resetBaseline}>
            Use sample baseline
          </Action>
        )}
        {part === 'results' ? (
          <Action to="/simulator" variant="secondary">
            Edit scenarios
          </Action>
        ) : (
          <>
            <Action
              variant="secondary"
              onClick={() => {
                saveScenarios([
                  ...scenarios,
                  { id: nextId, name: 'Scenario ' + nextId, inputs: referenceInputs },
                ])
                setNextId(nextId + 1)
              }}
            >
              + Add scenario
            </Action>
            <Action to="/simulator/results">Compare scenarios</Action>
          </>
        )}
      </Header>
      <div className="stats-grid">
        <Stat label="Baseline requirement" value={referenceInputs.quantity + ' ' + unit} icon="stock" />
        <Stat label="Baseline demo subtotal" value={money(reference.total)} icon="money" />
        <Stat label="Baseline deadline" value={referenceInputs.deadline} icon="calendar" />
        <Stat label="Scenarios" value={scenarios.length} icon="simulator" />
      </div>
      {part === 'results' ? (
        <>
          <Card
            title="Baseline vs scenarios"
            subtitle="Freight is excluded unless you enter a what-if assumption."
          >
            <Table
              columns={[
                'Plan',
                'Total cost',
                'Cost delta',
                'Fulfilled',
                'Quantity delta',
                'Source changes',
                'Status',
              ]}
              rows={[
                [
                  'Baseline',
                  money(reference.total),
                  '—',
                  reference.quantity,
                  '—',
                  referenceSources.join(' and ') || 'No eligible sources',
                  <Badge>{reference.quantity === referenceInputs.quantity ? 'Fulfilled' : 'Shortage'}</Badge>,
                ],
                ...scenarios.map(({ name, inputs }) => {
                  const result = calculate(inputs)
                  const sources = sourcesFor(result)
                  const changes = [
                    ...referenceSources
                      .filter((source) => !sources.includes(source))
                      .map((source) => 'Removed ' + source),
                    ...sources
                      .filter((source) => !referenceSources.includes(source))
                      .map((source) => 'Added ' + source),
                  ].join(', ')
                  return [
                    name,
                    money(result.total),
                    money(result.total - reference.total),
                    result.quantity,
                    result.quantity - reference.quantity,
                    changes || 'Same sources',
                    <Badge>{result.quantity === inputs.quantity ? 'Fulfilled' : 'Shortage'}</Badge>,
                  ]
                }),
              ]}
            />
          </Card>
          <Card title="Scenario costs">
            <Bars
              rows={[
                { label: 'Baseline', value: reference.total, display: money(reference.total) },
                ...scenarios.map(({ id, name, inputs }) => {
                  const value = calculate(inputs).total
                  return { label: name + ' · ' + id, value, display: money(value) }
                }),
              ]}
            />
          </Card>
        </>
      ) : (
        <div className="grid two">
          {scenarios.map(({ id, name, inputs }) => (
            <Card
              title={name}
              key={scenarioKey + id}
              action={
                <Action
                  variant="quiet"
                  onClick={() => saveScenarios(scenarios.filter((item) => item.id !== id))}
                >
                  Remove
                </Action>
              }
            >
              <form className="module-form">
                <div
                  className="fields"
                  onChange={(event) => {
                    const form = event.currentTarget.closest('form')
                    if (form?.checkValidity())
                      saveScenarios(
                        scenarios.map((item) =>
                          item.id === id ? { ...item, inputs: readInputs(form) } : item,
                        ),
                      )
                  }}
                >
                  <Field
                    label={'Required quantity (' + unit + ')'}
                    name="quantity"
                    type="number"
                    min={1}
                    value={inputs.quantity}
                  />
                  <Field label="Deadline" name="deadline" type="date" value={inputs.deadline} />
                  <Field
                    label={'Demo supplier price (ILS/' + unit + ')'}
                    name="price"
                    type="number"
                    min={0}
                    step="0.01"
                    value={inputs.price}
                  />
                  <Field label="Supplier readiness" name="ready" type="date" value={inputs.ready} />
                  <Field
                    label={'Source quantity ceiling (' + unit + ')'}
                    name="capacity"
                    type="number"
                    min={0}
                    value={inputs.capacity}
                  />
                  <Field
                    label="Exclusions"
                    name="exclude"
                    options={['None', 'Site transfer', 'Primary supplier', 'Supplier purchase']}
                    value={inputs.exclude}
                  />
                  <Field
                    label={'Optional freight assumption (ILS/' + unit + ')'}
                    name="transport"
                    type="number"
                    min={0}
                    step="0.01"
                    value={inputs.transport}
                  />
                </div>
              </form>
            </Card>
          ))}
          {!scenarios.length && (
            <Empty title="No scenarios yet" detail="Add a scenario to compare it with the baseline." />
          )}
        </div>
      )}
    </>
  )
}

export function Suppliers({ part, project }: { part?: string; project?: string }) {
  const [comparison, setComparison] = useState({
    context: project || projects[0],
    material: materials[0],
    quantity: 120,
    currency: currencies[0],
    deadline: '',
  })
  const index = Number(part) - 1
  const supplier = supplierNames[index]
  if (part && supplier)
    return (
      <>
        <Header nested title={supplier} subtitle="Sample orders and receipt records from the demo dataset">
          <Action to="/suppliers" variant="secondary">
            Compare suppliers
          </Action>
        </Header>
        <div className="stats-grid">
          <Stat label="Historical orders" value={[24, 15, 1][index]} icon="procurement" />
          <Stat label="Observed receipts" value={[22, 11, 0][index]} icon="documents" />
          <Stat
            label="Evidence coverage"
            value={Math.round(([22, 11, 0][index] / [24, 15, 1][index]) * 100) + '%'}
            icon="analytics"
          />
        </div>
        {index === 2 && (
          <Alert title="INSUFFICIENT_DATA">This supplier has no receipt records in the demo.</Alert>
        )}
        <Card title="Order and receipt evidence">
          <Table
            columns={['Record', 'Measure', 'Data quality']}
            rows={
              index === 2
                ? []
                : [
                    ['Historical orders', 'Past 12 months', <Badge>Demo record</Badge>],
                    [
                      'Observed receipts',
                      'Confirmed delivery records',
                      <Badge>{index === 0 ? 'Demo record' : 'Partial coverage'}</Badge>,
                    ],
                  ]
            }
          />
        </Card>
      </>
    )
  return (
    <>
      <Header
        nested
        title="Supplier Intelligence"
        subtitle="Compare quotes, delivery readiness and supplier evidence."
      />
      <Card title="Compare suppliers">
        <form
          className="module-form"
          onSubmit={(event) => {
            event.preventDefault()
            const data = new FormData(event.currentTarget)
            setComparison({
              context: project || String(data.get('context')),
              material: String(data.get('material')),
              quantity: Number(data.get('quantity')),
              currency: String(data.get('currency')),
              deadline: String(data.get('deadline')),
            })
          }}
        >
          <div className="fields">
            {project ? (
              <p>Project: {project}</p>
            ) : (
              <Field label="Company / project context" name="context" options={projects} />
            )}
            <Field label="Material" name="material" options={materials} />
            <Field label="Quantity (material unit)" name="quantity" type="number" min={1} value={120} />
            <Field label="Currency" name="currency" options={currencies} />
            <Field label="Deadline (optional)" name="deadline" type="date" optional />
          </div>
          <Action submit>Compare suppliers</Action>
        </form>
      </Card>
      <Card
        title="Ranked supplier quotes"
        subtitle={
          comparison.context +
          ' · ' +
          comparison.quantity +
          ' ' +
          units[materials.indexOf(comparison.material)] +
          ' of ' +
          comparison.material
        }
      >
        <Table
          columns={[
            'Supplier',
            'Sample readiness',
            'Material subtotal',
            'Freight',
            'Eligibility',
            'Sample evidence',
          ]}
          rows={supplierNames.map((name, i) => {
            const readiness = ['2026-12-10', '2026-12-13', ''][i]
            const exclusion = !readiness
              ? 'Excluded · Unverified'
              : comparison.deadline && readiness > comparison.deadline
                ? 'Excluded · Deadline'
                : 'Eligible'
            const materialCost =
              comparison.quantity * demoUnitPrices[comparison.material] * demoSupplierFactor[i]
            return [
              <a href={'#' + workspacePath('/suppliers/' + (i + 1))}>{name}</a>,
              readiness || '—',
              money(materialCost, comparison.currency),
              'Unavailable',
              <Badge>{exclusion}</Badge>,
              ['92% coverage', '73% coverage', 'No sample receipts'][i],
            ]
          })}
        />
      </Card>
      <Card title="Evidence used in comparison">
        <div className="panel-body supplier-evidence">
          <p>
            Sample material rates, readiness dates, and receipt counts. Freight and verified performance data
            are unavailable.
          </p>
          <figure>
            <img
              {...supplierReference}
              alt="Steel frames stacked on a construction site"
              sizes="220px"
              loading="lazy"
              decoding="async"
            />
            <figcaption className="photo-credit">
              Reference photo ·{' '}
              <a href="https://www.pexels.com/photo/building-materials-on-construction-site-9026149/">
                Senanur Ceylan
              </a>
            </figcaption>
          </figure>
        </div>
      </Card>
    </>
  )
}
