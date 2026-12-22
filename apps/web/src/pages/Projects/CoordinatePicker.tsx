import { lazy, Suspense, useCallback, useState } from 'react'
import { Failure, Pending } from './components'
import { locate, parseCoordinates, type Coordinates } from './coordinates'
import { useMutation, type Access } from './project-hooks'

const LocationMap = lazy(() => import('./LocationMap'))

export default function CoordinatePicker({
  access,
  initialLatitude,
  initialLongitude,
}: {
  access: Access
  initialLatitude?: string | null
  initialLongitude?: string | null
}) {
  const [latitude, setLatitude] = useState(initialLatitude ?? '')
  const [longitude, setLongitude] = useState(initialLongitude ?? '')
  const [search, setSearch] = useState('')
  const [matches, setMatches] = useState<(Coordinates & { label: string })[]>()
  const [gpsError, setGpsError] = useState<Error>()
  const [locating, setLocating] = useState(false)
  const [show, setShow] = useState(false)
  const geocode = useMutation(access)
  const parsed = parseCoordinates(latitude, longitude)
  const select = useCallback((point: Coordinates) => {
    setLatitude(point.latitude.toFixed(6))
    setLongitude(point.longitude.toFixed(6))
  }, [])
  async function gps() {
    setLocating(true)
    setGpsError(undefined)
    try {
      select(await locate())
    } catch (error) {
      setGpsError(
        error instanceof Error ? error : new Error('Location is unavailable.'),
      )
    } finally {
      setLocating(false)
    }
  }
  return (
    <div className="pm-fields">
      <div className="pm-two">
        <label>
          Latitude
          <input
            name="latitude"
            inputMode="decimal"
            value={latitude}
            onChange={(event) => setLatitude(event.target.value)}
            placeholder="−90 to 90"
          />
        </label>
        <label>
          Longitude
          <input
            name="longitude"
            inputMode="decimal"
            value={longitude}
            onChange={(event) => setLongitude(event.target.value)}
            placeholder="−180 to 180"
          />
        </label>
      </div>
      {(latitude || longitude) && !parsed && (
        <small role="status">
          Enter both coordinates with up to six decimal places, or clear both.
        </small>
      )}
      <div className="pm-actions">
        <button
          type="button"
          aria-expanded={show}
          onClick={() => setShow(!show)}
        >
          {show ? 'Hide map picker' : 'Select on map'}
        </button>
        <button type="button" disabled={locating} onClick={() => void gps()}>
          {locating ? 'Locating…' : 'Use my location'}
        </button>
        {(latitude || longitude) && (
          <button
            type="button"
            onClick={() => {
              setLatitude('')
              setLongitude('')
            }}
          >
            Clear coordinates
          </button>
        )}
      </div>
      <Failure error={gpsError} />
      {show && (
        <>
          <div className="pm-address-search">
            <label>
              Public address search
              <input
                type="search"
                value={search}
                maxLength={200}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            <button
              type="button"
              disabled={geocode.busy || !search.trim()}
              onClick={() => {
                setMatches(undefined)
                void geocode.submit<(Coordinates & { label: string })[]>(
                  '/projects/geocode',
                  'POST',
                  { address: search.trim() },
                  setMatches,
                )
              }}
            >
              {geocode.busy ? 'Searching…' : 'Search address'}
            </button>
          </div>
          <small>
            Send only public addresses. Search terms go to the configured
            geocoding provider.
          </small>
          <Failure error={geocode.error} />
          {matches &&
            (matches.length ? (
              <ul className="pm-map-results">
                {matches.map((point, index) => (
                  <li key={`${point.label}-${index}`}>
                    <button type="button" onClick={() => select(point)}>
                      {point.label}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p role="status">No addresses found.</p>
            ))}
          <Suspense fallback={<Pending>Loading map…</Pending>}>
            <LocationMap selected={parsed} onSelect={select} />
          </Suspense>
        </>
      )}
    </div>
  )
}
