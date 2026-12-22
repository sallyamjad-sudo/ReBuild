import { useState } from 'react'
import { Analytics, Predictive } from './Analytics'
import Assessments from './Assessments'
import { Documents, Procurement } from './Procurement'
import { Optimization, Simulator, Suppliers } from './Sourcing'
import type { SourcingInputs } from './Sourcing'
import { assessmentBalance, materials, number, projects, transferSource, units } from './data'
import type { Assessment, demoOrders } from './data'
import { Action, Card, Empty, Field, Header, Stat, WorkflowSection } from './ui'
import type { WorkspaceRoute } from './workspaceRoutes'

type SourcingBaseline = { inputs: SourcingInputs; unit: string; label: string }
const defaultContext = {
  project: projects[0],
  location: projects[0],
  material: materials[0],
  horizon: 30,
  date: new Date().toLocaleDateString('sv-SE'),
}

export function MaterialWorkspace({
  route,
  records,
  add,
}: {
  route: WorkspaceRoute
  records: Assessment[]
  add: (record: Assessment) => void
}) {
  const [context, setContext] = useState(defaultContext)
  const [baseline, setBaseline] = useState<SourcingBaseline>()
  const relevant = records.filter(
    (record) => record.project === context.location && record.material === context.material,
  )
  const latest = [...relevant]
    .reverse()
    .sort((a, b) => b.date.localeCompare(a.date))
    .find((record) => record.date <= context.date)
  const balance = latest ? assessmentBalance(latest) : undefined
  const unit = units[materials.indexOf(context.material)]
  const target = new Date(context.date + 'T12:00:00Z')
  target.setUTCDate(target.getUTCDate() + context.horizon)
  const deadline = target.toISOString().slice(0, 10)

  return (
    <>
      <Header
        title="Material Management"
        subtitle="Assess stock, compare sourcing options, and test a plan in one workspace."
      />
      <Card
        title="Planning context"
        subtitle="Select the stock location and the project that needs the material."
      >
        <form
          className="module-form"
          onSubmit={(event) => {
            event.preventDefault()
            const data = new FormData(event.currentTarget)
            const project = String(data.get('project'))
            setContext({
              project,
              location: data.get('location') === 'Project site' ? project : transferSource,
              material: String(data.get('material')),
              horizon: Number(data.get('horizon')),
              date: String(data.get('date')),
            })
          }}
        >
          <div className="fields">
            <Field label="Destination project" name="project" options={projects} />
            <Field label="Stock location" name="location" options={['Project site', transferSource]} />
            <Field label="Material" name="material" options={materials} />
            <Field label="Planning date" name="date" type="date" value={defaultContext.date} />
            <Field
              label="Planning horizon (days)"
              name="horizon"
              type="number"
              min={1}
              max={3650}
              value={30}
            />
          </div>
          <Action submit>Apply planning context</Action>
        </form>
      </Card>
      <Card
        title="Material balance"
        subtitle={context.location + ' / ' + context.material + ' / as of ' + context.date}
      >
        {latest && balance ? (
          <div className="panel-body">
            <div className="stats-grid">
              <Stat label="Available stock" value={number(latest.stock) + ' ' + unit} icon="stock" />
              <Stat label="Remaining demand" value={number(latest.demand) + ' ' + unit} icon="building" />
              <Stat label="Surplus" value={number(balance.surplus) + ' ' + unit} icon="optimization" />
              <Stat
                label="Shortage"
                value={number(balance.shortage) + ' ' + unit}
                icon="warning"
                tone="sand"
              />
            </div>
            <p>
              Based on {latest.id} ({latest.date}), using its saved safety stock and {latest.horizon}-day
              assessment horizon.
            </p>
            <div className="actions">
              <Action to={'/assessments/' + latest.id} variant="secondary">
                Review {latest.id}
              </Action>
              {balance.shortage > 0 && <Action to="/optimization">Compare sourcing for this shortage</Action>}
            </div>
          </div>
        ) : (
          <Empty
            title="No assessment for this context"
            detail="Create an assessment to establish a material balance."
          />
        )}
      </Card>
      <WorkflowSection
        id="assessments"
        title="1. Assess stock and demand"
        detail="Search saved assessments or create a new material balance."
        initialOpen
      >
        <Assessments
          part={route.section === 'assessments' ? route.view : undefined}
          items={records}
          count={records.length}
          add={add}
          context={context}
        />
      </WorkflowSection>
      <WorkflowSection
        id="sourcing"
        title="2. Compare sourcing plans"
        detail="Compare an assessed shortage or an existing sample request. An assessment does not create a request."
      >
        <Optimization
          part={route.section === 'sourcing' ? route.view : undefined}
          shortage={balance?.shortage ?? 0}
          project={context.project}
          material={context.material}
          deadline={deadline}
          onBaseline={(inputs, planUnit, label) => setBaseline({ inputs, unit: planUnit, label })}
        />
      </WorkflowSection>
      <WorkflowSection
        id="scenarios"
        title="3. Test a plan"
        detail="Use a selected sourcing plan or the sample baseline to compare hypothetical conditions."
      >
        <Simulator
          part={route.section === 'scenarios' ? route.view : undefined}
          selectedBaseline={baseline}
          resetBaseline={() => setBaseline(undefined)}
        />
      </WorkflowSection>
    </>
  )
}

export function ProcurementWorkspace({
  route,
  orders,
  setOrders,
}: {
  route: WorkspaceRoute
  orders: typeof demoOrders
  setOrders: (orders: typeof demoOrders) => void
}) {
  const [project, setProject] = useState('')
  return (
    <>
      <Header
        title="Procurement & Suppliers"
        subtitle="Connect project quantities, supplier quotes, purchasing, and supporting PDFs."
      />
      <Card
        title="Project context"
        subtitle="Filter bills of quantities, demands, requests, and orders by project."
      >
        <div className="panel-body">
          <label className="field workflow-filter">
            Project
            <select value={project} onChange={(event) => setProject(event.target.value)}>
              <option value="">All projects</option>
              {projects.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
        </div>
      </Card>
      <Procurement
        route={route}
        project={project}
        orders={orders}
        setOrders={setOrders}
        supplierPanel={
          <WorkflowSection
            id="suppliers"
            title="Supplier quotes & evidence"
            detail="Compare material prices and review sample supplier records."
          >
            <Suppliers part={route.section === 'suppliers' ? route.view : undefined} project={project} />
          </WorkflowSection>
        }
      />
      <WorkflowSection
        id="documents"
        title="Order documents"
        detail="Use the shared library to upload PDFs, download files, and review revisions."
      >
        <Documents orderId={route.section === 'documents' ? route.id : undefined} />
      </WorkflowSection>
    </>
  )
}

export function InsightsWorkspace() {
  const [scope, setScope] = useState({ project: '', material: '' })
  return (
    <>
      <Header
        title="Insights & Analytics"
        subtitle="Review material records, recovery evidence, demand forecasts, and anomalies."
      />
      <Analytics scope={scope} setScope={setScope} />
      <Predictive scope={scope} />
    </>
  )
}
