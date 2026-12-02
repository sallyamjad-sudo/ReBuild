import ClosureRequests from './ClosureRequests'
import ProjectLocationMap from './ProjectLocationMap'
import { useState, type FormEvent } from 'react'
import {
  permission,
  query,
  type Activity,
  type Page,
  type ProjectStatus,
  type Workspace,
} from './api'
import {
  Checks,
  Dialog,
  Empty,
  Failure,
  Pager,
  Pending,
  Status,
  Timeline,
} from './components'
import Places from './Places'
import ProjectForm from './ProjectForm'
import Team from './Team'
import { dateOnly, label } from './format'
import { useMutation, useQuery, type Access } from './project-hooks'

const actions: Record<ProjectStatus, ProjectStatus[]> = {
  PLANNING: ['ACTIVE', 'CANCELLED'],
  ACTIVE: ['ON_HOLD', 'COMPLETED', 'CANCELLED'],
  ON_HOLD: ['ACTIVE', 'CANCELLED'],
  COMPLETED: ['ARCHIVED'],
  CANCELLED: ['ARCHIVED'],
  ARCHIVED: [],
}
const verbs: Partial<Record<ProjectStatus, string>> = {
  ACTIVE: 'Activate',
  ON_HOLD: 'Put on hold',
  COMPLETED: 'Complete',
  CANCELLED: 'Cancel project',
  ARCHIVED: 'Archive',
}
const activityActions = [
  'PROJECT_CREATED',
  'PROJECT_UPDATED',
  'PROJECT_TRANSITIONED',
  'PROJECT_ARCHIVED',
  'SITE_CREATED',
  'SITE_UPDATED',
  'WAREHOUSE_CREATED',
  'WAREHOUSE_UPDATED',
  'PROJECT_ROLE_ASSIGNED',
  'PROJECT_ROLE_REVOKED',
  'MATERIAL_REQUEST_CANCELLED',
]

export default function ProjectWorkspace({
  id,
  access,
}: {
  id: string
  access: Access
}) {
  const [revision, setRevision] = useState(0)
  const [tab, setTab] = useState('Overview')
  const [showRequests, setShowRequests] = useState(false)
  const [edit, setEdit] = useState(false)
  const [transition, setTransition] = useState<ProjectStatus>()
  const [message, setMessage] = useState('')
  const result = useQuery<Workspace>(access, `/projects/${id}`, revision, {
    keepDataOnRefresh: tab === 'Team',
  })

  function changed(text: string) {
    setEdit(false)
    setTransition(undefined)
    setMessage(text)
    setRevision((n) => n + 1)
  }

  if (!result) return <Pending>Loading project workspace…</Pending>
  if (!result.data)
    return (
      <>
        <a href="/projects">← Projects</a>
        <Failure error={result.error} retry={() => setRevision((n) => n + 1)} />
      </>
    )
  const project = result.data
  const can = (code: string) => project.capabilities.includes(code)
  const editable = ['PLANNING', 'ACTIVE', 'ON_HOLD'].includes(project.status)
  const tabs = [
    'Overview',
    ...(can(permission.sitesRead) || can(permission.warehousesRead)
      ? ['Map']
      : []),
    ...(can(permission.sitesRead) ? ['Sites'] : []),
    ...(can(permission.warehousesRead) ? ['Warehouses'] : []),
    ...(can(permission.teamRead) ? ['Team'] : []),
    ...(can(permission.closure) ? ['Closure'] : []),
    ...(can(permission.activity) ? ['Activity'] : []),
  ]
  const view = tabs.includes(tab) ? tab : 'Overview'
  const available = actions[project.status].filter((status) =>
    can(status === 'ARCHIVED' ? permission.archive : permission.transition),
  )
  return (
    <>
      <a
        href={
          project.status === 'ARCHIVED'
            ? '/projects?archived=true'
            : '/projects'
        }
        className="pm-back"
      >
        ← Projects
      </a>
      <div className="pm-heading pm-page-heading">
        <div>
          <div className="pm-kicker">
            {project.company.name} / {project.code}
          </div>
          <h1>{project.name}</h1>
          <Status value={project.status} />
        </div>
        <div className="pm-actions">
          {editable && can(permission.update) && (
            <button type="button" onClick={() => setEdit(true)}>
              Edit project
            </button>
          )}
          {available.map((status) => (
            <button
              type="button"
              key={status}
              className={status === 'CANCELLED' ? '' : 'pm-primary'}
              onClick={() => setTransition(status)}
            >
              {project.status === 'ON_HOLD' && status === 'ACTIVE'
                ? 'Resume'
                : verbs[status]}
            </button>
          ))}
        </div>
      </div>
      {message && (
        <p className="pm-feedback pm-success" role="status">
          {message}
        </p>
      )}
      <nav className="pm-tabs" aria-label="Project workspace">
        {tabs.map((value) => (
          <button
            key={value}
            type="button"
            aria-current={view === value ? 'page' : undefined}
            onClick={() => setTab(value)}
          >
            {value}
          </button>
        ))}
      </nav>
      {view === 'Overview' && <Overview project={project} />}
      {view === 'Map' && (
        <ProjectLocationMap
          access={access}
          project={project}
          revision={revision}
        />
      )}
      {view === 'Sites' && (
        <Places
          key="sites"
          access={access}
          project={project}
          kind="sites"
          manage={editable && can(permission.sitesManage)}
          onChange={changed}
        />
      )}
      {view === 'Warehouses' && (
        <Places
          key="warehouses"
          access={access}
          project={project}
          kind="warehouses"
          manage={editable && can(permission.warehousesManage)}
          onChange={changed}
        />
      )}
      {view === 'Team' && (
        <Team access={access} project={project} onChange={changed} />
      )}
      {view === 'Closure' && project.overview.readiness && (
        <section className="pm-panel">
          <div className="pm-heading">
            <h2>Closure readiness</h2>
            <Status
              value={project.overview.readiness.ready ? 'CLEAR' : 'BLOCKED'}
            />
          </div>
          <Checks checks={project.overview.readiness.checks} />
          <div className="pm-actions">
            {can('material_requests.read') &&
              project.overview.readiness.checks.some(
                (check) => check.id === 'requests' && check.count,
              ) && (
                <button type="button" onClick={() => setShowRequests(true)}>
                  Review open material requests
                </button>
              )}
            {(can(permission.sitesRead) || can(permission.warehousesRead)) && (
              <button type="button" onClick={() => setTab('Map')}>
                Review locations
              </button>
            )}
          </div>
          {showRequests && (
            <ClosureRequests
              access={access}
              projectId={project.id}
              canCancel={
                project.status !== 'ARCHIVED' && can('material_requests.cancel')
              }
              close={() => setShowRequests(false)}
              settled={() => {
                setShowRequests(false)
                changed('Material request cancelled.')
              }}
            />
          )}
        </section>
      )}
      {view === 'Activity' && (
        <ActivityPanel access={access} id={id} revision={revision} />
      )}
      {edit && (
        <ProjectForm
          access={access}
          project={project}
          close={() => setEdit(false)}
          onSaved={() => changed('Project updated.')}
        />
      )}
      {transition && (
        <TransitionDialog
          access={access}
          project={project}
          status={transition}
          close={() => setTransition(undefined)}
          saved={() =>
            changed(
              `Project status changed to ${label(transition).toLowerCase()}.`,
            )
          }
        />
      )}
    </>
  )
}

function Overview({ project }: { project: Workspace }) {
  const { overview } = project
  const counts = [
    ['Sites', overview.sites],
    ['Dedicated warehouses', overview.warehouses],
    [
      'Closure blockers',
      overview.readiness?.checks.filter((check) => check.status === 'BLOCKED')
        .length,
    ],
    ['Team members', overview.teamMembers],
    ['Role assignments', overview.team],
  ] as const
  const obligations =
    overview.readiness?.checks.filter((check) =>
      [
        'requests',
        'reservations',
        'allocations',
        'usableStock',
        'quarantinedStock',
        'damagedStock',
        'pendingTransfers',
        'inTransit',
        'partialTransfers',
      ].includes(check.id),
    ) ?? []
  return (
    <div className="pm-stack">
      <section className="pm-panel">
        <h2>Project information</h2>
        {project.description && (
          <p className="pm-description">{project.description}</p>
        )}
        <dl className="pm-description-list">
          <div>
            <dt>Start date</dt>
            <dd>{dateOnly(project.startDate)}</dd>
          </div>
          <div>
            <dt>End date</dt>
            <dd>{dateOnly(project.endDate)}</dd>
          </div>
          <div>
            <dt>Schedule</dt>
            <dd>
              {project.schedule.overdue
                ? 'Overdue'
                : project.schedule.upcoming
                  ? 'Due within 30 days'
                  : project.endDate
                    ? '—'
                    : 'No end date'}
            </dd>
          </div>
        </dl>
      </section>
      {(counts.some(([, count]) => count !== undefined) ||
        !!obligations.length) && (
        <section className="pm-panel">
          <h2>Operations</h2>
          <div className="pm-metrics">
            {counts.map(
              ([title, count]) =>
                count !== undefined && (
                  <article key={title}>
                    <span>{title}</span>
                    <strong>{count}</strong>
                  </article>
                ),
            )}
            {obligations.map((check) => (
              <article key={check.id}>
                <span>{check.title}</span>
                <strong>{check.count}</strong>
              </article>
            ))}
          </div>
        </section>
      )}
      {overview.recentActivity && (
        <section className="pm-panel">
          <h2>Recent activity</h2>
          <Timeline items={overview.recentActivity} />
        </section>
      )}
    </div>
  )
}

function ActivityPanel({
  access,
  id,
  revision,
}: {
  access: Access
  id: string
  revision: number
}) {
  const [page, setPage] = useState(1)
  const [action, setAction] = useState('')
  const [refresh, setRefresh] = useState(0)
  const result = useQuery<Page<Activity>>(
    access,
    `/projects/${id}/activity${query({ action, page })}`,
    revision + refresh,
  )
  return (
    <section className="pm-panel">
      <div className="pm-heading">
        <h2>Activity</h2>
        <label>
          Action
          <select
            value={action}
            onChange={(event) => {
              setAction(event.target.value)
              setPage(1)
            }}
          >
            <option value="">All actions</option>
            {activityActions.map((item) => (
              <option key={item} value={item}>
                {label(item)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!result && <Pending />}
      <Failure error={result?.error} retry={() => setRefresh((n) => n + 1)} />
      {result?.data && (
        <>
          <Timeline items={result.data.items} />
          <Pager {...result.data} onPage={setPage} />
        </>
      )}
    </section>
  )
}

function TransitionDialog({
  access,
  project,
  status,
  close,
  saved,
}: {
  access: Access
  project: Workspace
  status: ProjectStatus
  close: () => void
  saved: () => void
}) {
  const mutation = useMutation(access)
  const archive = status === 'ARCHIVED'
  const closing = archive || status === 'COMPLETED' || status === 'CANCELLED'
  const reasonRequired = status === 'ON_HOLD' || status === 'CANCELLED'
  const outcome =
    status === 'ACTIVE'
      ? 'The project will require at least one active site.'
      : status === 'ON_HOLD'
        ? 'The project can settle existing obligations while new operations are paused.'
        : status === 'ARCHIVED'
          ? 'The project will become read-only and move to Archived projects.'
          : 'ReBuild will verify that all tracked blocking obligations have been settled.'
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const reason = String(form.get('reason') || '').trim()
    void mutation.submit(
      `/projects/${project.id}/${archive ? 'archive' : 'transitions'}`,
      'POST',
      {
        ...(archive ? {} : { status }),
        reason: reason || null,
        ...(closing
          ? { externalObligationsAcknowledged: form.has('acknowledged') }
          : {}),
      },
      saved,
    )
  }
  return (
    <Dialog title={`${verbs[status]}?`} close={close} busy={mutation.busy}>
      <form onSubmit={save} className="pm-form">
        <Empty>{outcome}</Empty>
        <label>
          Reason {reasonRequired ? '(required)' : '(optional)'}
          <textarea
            name="reason"
            rows={3}
            required={reasonRequired}
            minLength={reasonRequired ? 10 : undefined}
            maxLength={1000}
            disabled={mutation.busy}
          />
        </label>
        {closing && (
          <label className="pm-checkbox">
            <input
              type="checkbox"
              name="acknowledged"
              required
              disabled={mutation.busy}
            />{' '}
            I confirm all obligations tracked outside ReBuild are resolved.
          </label>
        )}
        <Failure error={mutation.error} />
        <div className="pm-actions">
          <button type="button" onClick={close} disabled={mutation.busy}>
            Go back
          </button>
          <button
            className={status === 'CANCELLED' ? 'pm-danger' : 'pm-primary'}
            disabled={mutation.busy}
          >
            {mutation.busy ? 'Updating…' : 'Confirm'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
