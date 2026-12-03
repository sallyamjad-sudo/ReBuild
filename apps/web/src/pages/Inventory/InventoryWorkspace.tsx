import { useState } from 'react'
import { approvalLink } from '../Approvals/approval-outcome'
import { query } from '../Projects/api'
import { Failure, Pending } from '../Projects/components'
import { useQuery, type Access } from '../Projects/project-hooks'
import { InventoryCatalog } from './InventoryCatalog'
import { InventoryStock } from './InventoryStock'
import {
  InventoryAlerts,
  InventoryInspections,
  InventoryMap,
  InventoryMovements,
  InventoryOverview,
  InventoryReports,
} from './InventoryViews'
import {
  eligibleLocations,
  inventoryLink,
  permissions,
  type Context,
  type Scope,
  type WorkspaceProps,
} from './inventory-api'
import './inventory.css'

const tabs = [
  { id: 'overview', name: 'Overview' },
  { id: 'stock', name: 'Stock' },
  { id: 'catalog', name: 'Materials & batches' },
  { id: 'map', name: 'Locations & map' },
  { id: 'movements', name: 'Movements', permission: permissions.movements },
  { id: 'alerts', name: 'Alerts' },
  {
    id: 'inspections',
    name: 'Inspections',
    permission: permissions.inspections,
  },
  { id: 'reports', name: 'Reports' },
]

export default function InventoryWorkspace({ access }: { access: Access }) {
  const params = new URLSearchParams(location.search)
  const tab = params.get('tab') || 'overview'
  const [revision, setRevision] = useState(0)
  const [message, setMessage] = useState('')
  const [approvalId, setApprovalId] = useState<string>()
  const [scope, setScope] = useState<Scope>({
    companyId: params.get('companyId') || undefined,
    projectId: params.get('projectId') || undefined,
  })
  const context = useQuery<Context>(access, '/inventory/context', revision, {
    keepDataOnRefresh: true,
  })
  function change(message: string, requestId?: string) {
    setMessage(message)
    setApprovalId(requestId)
    setRevision((number) => number + 1)
  }
  function selectScope(next: Scope) {
    history.replaceState(null, '', inventoryLink(tab, next))
    setScope(next)
    clearNotice()
  }
  function clearNotice() {
    setMessage('')
    setApprovalId(undefined)
  }
  if (context?.error)
    return <Failure error={context.error} retry={() => change('')} />
  if (!context?.data)
    return <Pending>Loading authorized inventory locations…</Pending>
  const data = context.data
  const capabilities = new Set(
    eligibleLocations(data, scope).flatMap(({ capabilities }) => capabilities),
  )
  const allowed = tabs.filter(
    (item) => !item.permission || capabilities.has(item.permission),
  )
  const selected = allowed.find((item) => item.id === tab)
  const props: WorkspaceProps = {
    access,
    scope,
    context: data,
    revision,
    change,
    clearNotice,
  }
  const scopes = query(scope)
  return (
    <div className="inv-workspace">
      <header className="inv-header">
        <div>
          <h1>Inventory</h1>
          <p>
            Track stock, batch condition, and availability across your
            locations.
          </p>
        </div>
        <button type="button" onClick={() => change('Inventory refreshed.')}>
          Refresh inventory
        </button>
      </header>
      <div className="inv-scope">
        <label>
          Company
          <select
            value={scope.companyId ?? ''}
            onChange={(event) => {
              selectScope({ companyId: event.target.value || undefined })
            }}
          >
            <option value="">All authorized companies</option>
            {data.companies.map((company) => (
              <option value={company.id} key={company.id}>
                {company.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Project
          <select
            value={scope.projectId ?? ''}
            onChange={(event) => {
              selectScope({ ...scope, projectId: event.target.value || undefined })
            }}
          >
            <option value="">All authorized locations</option>
            {data.projects
              .filter(
                (project) =>
                  !scope.companyId || project.companyId === scope.companyId,
              )
              .map((project) => (
                <option value={project.id} key={project.id}>
                  {project.name}
                </option>
              ))}
          </select>
        </label>
      </div>
      <nav className="inv-tabs" aria-label="Inventory sections">
        {allowed.map((item) => (
          <a
            aria-current={item.id === tab ? 'page' : undefined}
            key={item.id}
            href={inventoryLink(item.id, scope)}
          >
            {item.name}
          </a>
        ))}
      </nav>
      {message && (
        <p role="status" className="inv-success">
          {message}
          {approvalId && (
            <>
              {' '}
              <a href={approvalLink(approvalId)}>View approval request</a>
            </>
          )}
        </p>
      )}
      <div key={tab + scopes}>
        {!selected && (
          <p role="alert" className="pm-feedback">
            This inventory section is unavailable for the selected scope.
          </p>
        )}
        {selected?.id === 'overview' && <InventoryOverview {...props} />}
        {selected?.id === 'stock' && <InventoryStock {...props} />}
        {selected?.id === 'catalog' && <InventoryCatalog {...props} />}
        {selected?.id === 'map' && <InventoryMap {...props} />}
        {selected?.id === 'movements' && <InventoryMovements {...props} />}
        {selected?.id === 'alerts' && <InventoryAlerts {...props} />}
        {selected?.id === 'inspections' && <InventoryInspections {...props} />}
        {selected?.id === 'reports' && <InventoryReports {...props} />}
      </div>
    </div>
  )
}
