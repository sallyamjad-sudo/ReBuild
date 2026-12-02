import { useState, type FormEvent } from 'react'
import {
  permission,
  query,
  type Assignment,
  type Page,
  type Place,
  type TeamOptions,
  type Workspace,
} from './api'
import { Dialog, Empty, Failure, Pager, Pending } from './components'
import { dateOnly } from './format'
import { useMutation, useQuery, type Access } from './project-hooks'

export default function Team({
  access,
  project,
  onChange,
}: {
  access: Access
  project: Workspace
  onChange: (message: string) => void
}) {
  const [search, setSearch] = useState('')
  const [site, setSite] = useState('')
  const [page, setPage] = useState(1)
  const [includeInactive, setIncludeInactive] = useState(false)
  const [revision, setRevision] = useState(0)
  const [assign, setAssign] = useState(false)
  const [revoke, setRevoke] = useState<Assignment>()
  const path = `/projects/${project.id}/team`
  const manager = project.capabilities.includes(permission.teamManage)
  const showHistory = manager && includeInactive
  const list = useQuery<Page<Assignment>>(
    access,
    `${path}${query({ q: search, siteId: site, page, includeInactive: showHistory ? 'true' : undefined })}`,
    revision,
  )
  function changed(message: string) {
    setAssign(false)
    setRevoke(undefined)
    setPage(1)
    setRevision((n) => n + 1)
    onChange(message)
  }
  return (
    <section className="pm-panel">
      <div className="pm-heading">
        <h2>Team assignments</h2>
        {manager &&
          ['PLANNING', 'ACTIVE', 'ON_HOLD'].includes(project.status) && (
            <button
              className="pm-primary"
              type="button"
              onClick={() => setAssign(true)}
            >
              Assign role
            </button>
          )}
      </div>
      {manager && (
        <label className="pm-checkbox">
          <input
            type="checkbox"
            checked={includeInactive}
            onChange={(event) => {
              setIncludeInactive(event.target.checked)
              setPage(1)
            }}
          />{' '}
          Include inactive grants
        </label>
      )}
      <form
        className="pm-filter"
        onSubmit={(event) => {
          event.preventDefault()
          const values = new FormData(event.currentTarget)
          setSearch(String(values.get('search') || '').trim())
          setSite(String(values.get('site') || ''))
          setPage(1)
          setRevision((n) => n + 1)
        }}
      >
        <label>
          Member name
          <input name="search" type="search" maxLength={150} />
        </label>
        {project.capabilities.includes(permission.sitesRead) && (
          <SiteSelect
            access={access}
            project={project}
            name="site"
            blank="All scopes"
          />
        )}
        <button>Search</button>
      </form>
      {!list && <Pending />}
      <Failure error={list?.error} retry={() => setRevision((n) => n + 1)} />
      {list?.data && (
        <>
          {!list.data.items.length ? (
            <Empty>
              {showHistory
                ? 'No assignments match these filters.'
                : 'No active assignments match these filters.'}
            </Empty>
          ) : (
            <div className="pm-table-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Member</th>
                    <th scope="col">Role</th>
                    <th scope="col">Scope</th>
                    <th scope="col">Expires</th>
                    {manager && <th scope="col">Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((row) => (
                    <tr key={row.id}>
                      <td>{memberName(row.companyMember)}</td>
                      <td>
                        {row.role.name}
                        {!row.current && (
                          <small>
                            {row.isActive ? 'Inactive grant' : 'Revoked'}
                          </small>
                        )}
                      </td>
                      <td>{row.site?.name ?? 'Project'}</td>
                      <td>
                        {row.expiresAt ? dateOnly(row.expiresAt) : 'No expiry'}
                      </td>
                      {manager && (
                        <td>
                          {row.isActive && !row.role.isSystemRole && (
                            <button
                              type="button"
                              onClick={() => setRevoke(row)}
                            >
                              Revoke
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pager {...list.data} onPage={setPage} />
        </>
      )}
      {assign && (
        <AssignRole
          access={access}
          project={project}
          path={path}
          close={() => setAssign(false)}
          saved={changed}
        />
      )}
      {revoke && (
        <RevokeRole
          access={access}
          row={revoke}
          path={path}
          close={() => setRevoke(undefined)}
          saved={changed}
        />
      )}
    </section>
  )
}

function memberName(member: Assignment['companyMember']) {
  return `${member.user.firstName} ${member.user.lastName}`
}

function SiteSelect({
  access,
  project,
  name,
  blank,
  onChange,
}: {
  access: Access
  project: Workspace
  name: string
  blank: string
  onChange?: (value: string) => void
}) {
  const [page, setPage] = useState(1)
  const sites = useQuery<Page<Place>>(
    access,
    `/sites${query({ projectId: project.id, page, pageSize: 100 })}`,
  )
  return (
    <div>
      <label>
        Site scope
        <select
          name={name}
          onChange={(event) => onChange?.(event.target.value)}
        >
          <option value="">{blank}</option>
          {sites?.data?.items.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name}
            </option>
          ))}
        </select>
      </label>
      <Failure error={sites?.error} />
      {sites?.data && sites.data.total > sites.data.pageSize && (
        <Pager
          {...sites.data}
          onPage={(next) => {
            onChange?.('')
            setPage(next)
          }}
        />
      )}
    </div>
  )
}

function AssignRole({
  access,
  project,
  path,
  close,
  saved,
}: {
  access: Access
  project: Workspace
  path: string
  close: () => void
  saved: (message: string) => void
}) {
  const [site, setSite] = useState('')
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const options = useQuery<TeamOptions>(
    access,
    `${path}/options${query({ siteId: site, q: search, page })}`,
  )
  const mutation = useMutation(access)
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    void mutation.submit(
      path,
      'POST',
      {
        companyMemberId: values.get('member'),
        roleId: values.get('role'),
        ...(site ? { siteId: site } : {}),
        expiresOn: values.get('expiresOn') || null,
      },
      () => saved('Role assigned.'),
    )
  }
  return (
    <Dialog title="Assign a role" close={close} busy={mutation.busy}>
      {project.capabilities.includes(permission.sitesRead) && (
        <SiteSelect
          access={access}
          project={project}
          name="scopeSite"
          blank="Whole project"
          onChange={setSite}
        />
      )}
      <form
        className="pm-filter"
        onSubmit={(event) => {
          event.preventDefault()
          setSearch(
            String(
              new FormData(event.currentTarget).get('search') || '',
            ).trim(),
          )
          setPage(1)
        }}
      >
        <label>
          Find a member
          <input name="search" type="search" maxLength={150} />
        </label>
        <button>Search</button>
      </form>
      {!options && <Pending />}
      <Failure error={options?.error} />
      {options?.data && (
        <form onSubmit={save} className="pm-form">
          <fieldset disabled={mutation.busy} className="pm-fields">
            <label>
              Member
              <select name="member" required defaultValue="">
                <option value="" disabled>
                  Select a member
                </option>
                {options.data.members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {memberName(member)}
                  </option>
                ))}
              </select>
            </label>
            {options.data.total > options.data.pageSize && (
              <Pager {...options.data} onPage={setPage} />
            )}
            <label>
              Role
              <select name="role" required defaultValue="">
                <option value="" disabled>
                  Select a role
                </option>
                {options.data.roles.map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.name}
                  </option>
                ))}
              </select>
            </label>
            {!options.data.roles.length && (
              <Empty>
                No roles are available for delegation at this scope.
              </Empty>
            )}
            <label>
              Expiration date (UTC, optional)
              <input name="expiresOn" type="date" />
            </label>
          </fieldset>
          <Failure error={mutation.error} />
          <div className="pm-actions">
            <button type="button" onClick={close} disabled={mutation.busy}>
              Cancel
            </button>
            <button
              className="pm-primary"
              disabled={
                mutation.busy ||
                !options.data.roles.length ||
                !options.data.members.length
              }
            >
              {mutation.busy ? 'Assigning…' : 'Assign role'}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  )
}

function RevokeRole({
  access,
  path,
  row,
  close,
  saved,
}: {
  access: Access
  path: string
  row: Assignment
  close: () => void
  saved: (message: string) => void
}) {
  const mutation = useMutation(access)
  return (
    <Dialog title="Revoke assignment?" close={close} busy={mutation.busy}>
      <p>
        {memberName(row.companyMember)} will lose the {row.role.name} assignment
        for {row.site?.name ?? 'this project'}.
      </p>
      <Failure error={mutation.error} />
      <div className="pm-actions">
        <button type="button" onClick={close} disabled={mutation.busy}>
          Cancel
        </button>
        <button
          type="button"
          className="pm-danger"
          disabled={mutation.busy}
          onClick={() =>
            void mutation.submit(`${path}/${row.id}`, 'DELETE', undefined, () =>
              saved('Assignment revoked.'),
            )
          }
        >
          {mutation.busy ? 'Revoking…' : 'Revoke assignment'}
        </button>
      </div>
    </Dialog>
  )
}
