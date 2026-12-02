import { useState, type FormEvent } from 'react'
import { query, statuses, type Company, type Page, type Project } from './api'
import { Empty, Failure, Pager, Pending, Status } from './components'
import ProjectForm from './ProjectForm'
import { dateOnly, label } from './format'
import { useQuery, type Access } from './project-hooks'

export default function Portfolio({ access }: { access: Access }) {
  const [archive, setArchive] = useState(
    new URLSearchParams(location.search).get('archived') === 'true',
  )
  const [filters, setFilters] = useState<Record<string, string>>({})
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [creating, setCreating] = useState(false)
  const [created, setCreated] = useState(false)
  const [selected, setSelected] = useState<Project[]>([])
  const [comparison, setComparison] = useState(false)
  const companies = useQuery<Company[]>(access, '/projects/companies', revision)
  const projects = useQuery<Page<Project>>(
    access,
    `/projects${query({ ...filters, status: archive ? undefined : filters.status, archived: String(archive), page })}`,
    revision,
  )
  const compared = useQuery<
    Array<Project & { operations?: { requests: number; allocations: number } }>
  >(
    access,
    comparison && selected.length >= 2
      ? `/projects/compare${query({ ids: selected.map((item) => item.id).join(',') })}`
      : undefined,
    revision,
  )
  const creatable =
    companies?.data?.filter((company) => company.canCreate) ?? []

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFilters(
      Object.fromEntries(
        [...new FormData(event.currentTarget)].map(([key, value]) => [
          key,
          String(value).trim(),
        ]),
      ),
    )
    setPage(1)
    setSelected([])
  }

  function switchArchive(value: boolean) {
    setArchive(value)
    setPage(1)
    setSelected([])
    setComparison(false)
    history.replaceState(
      null,
      '',
      value ? '/projects?archived=true' : '/projects',
    )
  }

  function toggle(project: Project) {
    setSelected((previous) =>
      previous.some((row) => row.id === project.id)
        ? previous.filter((row) => row.id !== project.id)
        : [...previous, project].slice(0, 4),
    )
  }

  return (
    <>
      <div className="pm-heading pm-page-heading">
        <div>
          <h1>Projects</h1>
          <p>Manage your project portfolio, sites, and closeout.</p>
        </div>
        {!!creatable.length && (
          <button
            type="button"
            className="pm-primary"
            onClick={() => setCreating(true)}
          >
            ＋ New project
          </button>
        )}
      </div>
      {created && (
        <p className="pm-feedback pm-success" role="status">
          Project created in Planning.
        </p>
      )}
      <nav className="pm-tabs" aria-label="Portfolio views">
        <button
          type="button"
          aria-current={!archive ? 'page' : undefined}
          onClick={() => switchArchive(false)}
        >
          Portfolio
        </button>
        <button
          type="button"
          aria-current={archive ? 'page' : undefined}
          onClick={() => switchArchive(true)}
        >
          Archived
        </button>
      </nav>
      <form className="pm-filter pm-panel" onSubmit={search}>
        <label>
          Search
          <input
            name="q"
            type="search"
            placeholder="Project name or code"
            maxLength={200}
          />
        </label>
        <label>
          Company
          <select name="companyId">
            <option value="">All accessible companies</option>
            {companies?.data?.map((company) => (
              <option key={company.id} value={company.id}>
                {company.name}
              </option>
            ))}
          </select>
        </label>
        {!archive && (
          <label>
            Status
            <select name="status" defaultValue={filters.status || ''}>
              <option value="">Any status</option>
              {statuses
                .filter((status) => status !== 'ARCHIVED')
                .map((status) => (
                  <option key={status} value={status}>
                    {label(status)}
                  </option>
                ))}
            </select>
          </label>
        )}
        <label>
          Sort by
          <select name="sort" defaultValue="createdAt">
            <option value="createdAt">Created date</option>
            <option value="name">Project name</option>
            <option value="code">Project code</option>
            <option value="startDate">Start date</option>
            <option value="endDate">End date</option>
            <option value="status">Status</option>
          </select>
        </label>
        <label>
          Order
          <select name="direction" defaultValue="desc">
            <option value="desc">Descending</option>
            <option value="asc">Ascending</option>
          </select>
        </label>
        <details className="pm-date-filter">
          <summary>Date filters</summary>
          <div className="pm-filter">
            <label>
              Start from
              <input type="date" name="startFrom" />
            </label>
            <label>
              Start through
              <input type="date" name="startTo" />
            </label>
            <label>
              End from
              <input type="date" name="endFrom" />
            </label>
            <label>
              End through
              <input type="date" name="endTo" />
            </label>
          </div>
        </details>
        <div className="pm-actions">
          <button
            type="reset"
            onClick={() => {
              setFilters({})
              setPage(1)
              setSelected([])
            }}
          >
            Reset
          </button>
          <button className="pm-primary">Apply filters</button>
        </div>
      </form>
      <Failure
        error={companies?.error}
        retry={() => setRevision(revision + 1)}
      />
      {!projects && <Pending>Loading projects…</Pending>}
      <Failure
        error={projects?.error}
        retry={() => setRevision(revision + 1)}
      />
      {projects?.data && (
        <section className="pm-panel">
          <div className="pm-heading">
            <h2>{archive ? 'Archived projects' : 'Project portfolio'}</h2>
            <button
              type="button"
              disabled={selected.length < 2}
              onClick={() => setComparison(!comparison)}
              aria-expanded={comparison && selected.length >= 2}
            >
              {comparison && selected.length >= 2
                ? 'Hide comparison'
                : `Compare (${selected.length}/4)`}
            </button>
          </div>
          {comparison && selected.length >= 2 && (
            <>
              {!compared && <Pending>Loading comparison…</Pending>}
              <Failure
                error={compared?.error}
                retry={() => setRevision((n) => n + 1)}
              />
              {compared?.data &&
                compared.data.length > 1 &&
                compared.data.length < selected.length && (
                  <p role="status">
                    Some selected projects are no longer available for
                    comparison.
                  </p>
                )}
              {compared?.data &&
                (compared.data.length < 2 ? (
                  <Empty>Fewer than two selected projects are available.</Empty>
                ) : (
                  <div className="pm-comparison">
                    {compared.data.map((item) => (
                      <article key={item.id}>
                        <h3>{item.name}</h3>
                        <Status value={item.status} />
                        <p>{item.company.name}</p>
                        <p>End date · {dateOnly(item.endDate)}</p>
                        <p>{health(item)}</p>
                        {item.operations && (
                          <>
                            <p>Open requests · {item.operations.requests}</p>
                            <p>
                              Project allocations ·{' '}
                              {item.operations.allocations}
                            </p>
                          </>
                        )}
                      </article>
                    ))}
                  </div>
                ))}
            </>
          )}
          {!projects.data.items.length ? (
            <Empty>No projects match these filters.</Empty>
          ) : (
            <div className="pm-table-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Compare</th>
                    <th scope="col">Project</th>
                    <th scope="col">Company</th>
                    <th scope="col">Status</th>
                    <th scope="col">Start</th>
                    <th scope="col">End</th>
                    <th scope="col">Schedule</th>
                  </tr>
                </thead>
                <tbody>
                  {projects.data.items.map((project) => {
                    const checked = selected.some(
                      (item) => item.id === project.id,
                    )
                    return (
                      <tr key={project.id}>
                        <td>
                          <input
                            aria-label={`Compare ${project.name}`}
                            type="checkbox"
                            checked={checked}
                            disabled={!checked && selected.length === 4}
                            onChange={() => toggle(project)}
                          />
                        </td>
                        <td>
                          <a href={`/projects/${project.id}`}>
                            <strong>{project.name}</strong>
                          </a>
                          <small>{project.code}</small>
                        </td>
                        <td>{project.company.name}</td>
                        <td>
                          <Status value={project.status} />
                        </td>
                        <td>{dateOnly(project.startDate)}</td>
                        <td>{dateOnly(project.endDate)}</td>
                        <td>{health(project)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          <Pager {...projects.data} onPage={setPage} />
        </section>
      )}
      {creating && (
        <ProjectForm
          access={access}
          companies={creatable}
          close={() => setCreating(false)}
          onSaved={() => {
            setCreating(false)
            setCreated(true)
            switchArchive(false)
            setRevision((n) => n + 1)
          }}
        />
      )}
    </>
  )
}

function health(project: Project) {
  if (project.schedule.overdue) return 'Overdue'
  if (project.schedule.upcoming) return 'Due within 30 days'
  if (project.status === 'ON_HOLD') return 'On hold'
  return project.endDate ? '—' : 'No end date'
}
