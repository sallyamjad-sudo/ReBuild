import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import * as L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { createBasemapConsent } from './basemap-consent'
import type { Coordinates } from './coordinates'

export type MapPin = Coordinates & {
  id: string
  title: string
  kind: 'site' | 'warehouse' | 'central' | 'selection' | 'pickup' | 'destination'
  active: boolean
}
const kindLabels = {
  site: 'Site',
  warehouse: 'Project warehouse',
  central: 'Central warehouse',
  selection: 'Selected location',
  pickup: 'Pickup',
  destination: 'Destination',
}
const osm = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const tileUrl = import.meta.env.VITE_MAP_TILE_URL || osm
const consent = createBasemapConsent(tileUrl)

function escaped(text: string) {
  const element = document.createElement('span')
  element.textContent = text
  return element.innerHTML
}

export default function LocationMap({
  points,
  selected,
  onSelect,
  reference,
  onPinSelect,
  highlightedId,
  route,
  vehicle,
}: {
  points?: MapPin[]
  selected?: Coordinates
  onSelect?: (coordinates: Coordinates) => void
  reference?: Coordinates
  onPinSelect?: (id: string) => void
  highlightedId?: string
  route?: Coordinates[]
  vehicle?: Coordinates & { label: string; simulated: boolean }
}) {
  const node = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map>(null)
  const layers = useRef<L.LayerGroup>(null)
  const pins = useRef(new Map<string, L.Marker>())
  const truck = useRef<L.Marker | null>(null)
  const basemap = useSyncExternalStore(consent.subscribe, consent.getSnapshot)
  const [tileError, setTileError] = useState(false)
  const [mapError, setMapError] = useState(false)

  useEffect(() => {
    if (!node.current) return
    const instance = L.map(node.current, {
      worldCopyJump: true,
      minZoom: 1,
      maxZoom: 19,
    }).setView([0, 0], 2)
    map.current = instance
    layers.current = L.layerGroup().addTo(instance)
    const observer = new ResizeObserver(() => instance.invalidateSize())
    observer.observe(node.current)
    return () => {
      observer.disconnect()
      instance.remove()
      map.current = null
      layers.current = null
      truck.current = null
    }
  }, [])

  useEffect(() => {
    const instance = map.current
    if (!instance || !basemap) return
    const attribution =
      tileUrl === osm
        ? '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'
        : escaped(
            import.meta.env.VITE_MAP_TILE_ATTRIBUTION ||
              'Configured basemap provider',
          )
    const layer = L.tileLayer(tileUrl, { attribution, maxZoom: 19 })
    const onError = () => setTileError(true)
    const onLoad = () => setTileError(false)
    layer.on('tileerror', onError)
    layer.on('tileload', onLoad)
    layer.addTo(instance)
    return () => {
      layer.remove()
    }
  }, [basemap])

  useEffect(() => {
    const instance = map.current
    const markers = layers.current
    if (!instance || !markers) return
    markers.clearLayers()
    pins.current.clear()
    const rows: MapPin[] = selected
      ? [
          {
            ...selected,
            id: 'current',
            title: 'Selected location',
            kind: 'selection',
            active: true,
          },
        ]
      : [
          ...(points ?? []),
          ...(reference ? [{ ...reference, id: 'reference', title: 'Distance reference', kind: 'selection' as const, active: true }] : []),
        ]
    const origin = route?.[0]?.longitude
    const routePosition = (point: Coordinates): L.LatLngTuple => [
      point.latitude,
      origin === undefined ? point.longitude : origin + ((point.longitude - origin + 540) % 360) - 180,
    ]
    rows.forEach((row) => {
      const position = routePosition(row)
      const label = `${kindLabels[row.kind]} · ${row.title}${row.active ? '' : ' · Inactive'}`
      const marker = L.marker(position, {
        title: label,
        alt: label,
        draggable: !!selected && !!onSelect,
        keyboard: true,
        icon: L.divIcon({
          className: `pm-map-pin pm-map-pin-${row.kind}${row.active ? '' : ' pm-map-pin-inactive'}`,
          iconSize: [25, 25],
          iconAnchor: [12, 20],
          html: '<span aria-hidden="true"></span>',
        }),
      })
      const details = document.createElement('div')
      details.textContent = label
      marker.bindPopup(details)
      if (row.kind === 'pickup' || row.kind === 'destination')
        marker.bindTooltip(kindLabels[row.kind], { permanent: true, direction: 'top', offset: [0, -12] })
      marker.on('click', () => onPinSelect?.(row.id))
      pins.current.set(row.id, marker)
      marker.on('dragend', () => {
        const position = marker.getLatLng().wrap()
        onSelect?.({ latitude: position.lat, longitude: position.lng })
      })
      markers.addLayer(marker)
    })
    if (route && route.length > 1)
      markers.addLayer(L.polyline(route.map(routePosition), { color: '#146b55', weight: 6, dashArray: '11 9' }))
    if (rows.length > 1)
      instance.fitBounds(
        L.latLngBounds(rows.map(routePosition)),
        { padding: route ? [48, 48] : [24, 24], maxZoom: 14 },
      )
    else if (rows.length === 1)
      instance.setView(
        [rows[0].latitude, rows[0].longitude],
        Math.max(instance.getZoom(), 13),
      )
    const click = (event: L.LeafletMouseEvent) => {
      const position = event.latlng.wrap()
      if (Math.abs(position.lat) > 90) {
        setMapError(true)
        return
      }
      setMapError(false)
      onSelect?.({ latitude: position.lat, longitude: position.lng })
    }
    if (onSelect) instance.on('click', click)
    return () => {
      instance.off('click', click)
    }
  }, [points, selected, onSelect, reference, onPinSelect, route])

  useEffect(() => {
    const instance = map.current
    if (!instance) return
    if (!vehicle) {
      truck.current?.remove()
      truck.current = null
      return
    }
    const origin = route?.[0]?.longitude
    const longitude = origin === undefined ? vehicle.longitude : origin + ((vehicle.longitude - origin + 540) % 360) - 180
    const position: L.LatLngTuple = [vehicle.latitude, longitude]
    const icon = L.divIcon({
      className: `logistics-truck${vehicle.simulated ? ' logistics-truck-demo' : ''}`,
      iconSize: [36, 36], iconAnchor: [18, 18],
      html: '<span aria-hidden="true"></span><i aria-hidden="true"></i>',
    })
    const label = document.createElement('span')
    label.textContent = vehicle.label
    if (truck.current) {
      truck.current.setLatLng(position).setIcon(icon).setTooltipContent(label)
    } else {
      truck.current = L.marker(position, { icon, title: vehicle.label, alt: vehicle.label, zIndexOffset: 1000 })
        .bindTooltip(label, { direction: 'top', offset: [0, -12] }).addTo(instance)
      if (!route?.length) instance.setView(position, 13)
    }
    truck.current.getElement()?.setAttribute('aria-label', vehicle.label)
  }, [vehicle, route])

  useEffect(() => {
    if (!highlightedId) return
    const marker = pins.current.get(highlightedId)
    if (marker) marker.openPopup()
  }, [highlightedId, points, reference])

  return (
    <div className="pm-map-wrap">
      <div className="pm-map-controls">
        <button
          type="button"
          aria-pressed={basemap}
          onClick={() => {
            setTileError(false)
            consent.setEnabled(!consent.getSnapshot())
          }}
        >
          {basemap ? 'Hide basemap' : 'Load basemap'}
        </button>
        <small>
          Loading the basemap shares the viewed map area with the tile provider.
        </small>
        {vehicle && <button type="button" onClick={() => {
          const marker = truck.current
          if (marker) map.current?.panTo(marker.getLatLng())
        }}>Center shipment</button>}
      </div>
      <div
        ref={node}
        className="pm-map-canvas"
        role="region"
        aria-label={route ? 'Shipment route map' : onSelect ? 'Location picker map' : 'Location overview map'}
      />
      {tileError && (
        <p role="status" className="pm-feedback">
          Map tiles are unavailable. Pins and coordinates are still available.
        </p>
      )}
      {mapError && <p role="status">Choose a point within WGS84 bounds.</p>}
    </div>
  )
}
