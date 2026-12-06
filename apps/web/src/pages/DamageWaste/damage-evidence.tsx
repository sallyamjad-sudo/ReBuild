import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { Access } from '../Projects/project-hooks'
import { label, person, time, type CaseDetail, type Evidence } from './damage-model'
import { evidencePath, uploadImage } from './damage-upload'

export function EvidenceUpload({ access, report, stage, operationId, onSaved }: {
  access: Access; report: string; stage: string; operationId?: string; onSaved: (detail: CaseDetail) => void;
}) {
  const [files, setFiles] = useState<{ file: File; url: string; key: string }[]>([])
  const [remaining, setRemaining] = useState<Set<string>>(new Set())
  const [progress, setProgress] = useState<number>()
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const pending = useRef(false)
  useEffect(() => () => { files.forEach(entry => URL.revokeObjectURL(entry.url)) }, [files])
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current || !remaining.size) return
    pending.current = true
    setError(undefined)
    setNotice(undefined)
    setProgress(0)
    const form = event.currentTarget
    const description = String(new FormData(form).get('description') ?? '').trim()
    try {
      let updated: CaseDetail | undefined
      for (const entry of files.filter(entry => remaining.has(entry.key))) {
        updated = await uploadImage(access, report, stage, operationId, entry.file, entry.key, setProgress, description)
        setRemaining(prior => new Set([...prior].filter(key => key !== entry.key)))
        onSaved(updated)
      }
      form.reset()
      setFiles([])
      setNotice('Evidence uploaded.')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Evidence upload failed.')
    } finally {
      setProgress(undefined)
      pending.current = false
    }
  }

  return <form className="dw-evidence-form" onSubmit={submit}>
    <fieldset disabled={progress !== undefined}>
      <legend>{label(stage)} evidence</legend>
      <label>Choose photos<input type="file" accept="image/*" capture="environment" multiple onChange={event => {
        const selection = Array.from(event.target.files ?? [])
        if (selection.length > 10) { event.target.value = ''; setFiles([]); setRemaining(new Set()); setError('Select up to 10 photos at a time.'); return }
        setError(undefined)
        const entries = selection.map(file => ({ file, url: URL.createObjectURL(file), key: crypto.randomUUID() }))
        setFiles(entries)
        setRemaining(new Set(entries.map(entry => entry.key)))
      }} /></label>
      {!!files.length && <div className="dw-gallery">{files.filter(entry => remaining.has(entry.key)).map(entry =>
        <img key={entry.key} src={entry.url} alt={'Preview of ' + entry.file.name} />)}</div>}
      <label>Description <input name="description" maxLength={1000} /></label>
      <button type="submit" disabled={!remaining.size}>Upload photos</button>
    </fieldset>
    {progress !== undefined && <progress max={100} value={progress} aria-label="Upload progress" />}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </form>
}

export function EvidencePhoto({ access, report, entry, thumbnail }: { access: Access; report: string; entry: Evidence; thumbnail?: boolean }) {
  const [image, setImage] = useState<{ url?: string; error?: boolean }>()
  const dialog = useRef<HTMLDialogElement>(null)
  const { session, expire } = access
  useEffect(() => {
    const controller = new AbortController()
    let url: string | undefined
    void fetch(evidencePath(report) + '/' + entry.id, {
      signal: controller.signal, headers: { Authorization: 'Bearer ' + session.accessToken },
    }).then(async response => {
      if (response.status === 401) expire()
      if (!response.ok) throw new Error('Image unavailable')
      const blob = await response.blob()
      if (controller.signal.aborted) return
      url = URL.createObjectURL(blob)
      setImage({ url })
    }).catch(() => { if (!controller.signal.aborted) setImage({ error: true }) })
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url) }
  }, [entry.id, expire, report, session])
  const alt = entry.description || label(entry.stage) + ' photo'
  return <figure>
    {image?.url ? <button type="button" className="dw-preview-button" aria-label={'Enlarge ' + alt} onClick={() => dialog.current?.showModal()}>
      <img src={image.url} alt={alt} />
    </button> : <p role="status">{image?.error ? 'Photo unavailable' : 'Loading photo…'}</p>}
    {!thumbnail && <figcaption>{label(entry.stage)} · {person(entry.uploadedBy)}<br />{time(entry.uploadedAt)}</figcaption>}
    <dialog ref={dialog} className="dw-lightbox">
      <form method="dialog"><button autoFocus>Close photo</button></form>
      {image?.url && <img src={image.url} alt={alt} />}
      <p>{entry.filename}</p>
    </dialog>
  </figure>
}

export function EvidenceGallery({ access, detail, operationId }: { access: Access; detail: CaseDetail; operationId?: string }) {
  const evidence = operationId ? detail.evidence.filter(entry => entry.recoveryId === operationId) : detail.evidence
  if (!detail.capabilities.evidence) return null
  return <section className="dw-panel" aria-label={operationId ? 'Before and after photographs' : 'Evidence gallery'}>
    <h3>{operationId ? 'Before and after' : 'Evidence gallery'}</h3>
    {evidence.length ? <div className="dw-gallery">{[...evidence].sort((a, b) => {
      const order = ['INITIAL', 'ASSESSMENT', 'BEFORE_RECOVERY', 'AFTER_RECOVERY', 'VERIFICATION', 'WASTE_COMPLETION']
      return order.indexOf(a.stage) - order.indexOf(b.stage)
    }).map(entry => <EvidencePhoto key={entry.id} access={access} report={detail.id} entry={entry} />)}</div> : <p>No photographs attached.</p>}
  </section>
}
