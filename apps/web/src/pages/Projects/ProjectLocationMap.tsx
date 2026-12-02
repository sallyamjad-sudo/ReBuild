import { lazy, Suspense, useMemo, useState, type FormEvent } from 'react'
import {
  query,
  type Page,
  type Place,
  type PlaceDetail,
  type Workspace,
} from './api'
import { Dialog, Empty, Failure, Pager, Pending, Status } from './components'
import CoordinatePicker from './CoordinatePicker'
import {
  locate,
  parseCoordinates,
  straightLineDistanceKm,
  type Coordinates,
} from './coordinates'
import type { MapPin } from './LocationMap'
import { useMutation, useQuery, type Access } from './project-hooks'

const LocationMap = lazy(() => import('./LocationMap'))
const kinds = [
  { id: 'site', heading: 'Sites', label: 'Site', path: '/sites' },
  {
    id: 'warehouse',
    heading: 'Project warehouses',
    label: 'Project warehouse',
    path: '/warehouses',
  },
  {
    id: 'central',
    heading: 'Central warehouses',
    label: 'Central warehouse',
    path: '/warehouses',
  },
] as const
type Kind = (typeof kinds)[number]['id']
type MapPlace = { row: Place; kind: Kind }

function hasCoordinates(row: Place) {
  return row.latitude != null && row.longitude != null
    ? parseCoordinates(row.latitude, row.longitude)
    : undefined
}

function active({ row, kind }: MapPlace) {
  return kind === 'site' ? row.status === 'ACTIVE' : !!row.isActive
}

export default function ProjectLocationMap({
  access,
  project,
  revision = 0,
}: {
  access: Access
  project?: Workspace
  revision?: number
}) {
  const [view, setView] = useState<'map' | 'list'>('map')
  const [filter, setFilter] = useState<Kind | 'all'>('all')
  const [focus, setFocus] = useState<MapPlace>()
  const [updates, setUpdates] = useState(0)
  const [message, setMessage] = useState('')
  const [pages, setPages] = useState({ site: 1, warehouse: 1, central: 1 })
  const [reference, setReference] = useState<Coordinates>()
  const [locating, setLocating] = useState(false)
  const [gpsError, setGpsError] = useState<Error>()
  const pageSize = 30
  const version = revision + updates
  const site = useQuery<Page<Place>>(
    access,
    '/sites' + query({ projectId: project?.id, page: pages.site, pageSize }),
    version,
  )
  const warehouse = useQuery<Page<Place>>(
    access,
    '/warehouses' +
      query({
        type: 'PROJECT',
        projectId: project?.id,
        page: pages.warehouse,
        pageSize,
      }),
    version,
  )
  const central = useQuery<Page<Place>>(
    access,
    '/warehouses' +
      query({
        type: 'CENTRAL',
        companyId: project?.companyId,
        page: pages.central,
        pageSize,
      }),
    version,
  )
  const grouped = useMemo(
    () => ({ site, warehouse, central }),
    [site, warehouse, central],
  )
  const points = useMemo(
    () =>
      kinds.flatMap(({ id }) => {
        if (filter !== 'all' && filter !== id) return []
        return (grouped[id]?.data?.items ?? []).flatMap((row): MapPin[] => {
          const coordinates = hasCoordinates(row)
          return coordinates
            ? [
                {
                  ...coordinates,
                  id: row.id,
                  title: row.name,
                  kind: id,
                  active: active({ row, kind: id }),
                },
              ]
            : []
        })
      }),
    [filter, grouped],
  )
  async function getReference() {
    setLocating(true)
    setGpsError(undefined)
    try {
      setReference(await locate())
    } catch (error) {
      setGpsError(
        error instanceof Error ? error : new Error('Location is unavailable.'),
      )
    } finally {
      setLocating(false)
    }
  }

  return (
    <section className="pm-panel">
      <div className="pm-heading">
        <h2>{project ? 'Project locations' : 'Location map'}</h2>
        <div className="pm-actions">
          <button
            type="button"
            aria-pressed={view === 'map'}
            onClick={() => setView('map')}
          >
            Map
          </button>
          <button
            type="button"
            aria-pressed={view === 'list'}
            onClick={() => setView('list')}
          >
            List
          </button>
        </div>
      </div>
      <div className="pm-heading">
        <label>
          Location type
          <select
            value={filter}
            onChange={(event) => setFilter(event.target.value as Kind | 'all')}
          >
            <option value="all">All authorized locations</option>
            {kinds.map(({ id, heading }) => (
              <option key={id} value={id}>
                {heading}
              </option>
            ))}
          </select>
        </label>
        <div className="pm-actions">
          <button
            type="button"
            disabled={locating}
            onClick={() => void getReference()}
          >
            {locating ? 'Locating…' : 'Use GPS for distances'}
          </button>
          {reference && (
            <button type="button" onClick={() => setReference(undefined)}>
              Clear GPS
            </button>
          )}
        </div>
      </div>
      <Failure error={gpsError} />
      {reference && (
        <p role="status">
          Distances are straight-line estimates from your GPS location. Your
          coordinates stay in this browser.
        </p>
      )}
      {message && (
        <p role="status" className="pm-feedback pm-success">
          {message}
        </p>
      )}
      {view === 'map' && (
        <>
          <Suspense fallback={<Pending>Loading map…</Pending>}>
            <LocationMap points={points} />
          </Suspense>
          <ul className="pm-map-legend" aria-label="Map symbols">
            {kinds.map(({ id, label }) => (
              <li key={id}>
                <span
                  className={`pm-map-pin pm-map-pin-${id}`}
                  aria-hidden="true"
                />
                {label}
              </li>
            ))}
            <li>
              <span
                className="pm-map-pin pm-map-pin-inactive"
                aria-hidden="true"
              />
              Inactive
            </li>
          </ul>
          {!points.length && (
            <Empty>No coordinates are available on these pages.</Empty>
          )}
        </>
      )}
      {kinds
        .filter(({ id }) => filter === 'all' || filter === id)
        .map(({ id, heading }) => {
          const result = grouped[id]
          return (
            <div className="pm-location-group" key={id}>
              <h3>{heading}</h3>
              {!result && <Pending />}
              <Failure
                error={result?.error}
                retry={() => setUpdates((value) => value + 1)}
              />
              {result?.data && (
                <>
                  {!result.data.items.length ? (
                    <Empty>No authorized locations on this page.</Empty>
                  ) : (
                    <ul className="pm-places">
                      {result.data.items.map((row) => {
                        const location = { row, kind: id }
                        const point = hasCoordinates(row)
                        return (
                          <li key={row.id}>
                            <div className="pm-heading">
                              <strong>{row.name}</strong>
                              <Status
                                value={active(location) ? 'ACTIVE' : 'INACTIVE'}
                              />
                            </div>
                            <small>
                              {row.address || 'No address provided'}
                            </small>
                            <small>
                              {point
                                ? `${point.latitude.toFixed(6)}, ${point.longitude.toFixed(6)}`
                                : 'Coordinates not set'}
                            </small>
                            {point && reference && (
                              <small>
                                {straightLineDistanceKm(
                                  reference,
                                  point,
                                ).toLocaleString(undefined, {
                                  maximumFractionDigits: 1,
                                })}{' '}
                                km straight-line
                              </small>
                            )}
                            <button
                              type="button"
                              onClick={() => setFocus(location)}
                            >
                              Location details
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                  {result.data.total > pageSize && (
                    <Pager
                      {...result.data}
                      onPage={(page) =>
                        setPages((value) => ({ ...value, [id]: page }))
                      }
                    />
                  )}
                </>
              )}
            </div>
          )
        })}
      {focus && (
        <EditMapPoint
          access={access}
          focus={focus}
          close={() => setFocus(undefined)}
          saved={() => {
            setFocus(undefined)
            setUpdates((value) => value + 1)
            setMessage('Location updated.')
          }}
        />
      )}
    </section>
  )
}

function EditMapPoint({
  access,
  focus,
  close,
  saved,
}: {
  access: Access
  focus: MapPlace
  close: () => void
  saved: () => void
}) {
  const path = `${focus.kind === 'site' ? '/sites' : '/warehouses'}/${focus.row.id}`
  const detail = useQuery<PlaceDetail>(access, path)
  const mutation = useMutation(access)
  const [invalid, setInvalid] = useState(false)
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const latitude = String(form.get('latitude') || '')
    const longitude = String(form.get('longitude') || '')
    if ((latitude || longitude) && !parseCoordinates(latitude, longitude)) {
      setInvalid(true)
      return
    }
    setInvalid(false)
    void mutation.submit(
      path,
      'PATCH',
      { latitude: latitude || null, longitude: longitude || null },
      saved,
    )
  }
  return (
    <Dialog title={focus.row.name} close={close} busy={mutation.busy}>
      {!detail && <Pending />}
      <Failure error={detail?.error} />
      {detail?.data && (
        <>
          <p>{detail.data.address || 'No address provided'}</p>
          {detail.data.canManage ? (
            <form className="pm-form" onSubmit={save}>
              <fieldset className="pm-fields" disabled={mutation.busy}>
                <CoordinatePicker
                  access={access}
                  initialLatitude={detail.data.latitude}
                  initialLongitude={detail.data.longitude}
                />
              </fieldset>
              {invalid && (
                <p role="alert" className="pm-feedback pm-error">
                  Provide a valid coordinate pair.
                </p>
              )}
              <Failure error={mutation.error} />
              <div className="pm-actions">
                <button type="button" onClick={close} disabled={mutation.busy}>
                  Close
                </button>
                <button className="pm-primary" disabled={mutation.busy}>
                  {mutation.busy ? 'Saving…' : 'Save coordinates'}
                </button>
              </div>
            </form>
          ) : (
            <p>
              {hasCoordinates(detail.data)
                ? `${detail.data.latitude}, ${detail.data.longitude}`
                : 'Coordinates not set'}
            </p>
          )}
        </>
      )}
    </Dialog>
  )
}
