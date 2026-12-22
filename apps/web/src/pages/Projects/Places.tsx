import CoordinatePicker from './CoordinatePicker'
import { parseCoordinates } from './coordinates'
import { useState, type FormEvent } from 'react'
import {
  query,
  type Page,
  type Place,
  type PlaceDetail,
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
} from './components'
import { useMutation, useQuery, type Access } from './project-hooks'

export default function Places({
  access,
  project,
  kind,
  manage,
  onChange,
}: {
  access: Access
  project: Workspace
  kind: 'sites' | 'warehouses'
  manage: boolean
  onChange: (message: string) => void
}) {
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [dialog, setDialog] = useState<{
    mode: 'create' | 'edit' | 'details' | 'toggle'
    row?: Place
  }>()
  const sites = kind === 'sites'
  const title = sites ? 'Site' : 'Warehouse'
  const path = `/${kind}`
  const list = useQuery<Page<Place>>(
    access,
    `${path}${query({ projectId: project.id, page, pageSize: 12 })}`,
    revision,
  )
  function changed(message: string) {
    setDialog(undefined)
    setRevision((n) => n + 1)
    onChange(message)
  }
  return (
    <section className="pm-panel">
      <div className="pm-heading">
        <h2>{sites ? 'Project sites' : 'Project warehouses'}</h2>
        {manage && (
          <button
            type="button"
            className="pm-primary"
            onClick={() => setDialog({ mode: 'create' })}
          >
            Add {title.toLowerCase()}
          </button>
        )}
      </div>
      {!list && <Pending />}
      <Failure error={list?.error} retry={() => setRevision((n) => n + 1)} />
      {list?.data && (
        <>
          {!list.data.items.length && (
            <Empty>No {kind} are available for this project.</Empty>
          )}
          <ul className="pm-places">
            {list.data.items.map((row) => {
              const active = sites ? row.status === 'ACTIVE' : row.isActive
              return (
                <li key={row.id}>
                  <div className="pm-heading">
                    <h3>{row.name}</h3>
                    <Status value={active ? 'ACTIVE' : 'INACTIVE'} />
                  </div>
                  <p>{row.address || 'No address provided'}</p>
                  <small>
                    {row.latitude != null && row.longitude != null
                      ? `${row.latitude}, ${row.longitude}`
                      : 'Coordinates not set'}
                  </small>
                  <div className="pm-actions">
                    <button
                      type="button"
                      onClick={() => setDialog({ mode: 'details', row })}
                    >
                      Details
                    </button>
                    {manage && (
                      <>
                        <button
                          type="button"
                          onClick={() => setDialog({ mode: 'edit', row })}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => setDialog({ mode: 'toggle', row })}
                        >
                          {active ? 'Deactivate' : 'Activate'}
                        </button>
                      </>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
          <Pager {...list.data} onPage={setPage} />
        </>
      )}
      {dialog &&
        (dialog.mode === 'details' && dialog.row ? (
          <PlaceDetails
            access={access}
            path={`${path}/${dialog.row.id}`}
            name={dialog.row.name}
            close={() => setDialog(undefined)}
          />
        ) : (
          <PlaceEdit
            access={access}
            project={project}
            sites={sites}
            title={title}
            path={path}
            mode={dialog.mode}
            row={dialog.row}
            close={() => setDialog(undefined)}
            saved={changed}
          />
        ))}
    </section>
  )
}

function PlaceDetails({
  access,
  path,
  name,
  close,
}: {
  access: Access
  path: string
  name: string
  close: () => void
}) {
  const details = useQuery<PlaceDetail>(access, path)
  return (
    <Dialog title={name} close={close}>
      {!details && <Pending />}
      <Failure error={details?.error} />
      {details?.data && (
        <>
          <p>
            Inventory location ·{' '}
            {details.data.inventoryLocation
              ? details.data.inventoryLocation.isActive
                ? 'Active'
                : 'Inactive'
              : 'Unconfigured'}
          </p>
          <Checks checks={details.data.checks} includeClear={false} />
        </>
      )}
    </Dialog>
  )
}

function PlaceEdit({
  access,
  project,
  sites,
  title,
  path,
  mode,
  row,
  close,
  saved,
}: {
  access: Access
  project: Workspace
  sites: boolean
  title: string
  path: string
  mode: string
  row?: Place
  close: () => void
  saved: (message: string) => void
}) {
  const mutation = useMutation(access)
  const [invalid, setInvalid] = useState(false)
  const toggle = mode === 'toggle'
  const active = sites ? row?.status === 'ACTIVE' : row?.isActive
  const action = toggle
    ? active
      ? 'Deactivate'
      : 'Activate'
    : row
      ? 'Edit'
      : 'Add'
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const latitude = String(form.get('latitude') || '')
    const longitude = String(form.get('longitude') || '')
    if (
      !toggle &&
      (latitude || longitude) &&
      !parseCoordinates(latitude, longitude)
    ) {
      setInvalid(true)
      return
    }
    setInvalid(false)
    const values = {
      name: form.get('name'),
      address: form.get('address'),
      latitude: latitude || null,
      longitude: longitude || null,
    }
    const body = toggle
      ? sites
        ? { status: active ? 'INACTIVE' : 'ACTIVE' }
        : { isActive: !active }
      : row
        ? values
        : {
            ...values,
            projectId: project.id,
            ...(sites
              ? {}
              : { companyId: project.companyId, warehouseType: 'PROJECT' }),
          }
    void mutation.submit(
      row ? `${path}/${row.id}` : path,
      row ? 'PATCH' : 'POST',
      body,
      () =>
        saved(
          `${title} ${toggle ? (active ? 'deactivated' : 'activated') : row ? 'updated' : 'created'}.`,
        ),
    )
  }
  return (
    <Dialog
      title={`${action} ${title.toLowerCase()}`}
      close={close}
      busy={mutation.busy}
    >
      <form className="pm-form" onSubmit={submit}>
        {toggle ? (
          <p>
            {active
              ? 'Settle outstanding stock and obligations before deactivation.'
              : 'This location can support project operations when the project is active.'}
          </p>
        ) : (
          <fieldset className="pm-fields" disabled={mutation.busy}>
            <label>
              Name
              <input
                name="name"
                maxLength={200}
                required
                defaultValue={row?.name}
              />
            </label>
            <label>
              Address
              <textarea
                name="address"
                maxLength={2000}
                rows={3}
                defaultValue={row?.address ?? ''}
              />
            </label>
            <CoordinatePicker
              access={access}
              initialLatitude={row?.latitude}
              initialLongitude={row?.longitude}
            />
          </fieldset>
        )}
        {invalid && (
          <p role="alert" className="pm-feedback pm-error">
            Provide a valid coordinate pair.
          </p>
        )}
        <Failure error={mutation.error} />
        <div className="pm-actions">
          <button type="button" onClick={close} disabled={mutation.busy}>
            Cancel
          </button>
          <button className="pm-primary" disabled={mutation.busy}>
            {mutation.busy ? 'Saving…' : toggle ? action : 'Save'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
