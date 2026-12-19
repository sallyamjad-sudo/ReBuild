import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Failure } from '../Projects/components'
import { useMutation, useQuery, type Access } from '../Projects/project-hooks'
import { human, tracePath, uuidPattern, when, type Page, type Scan, type Target } from './traceability-model'

const types = ['LOOKUP', 'INVENTORY_CHECK', 'INSPECTION', 'DISPATCH', 'RECEIPT', 'TRANSFER']
const shipmentType = (type: string) => ['DISPATCH', 'RECEIPT', 'TRANSFER'].includes(type)
const stopTracks = (stream?: MediaStream) => stream?.getTracks().forEach(track => track.stop())

function cameraError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') return 'Camera permission was denied. You can enter a code or scan an image.'
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') return 'No compatible camera was found.'
    if (error.name === 'NotReadableError') return 'The camera is in use or could not be opened.'
  }
  return 'The camera is unavailable. You can enter a code or scan an image.'
}

export default function TraceabilityScanner({ access, canScan, initialCode, shipmentId, operation }: {
  access: Access; canScan: boolean; initialCode?: string; shipmentId?: string; operation?: string;
}) {
  const [payload, setPayload] = useState(initialCode ?? '')
  const [scanType, setType] = useState(operation && types.includes(operation) ? operation : 'LOOKUP')
  const [shipment, setShipment] = useState(shipmentId ?? '')
  const [location, setLocation] = useState('')
  const [source, setSource] = useState(initialCode ? 'LINK' : 'MANUAL')
  const [camera, setCamera] = useState<'off' | 'starting' | 'on'>('off')
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [device, setDevice] = useState('')
  const [message, setMessage] = useState('')
  const [imageBusy, setImageBusy] = useState(false)
  const [validated, setValidated] = useState<{ key: string; result: Scan }>()
  const video = useRef<HTMLVideoElement>(null)
  const control = useRef<{ serial: number; stream?: MediaStream; frame?: number }>({ serial: 0 })
  const submission = useRef({ payload: '', key: '' })
  const mutation = useMutation(access)
  const context = useQuery<Page<Target>>(access, scanType === 'LOOKUP' || !canScan ? undefined : tracePath + '/targets?kind=STOCK&pageSize=100')
  const values = { payload: payload.trim(), source, scanType,
    shipmentId: shipmentType(scanType) ? shipment : undefined, locationId: scanType !== 'LOOKUP' && location ? location : undefined }
  const currentKey = JSON.stringify(values)
  const scan = validated?.key === currentKey ? validated.result : undefined

  useEffect(() => {
    const current = control.current
    return () => { current.serial++; stopTracks(current.stream); if (current.frame !== undefined) cancelAnimationFrame(current.frame) }
  }, [])

  function stop() {
    const current = control.current
    current.serial++
    stopTracks(current.stream)
    current.stream = undefined
    if (current.frame !== undefined) cancelAnimationFrame(current.frame)
    if (video.current) video.current.srcObject = null
    setCamera('off')
  }

  async function start() {
    if (!globalThis.isSecureContext) { setMessage('Camera access requires HTTPS or localhost.'); return }
    if (!navigator.mediaDevices?.getUserMedia) { setMessage('This browser does not provide camera access.'); return }
    if (control.current.stream) return
    const serial = ++control.current.serial
    setMessage('')
    setCamera('starting')
    try {
      const active = await navigator.mediaDevices.getUserMedia({
        audio: false, video: device ? { deviceId: { exact: device } } : { facingMode: { ideal: 'environment' } },
      })
      if (serial !== control.current.serial || !video.current) { stopTracks(active); return }
      control.current.stream = active
      video.current.srcObject = active
      await video.current.play()
      const { decoder, paint } = await import('./traceability-decoder')
      if (serial !== control.current.serial) return
      void navigator.mediaDevices.enumerateDevices()
        .then(rows => { if (serial === control.current.serial) setDevices(rows.filter(row => row.kind === 'videoinput')) })
        .catch(() => {})
      setCamera('on')
      const reader = decoder()
      const canvas = document.createElement('canvas')
      let checked = 0
      const frame = (time: number) => {
        if (serial !== control.current.serial) return
        const view = video.current
        if (!document.hidden && view?.videoWidth && time - checked >= 240) {
          checked = time
          try {
            paint(canvas, view, view.videoWidth, view.videoHeight)
            const text = reader.decodeFromCanvas(canvas).getText()
            setPayload(text.length > 100 ? '' : text)
            setSource('CAMERA')
            setMessage(text.length > 100 ? 'The scanned text is too long.' : 'Code detected. Review the context and validate it.')
            stop()
            return
          } catch { /* No supported symbol in this frame. */ }
        }
        control.current.frame = requestAnimationFrame(frame)
      }
      control.current.frame = requestAnimationFrame(frame)
    } catch (error) {
      if (serial === control.current.serial) { stop(); setMessage(cameraError(error)) }
    }
  }

  async function upload(file?: File) {
    if (!file || imageBusy) return
    stop()
    setImageBusy(true)
    setMessage('')
    try {
      const { decodeImage } = await import('./traceability-decoder')
      const text = await decodeImage(file)
      if (text.length > 100) throw new Error('The scanned text is too long.')
      setPayload(text)
      setSource('IMAGE')
      setMessage('Code detected. Review the context and validate it.')
    } catch (error) { setMessage(error instanceof Error ? error.message : 'The image could not be decoded.') }
    finally { setImageBusy(false) }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canScan || !payload.trim() || mutation.busy || (shipmentType(scanType) && !uuidPattern.test(shipment))) return
    stop()
    setValidated(undefined)
    if (submission.current.payload !== currentKey) submission.current = { payload: currentKey, key: crypto.randomUUID() }
    void mutation.submit<Scan>(tracePath + '/scans', 'POST', { ...values, requestKey: submission.current.key }, row => {
      setValidated({ key: currentKey, result: row }); setMessage(''); submission.current = { payload: '', key: '' }
    })
  }

  if (!canScan) return <section className="tr-panel"><h2>Scan</h2><p>Scan permission is required to validate identifiers.</p></section>
  const locations = Array.from(new Map((context?.data?.items ?? []).flatMap(row => row.location ? [[row.location.id, row.location] as const] : [])).values())
  return <section className="tr-panel tr-scanner">
    <div><h2>Scan material</h2><p>Read a ReBuild QR or Code 128 label.</p></div>
    <div className="tr-scan-layout">
      <div>
        <div className="tr-viewport" data-camera={camera}><video ref={video} playsInline muted aria-label="Camera viewfinder" />
          {camera !== 'on' && <span>{camera === 'starting' ? 'Opening camera…' : 'Camera off'}</span>}
        </div>
        <div className="tr-actions">
          {camera === 'off' ? <button type="button" onClick={() => void start()}>Start camera</button>
            : <button type="button" onClick={stop}>Stop camera</button>}
          {devices.length > 1 && <label>Camera<select value={device} onChange={event => { stop(); setDevice(event.target.value) }}>
            <option value="">Prefer rear camera</option>{devices.map((entry, index) => <option key={entry.deviceId} value={entry.deviceId}>{entry.label || 'Camera ' + (index + 1)}</option>)}
          </select></label>}
        </div>
        <label>Scan image<input type="file" accept="image/png,image/jpeg" disabled={imageBusy} onChange={event => {
          void upload(event.target.files?.[0]); event.target.value = ''
        }} /></label>
        {message && <p role="status">{message}</p>}
      </div>
      <form onSubmit={submit} className="tr-form">
        <label>Scanned identifier<input value={payload} required maxLength={100}
          placeholder="Enter or scan a ReBuild code" autoComplete="off" autoCapitalize="characters"
          onChange={event => { setPayload(event.target.value); setSource(source === 'WEDGE' ? source : 'MANUAL') }} /></label>
        <label>Input source<select value={source} onChange={event => setSource(event.target.value)}>
          <option value="MANUAL">Manual entry</option><option value="WEDGE">Handheld scanner</option>
          <option value="CAMERA">Camera</option><option value="IMAGE">Image</option><option value="LINK">Workspace link</option>
        </select></label>
        <label>Validate for<select value={scanType} onChange={event => { setLocation(''); setType(event.target.value) }}>
          {types.map(type => <option key={type} value={type}>{human(type)}</option>)}
        </select></label>
        {shipmentType(scanType) && <label>Shipment reference<input value={shipment} required onChange={event => setShipment(event.target.value.trim())}
          placeholder="Open from a shipment or enter its identifier" /></label>}
        {scanType !== 'LOOKUP' && !!locations.length && <label>Observed location<select value={location} onChange={event => setLocation(event.target.value)}>
          <option value="">Use identifier or shipment context</option>{locations.map(place => <option key={place.id} value={place.id}>
            {place.projectName ? place.projectName + ' · ' : ''}{place.name}</option>)}
        </select></label>}
        <button type="submit" className="tr-primary" disabled={mutation.busy || !payload.trim() || (shipmentType(scanType) && !uuidPattern.test(shipment))}>
          {mutation.busy ? 'Validating…' : 'Validate identifier'}</button>
        {mutation.error != null && <Failure error={mutation.error} />}
      </form>
    </div>
    {scan && <section className="tr-result" role="status" data-result={scan.result}>
      <strong>{scan.result === 'SUCCESS' ? 'Validated' : human(scan.reasonCode)}</strong>
      <p>{scan.message}</p>
      {scan.identifier && <p>{scan.identifier.material.name} · Batch {scan.identifier.batchCode} · {human(scan.identifier.kind)}</p>}
      {scan.warnings.map(warning => <p key={warning}>{warning}</p>)}
      <small>{when(scan.scannedAt)}</small>
      <div className="tr-actions">{scan.actions.map(action => <a key={action.href} href={action.href}>{action.label}</a>)}</div>
    </section>}
  </section>
}
