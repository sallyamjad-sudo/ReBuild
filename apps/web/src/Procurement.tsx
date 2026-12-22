import type { WorkspaceRoute } from './workspaceRoutes'
import { workspacePath } from './workspaceRoutes'
import { useState } from 'react'
import {
  demoCurrency,
  type demoOrders,
  demoPdf,
  demoUnitPrices,
  download,
  materials,
  money,
  projects,
  units,
} from './data'
import { Action, Alert, Badge, Card, Empty, Field, Header, Modal, Table, Upload, WorkflowSection } from './ui'

type Line = { material: string; quantity: number; rate: number }
type Boq = {
  id: string
  name: string
  project: string
  status: 'Draft' | 'Pending approval' | 'Approved'
  lines: Line[]
  revision: number
}
const initialBoqs: Boq[] = [
  {
    id: 'BOQ-101',
    name: 'Structural works',
    project: projects[0],
    status: 'Draft',
    lines: [
      { material: 'Rebar', quantity: 120, rate: demoUnitPrices.Rebar },
      { material: 'Cement', quantity: 285, rate: demoUnitPrices.Cement },
    ],
    revision: 2,
  },
  {
    id: 'BOQ-102',
    name: 'Foundation package',
    project: projects[1],
    status: 'Approved',
    lines: [{ material: 'Concrete blocks', quantity: 1150, rate: demoUnitPrices['Concrete blocks'] }],
    revision: 1,
  },
]
const initialDemands = [
  { id: 'DEM-101', project: projects[0], material: 'Rebar', unit: 't', required: 120, available: 58 },
  { id: 'DEM-102', project: projects[1], material: 'Cement', unit: 'bags', required: 285, available: 170 },
]
function BoqForm({
  original,
  project,
  save,
}: {
  original?: Boq
  project?: string
  save: (name: string, project: string, lines: Line[]) => void
}) {
  const [lines, setLines] = useState(
    () =>
      original?.lines.map((line, id) => ({ ...line, id })) ?? [
        { id: 0, material: materials[0], quantity: 1, rate: 0 },
      ],
  )
  const [nextId, setNextId] = useState(lines.length)
  return (
    <Card title="Draft details">
      <form
        className="module-form"
        onSubmit={(event) => {
          event.preventDefault()
          const values = new FormData(event.currentTarget)
          save(
            String(values.get('name')).trim(),
            String(values.get('project')),
            lines.map(({ id }) => ({
              material: String(values.get('material-' + id)),
              quantity: Number(values.get('quantity-' + id)),
              rate: Number(values.get('rate-' + id)),
            })),
          )
        }}
      >
        <div className="fields">
          <Field label="BOQ name" name="name" value={original?.name} />
          <Field label="Project" name="project" options={projects} value={original?.project || project} />
        </div>
        <h3>Line items</h3>
        {lines.map((line) => (
          <div className="fields line-fields" key={line.id}>
            <Field label="Material" name={'material-' + line.id} options={materials} value={line.material} />
            <Field
              label="Quantity"
              name={'quantity-' + line.id}
              type="number"
              min={1}
              value={line.quantity}
            />
            <Field
              label={'Rate (' + demoCurrency + ')'}
              name={'rate-' + line.id}
              type="number"
              min={0}
              step="0.01"
              value={line.rate}
            />
            {lines.length > 1 && (
              <Action variant="quiet" onClick={() => setLines(lines.filter((item) => item.id !== line.id))}>
                Remove line
              </Action>
            )}
          </div>
        ))}
        <div className="actions">
          <Action
            variant="secondary"
            onClick={() => {
              setLines([...lines, { id: nextId, material: materials[0], quantity: 1, rate: 0 }])
              setNextId(nextId + 1)
            }}
          >
            + Add line
          </Action>
          <Action submit>Save draft</Action>
        </div>
      </form>
    </Card>
  )
}

export function Procurement({
  route,
  project,
  supplierPanel,
  orders,
  setOrders,
}: {
  route: WorkspaceRoute
  project: string
  supplierPanel: React.ReactNode
  orders: typeof demoOrders
  setOrders: (orders: typeof demoOrders) => void
}) {
  const [boqs, setBoqs] = useState(initialBoqs)
  const [demands, setDemands] = useState(initialDemands)
  const projectDemands = demands.filter((item) => !project || item.project === project)
  const projectOrders = orders.filter(
    (item) => !project || projectDemands.some((demand) => demand.id === item.demand),
  )
  const projectBoqs = boqs.filter((item) => !project || item.project === project)

  function renderSection(part?: string, id?: string) {
    const boq = boqs.find((item) => item.id === id)
    const order = orders.find((item) => item.id === id)
    if (part === 'new' || part === 'edit') {
      if (part === 'edit' && boq?.status !== 'Draft') return <Empty title="Draft BOQ not found" />
      return (
        <>
          <Header
            nested
            title={boq ? 'Edit BOQ draft' : 'Create BOQ draft'}
            subtitle="Record materials and estimated costs for the project."
          >
            <Action to={boq ? '/procurement/boq/' + boq.id : '/procurement'} variant="secondary">
              Cancel
            </Action>
          </Header>
          <BoqForm
            key={id ?? 'new'}
            original={boq}
            project={project}
            save={(name, project, lines) => {
              const item: Boq = {
                id: boq?.id ?? 'BOQ-' + (101 + boqs.length),
                name,
                project,
                status: 'Draft',
                lines,
                revision: boq ? boq.revision + 1 : 1,
              }
              setBoqs(boq ? boqs.map((value) => (value.id === boq.id ? item : value)) : [...boqs, item])
              window.location.assign('#' + workspacePath('/procurement/boq/' + item.id))
            }}
          />
        </>
      )
    }
    if (part === 'boq' || part === 'revisions') {
      if (!boq) return <Empty title="BOQ not found" />
      const setStatus = (status: Boq['status']) =>
        setBoqs(boqs.map((record) => (record.id === id ? { ...record, status } : record)))
      return (
        <>
          <Header nested title={boq.name} subtitle={boq.id + ' · ' + boq.project}>
            <Action to="/procurement" variant="secondary">
              All BOQs
            </Action>
            {boq.status === 'Draft' && <Action to={'/procurement/edit/' + boq.id}>Edit draft</Action>}
          </Header>
          <nav className="tabs" aria-label="BOQ views">
            <a
              href={'#' + workspacePath('/procurement/boq/' + id)}
              aria-current={part === 'boq' ? 'page' : undefined}
            >
              Line items
            </a>
            <a
              href={'#' + workspacePath('/procurement/revisions/' + id)}
              aria-current={part === 'revisions' ? 'page' : undefined}
            >
              Revisions
            </a>
          </nav>
          {part === 'revisions' ? (
            <Card title="Revision history">
              <Table
                columns={['Revision', 'Change', 'Status']}
                rows={Array.from({ length: boq.revision }, (_, index) => {
                  const revision = boq.revision - index
                  return [
                    'R' + revision,
                    revision === 1 ? 'Initial draft created' : 'Line items updated',
                    <Badge>{index ? 'Superseded' : boq.status}</Badge>,
                  ]
                })}
              />
            </Card>
          ) : (
            <Card title="Line items" action={<Badge>{boq.status}</Badge>}>
              <Table
                columns={['Material', 'Quantity', 'Unit rate', 'Subtotal']}
                rows={boq.lines.map((line) => [
                  line.material,
                  line.quantity,
                  money(line.rate),
                  money(line.rate * line.quantity),
                ])}
              />
              <div className="panel-body">
                <strong>
                  Total {money(boq.lines.reduce((sum, line) => sum + line.quantity * line.rate, 0))}
                </strong>
              </div>
            </Card>
          )}
          <Card title="Approval">
            <div className="panel-body actions">
              <Badge>{boq.status}</Badge>
              {boq.status === 'Draft' && (
                <Action onClick={() => setStatus('Pending approval')}>Submit for approval</Action>
              )}
              {boq.status === 'Pending approval' && (
                <Action onClick={() => setStatus('Approved')}>Approve BOQ</Action>
              )}
            </div>
          </Card>
        </>
      )
    }
    if (part === 'orders' && id) {
      if (!order) return <Empty title="Purchase order not found" />
      const setStatus = (status: string) =>
        setOrders(orders.map((item) => (item.id === id ? { ...item, status } : item)))
      return (
        <>
          <Header nested title={order.id} subtitle={order.vendor}>
            <Action to="/procurement/orders" variant="secondary">
              All orders
            </Action>
          </Header>
          <Card title="Purchase order details" action={<Badge>{order.status}</Badge>}>
            <Table
              columns={['Material', 'Quantity', 'Material subtotal', 'Purchase request', 'Linked demand']}
              rows={[
                [
                  order.material,
                  order.quantity,
                  money(order.quantity * order.unitRate),
                  <a href={'#' + workspacePath('/procurement/requests')}>{order.request}</a>,
                  <a href={'#' + workspacePath('/procurement/demands/' + order.demand)}>{order.demand}</a>,
                ],
              ]}
            />
            <div className="panel-body actions">
              {order.status === 'Pending approval' && (
                <Action onClick={() => setStatus('Approved')}>Approve order</Action>
              )}
              {order.status === 'Approved' && (
                <Action onClick={() => setStatus('Issued')}>Issue order</Action>
              )}
              <Action to={'/documents/' + order.id} variant="secondary">
                View documents
              </Action>
            </div>
          </Card>
        </>
      )
    }
    const title =
      part === 'demands'
        ? 'Material demands'
        : part === 'requests'
          ? 'Purchase requests'
          : part === 'orders'
            ? 'Purchase orders'
            : 'BOQs'
    const displayedDemands = id ? demands.filter((item) => item.id === id) : projectDemands
    return (
      <>
        <Card
          title={id && part === 'demands' ? id : title}
          action={
            part === 'demands' && !id ? (
              <Modal title="Add material demand" label="+ Add demand">
                <form
                  className="module-form"
                  onSubmit={(event) => {
                    event.preventDefault()
                    const form = event.currentTarget
                    const data = new FormData(form)
                    const material = String(data.get('material'))
                    setDemands([
                      ...demands,
                      {
                        id: 'DEM-' + (101 + demands.length),
                        project: String(data.get('project')),
                        material,
                        unit: units[materials.indexOf(material)],
                        required: Number(data.get('required')),
                        available: Number(data.get('available')),
                      },
                    ])
                    form.reset()
                    form.closest('dialog')?.close()
                  }}
                >
                  <div className="fields">
                    <Field label="Project" name="project" options={projects} value={project || undefined} />
                    <Field label="Material" name="material" options={materials} />
                    <Field label="Required quantity" name="required" type="number" min={1} />
                    <Field label="Available stock" name="available" type="number" min={0} />
                  </div>
                  <Action submit>Add demand</Action>
                </form>
              </Modal>
            ) : !part ? (
              <Action to="/procurement/new">+ Create BOQ</Action>
            ) : undefined
          }
        >
          {part === 'demands' ? (
            <Table
              columns={['Demand', 'Project', 'Material', 'Required', 'Available', 'Status']}
              rows={displayedDemands.map((item) => [
                <a href={'#' + workspacePath('/procurement/demands/' + item.id)}>{item.id}</a>,
                item.project,
                item.material,
                item.required + ' ' + item.unit,
                item.available + ' ' + item.unit,
                <Badge>{item.available < item.required ? 'Shortage' : 'Covered'}</Badge>,
              ])}
            />
          ) : part === 'requests' ? (
            <Table
              columns={['Request', 'Material', 'Quantity', 'Linked demand', 'Status']}
              rows={projectOrders.map((item) => [
                item.request,
                item.material,
                item.quantity,
                <a href={'#' + workspacePath('/procurement/demands/' + item.demand)}>{item.demand}</a>,
                <Badge>{item.status === 'Issued' ? 'Converted to order' : 'Pending approval'}</Badge>,
              ])}
            />
          ) : part === 'orders' ? (
            <Table
              columns={['Order', 'Supplier', 'Material', 'Material subtotal', 'Status']}
              rows={orders.map((item) => [
                <a href={'#' + workspacePath('/procurement/orders/' + item.id)}>{item.id}</a>,
                item.vendor,
                item.material,
                money(item.quantity * item.unitRate),
                <Badge>{item.status}</Badge>,
              ])}
            />
          ) : (
            <Table
              columns={['BOQ', 'Name', 'Project', 'Revision', 'Status']}
              rows={projectBoqs.map((item) => [
                <a href={'#' + workspacePath('/procurement/boq/' + item.id)}>{item.id}</a>,
                item.name,
                item.project,
                'R' + item.revision,
                <Badge>{item.status}</Badge>,
              ])}
            />
          )}
        </Card>
      </>
    )
  }

  const selected = (section: string) => (route.section === section ? route.id : undefined)
  return (
    <>
      <WorkflowSection
        id="boqs"
        title="Bills of quantities"
        detail="Review scope, line items, and approval."
        initialOpen
      >
        {route.section === 'boqs' && route.view ? renderSection(route.view, route.id) : renderSection()}
      </WorkflowSection>
      <WorkflowSection
        id="demands"
        title="Material demands"
        detail="Compare required quantities with available stock."
        initialOpen
      >
        {renderSection('demands', selected('demands'))}
      </WorkflowSection>
      {supplierPanel}
      <WorkflowSection
        id="requests"
        title="Purchase requests"
        detail="Trace each request back to its material demand."
      >
        {renderSection('requests')}
      </WorkflowSection>
      <WorkflowSection id="orders" title="Purchase orders" detail="Review, approve, or issue demo orders.">
        {renderSection('orders', selected('orders'))}
      </WorkflowSection>
    </>
  )
}

type DocumentRecord = {
  name: string
  label: string
  revision: number
  date: string
  file?: File
  orderId?: string
}
const initialDocuments: DocumentRecord[] = [
  { name: 'Invoice-PO-203.pdf', orderId: 'PO-203', label: 'Invoice', revision: 1, date: '2026-11-28' },
  { name: 'Delivery-PO-203.pdf', orderId: 'PO-203', label: 'Delivery note', revision: 1, date: '2026-11-29' },
  { name: 'Rebar-certificate.pdf', label: 'Certificate', revision: 1, date: '2026-11-29' },
  { name: 'Rebar-certificate.pdf', label: 'Certificate', revision: 2, date: '2026-11-30' },
]

export function Documents({ orderId }: { orderId?: string }) {
  const [documents, setDocuments] = useState(initialDocuments)
  const [label, setLabel] = useState('Invoice')
  const [invalid, setInvalid] = useState(false)
  const latest = documents.filter(
    (item) =>
      (!orderId || item.orderId === orderId) &&
      !documents.some(
        (other) =>
          other.name === item.name && other.orderId === item.orderId && other.revision > item.revision,
      ),
  )
  function upload(files: File[]) {
    const pdfs = files.filter(
      (file) => /\.pdf$/i.test(file.name) && (!file.type || file.type === 'application/pdf'),
    )
    setInvalid(pdfs.length !== files.length)
    setDocuments((previous) => {
      const next = [...previous]
      pdfs.forEach((file) => {
        const revision =
          Math.max(
            0,
            ...next
              .filter((item) => item.name === file.name && item.orderId === orderId)
              .map((item) => item.revision),
          ) + 1
        next.push({
          name: file.name,
          orderId,
          label,
          revision,
          date: new Date().toLocaleDateString('sv-SE'),
          file,
        })
      })
      return next
    })
  }
  return (
    <>
      <Card title="Upload PDF">
        <div className="module-form">
          <label className="field">
            Document type
            <select value={label} onChange={(event) => setLabel(event.target.value)}>
              <option>Invoice</option>
              <option>Delivery note</option>
              <option>Certificate</option>
            </select>
          </label>
          <Upload onFiles={upload} />
          {invalid && <Alert title="Unsupported file type">Choose files with a .pdf extension.</Alert>}
        </div>
      </Card>
      <Card
        title="Document library"
        subtitle={orderId ? 'Files associated with ' + orderId : 'All order-linked and unassigned PDFs'}
        action={
          orderId ? (
            <Action to="/documents" variant="secondary">
              All documents
            </Action>
          ) : undefined
        }
      >
        <Table
          columns={['Document', 'Type', 'Current revision', 'Date', 'Order', 'Actions']}
          rows={latest.map((item) => [
            item.name,
            <Badge>{item.label}</Badge>,
            'R' + item.revision,
            item.date,
            item.orderId || 'Unassigned',
            <div className="actions">
              <Action variant="quiet" onClick={() => download(item.name, item.file ?? demoPdf())}>
                Download
              </Action>
              <Modal label="Revisions" title={item.name + ' revisions'}>
                <Table
                  columns={['Revision', 'Date', 'Actions']}
                  rows={documents
                    .filter((record) => record.name === item.name && record.orderId === item.orderId)
                    .map((record) => [
                      'R' + record.revision,
                      record.date,
                      <Action variant="quiet" onClick={() => download(record.name, record.file ?? demoPdf())}>
                        Download
                      </Action>,
                    ])}
                />
              </Modal>
            </div>,
          ])}
        />
      </Card>
    </>
  )
}
