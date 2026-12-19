import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ApiError, query } from '../Projects/api'
import { Failure } from '../Projects/components'
import { useMutation, useQuery, type Access } from '../Projects/project-hooks'
import { human, name, passportHref, tracePath, when, type Code, type Kind, type Page, type SymbolType, type Target } from './traceability-model'

const apiBase = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '')
const codePath = tracePath + '/codes'
type Label = { id: string; value: string; url: string }
async function labelImage(access: Access, id: string, combined: boolean, symbol = false) {
  const response = await fetch(apiBase + codePath + '/' + id + '/label' + query({
    combined: combined ? 'true' : undefined, symbol: symbol ? 'true' : undefined,
  }), { headers: { Authorization: 'Bearer ' + access.session.accessToken } })
  if (response.status === 401) access.expire()
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { message?: string } | null
    throw new ApiError(response.status, body?.message ?? 'The label could not be downloaded.')
  }
  return response.blob()
}

export function LabelTools({ access, selected, close }: { access: Access; selected: Code[]; close: () => void }) {
  const [combined, setCombined] = useState(false)
  const [previews, setPreviews] = useState<Label[]>([])
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  useEffect(() => () => { previews.forEach(label => URL.revokeObjectURL(label.url)) }, [previews])
  async function prepare() {
    if (pending.current || !selected.length) return
    pending.current = true
    setBusy(true); setError(undefined)
    const loaded: Label[] = []
    try {
      for (const entry of selected) {
        const blob = await labelImage(access, entry.id, combined)
        loaded.push({ id: entry.id, value: entry.value, url: URL.createObjectURL(blob) })
      }
      setPreviews(loaded)
    } catch (failure) {
      loaded.forEach(label => URL.revokeObjectURL(label.url))
      setError(failure)
    } finally { pending.current = false; setBusy(false) }
  }
  async function downloadSymbol(entry: Code) {
    if (pending.current) return
    pending.current = true
    setBusy(true); setError(undefined)
    try {
      const url = URL.createObjectURL(await labelImage(access, entry.id, false, true))
      const link = document.createElement('a')
      link.href = url; link.download = entry.value + '.png'
      document.body.append(link); link.click(); link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1500)
    } catch (failure) { setError(failure) }
    finally { pending.current = false; setBusy(false) }
  }
  return <section className="tr-panel tr-labels" aria-label="Printable labels">
    <div className="tr-heading"><h2>Labels</h2><button type="button" disabled={busy} onClick={close}>Close</button></div>
    <div className="tr-actions">
      <label className="tr-check"><input type="checkbox" checked={combined} disabled={busy}
        onChange={event => { setCombined(event.target.checked); setPreviews([]) }} />Combine QR and barcode</label>
      <button type="button" onClick={() => void prepare()} disabled={busy || !selected.length}>{busy ? 'Preparing…' : 'Preview selected labels'}</button>
      {previews.length > 0 && <button type="button" className="tr-primary" onClick={() => window.print()}>Print labels</button>}
      {selected.length === 1 && <button type="button" disabled={busy} onClick={() => void downloadSymbol(selected[0])}>Download symbol PNG</button>}
    </div>
    {!!previews.length && <div className="tr-print-grid">
      {previews.map(label => <figure key={label.id}><img src={label.url} alt={'Printable ReBuild label ' + label.value} />
        <figcaption><a download={label.value + '.svg'} href={label.url}>Download label SVG</a></figcaption></figure>)}
    </div>}
    {error != null && <Failure error={error} />}
  </section>
}

function Generate({ access, canBulk, onSaved }: { access: Access; canBulk: boolean; onSaved: (rows: Code[]) => void }) {
  const [kind, setKind] = useState<Kind>('STOCK')
  const [type, setType] = useState<SymbolType | 'BOTH'>('QR')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [targets, setTargets] = useState<Target[]>([])
  const mutation = useMutation(access)
  const lookup = useQuery<Page<Target>>(access, tracePath + '/targets' + query({ kind, search, page }))
  const max = canBulk ? type === 'BOTH' ? 10 : 20 : 1
  const select = (row: Target) => setTargets(previous => previous.some(entry => entry.id === row.id)
    ? previous.filter(entry => entry.id !== row.id) : [...(canBulk ? previous : []), row])
  return <details className="tr-panel">
    <summary>Generate identifiers</summary>
    <form className="tr-filter" onSubmit={event => {
      event.preventDefault(); setSearch(String(new FormData(event.currentTarget).get('search') ?? '')); setPage(1)
    }}>
      <label>Target<select value={kind} onChange={event => { setKind(event.target.value as Kind); setTargets([]); setPage(1) }}>
        <option value="STOCK">Inventory stock</option><option value="BATCH">Material batch</option></select></label>
      <label>Material or batch<input type="search" name="search" /></label><button type="submit">Find targets</button>
      <label>Format<select value={type} onChange={event => { setType(event.target.value as SymbolType | 'BOTH'); setTargets([]) }}>
        <option value="QR">QR</option><option value="BARCODE">Code 128</option>{canBulk && <option value="BOTH">Both formats</option>}</select></label>
    </form>
    {lookup?.error != null ? <Failure error={lookup.error} /> : !lookup?.data ? <p role="status">Loading available targets…</p> : <>
      <fieldset className="tr-choices"><legend>Select authorized targets</legend>
        {!lookup.data.items.length && <p>No targets match.</p>}
        {lookup.data.items.map(row => {
          const chosen = targets.some(item => item.id === row.id)
          return <label key={row.id} className="tr-check">
            <input type={canBulk ? 'checkbox' : 'radio'} name={canBulk ? undefined : 'trace-target'}
              checked={chosen} disabled={mutation.busy || (canBulk && !chosen && targets.length >= max)} onChange={() => select(row)} />
            <span>{row.material.name} · {row.batchCode}{row.location && <> · {row.location.name}</>}</span>
          </label>
        })}
      </fieldset>
      <div className="tr-actions">
        <button disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
        <button disabled={!lookup.data.hasMore} onClick={() => setPage(page + 1)}>Next</button>
      </div>
    </>}
    <div className="tr-actions"><button type="button" className="tr-primary" disabled={mutation.busy || !targets.length}
      onClick={() => {
        const formats = type === 'BOTH' ? ['QR', 'BARCODE'] : [type]
        void mutation.submit<{ items: Code[] }>(codePath, 'POST', {
          items: targets.flatMap(row => formats.map(format => ({ kind: row.kind, targetId: row.id, type: format }))),
        }, data => { setTargets([]); onSaved(data.items) })
      }}>Generate {targets.length ? targets.length + ' selected' : 'identifiers'}</button>
      {!!targets.length && <button type="button" onClick={() => setTargets([])}>Clear selection</button>}
    </div>
    {mutation.error != null && <Failure error={mutation.error} />}
  </details>
}

export function CodeDetail({ access, id, canManage, canPrint, onChanged }: {
  access: Access; id: string; canManage: boolean; canPrint: boolean; onChanged: () => void;
}) {
  const [revision, refresh] = useState(0)
  const [label, setLabel] = useState(false)
  const data = useQuery<Code>(access, codePath + '/' + id, revision)
  const mutation = useMutation(access)
  const entry = data?.data
  if (data?.error != null) return <Failure error={data.error} />
  if (!entry) return <p role="status">Loading identifier…</p>
  function change(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const command = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value')
    if (command !== 'revoke' && command !== 'replace') return
    const message = command === 'replace' ? 'Issue a replacement for this target? The previous code will be revoked.' : 'Revoke this identifier? Existing scans will remain in history.'
    if (!window.confirm(message)) return
    const reason = new FormData(event.currentTarget).get('reason')
    void mutation.submit<Code>(codePath + '/' + id + '/' + command, 'POST', { reason }, value => {
      if (command === 'replace') location.assign(tracePath + '?identifier=' + value.id)
      else { setLabel(false); refresh(revision + 1); onChanged() }
    })
  }
  return <section className="tr-panel">
    <div className="tr-heading"><h2>{entry.material.name} · {entry.batchCode}</h2><span className="tr-chip">{human(entry.status)}</span></div>
    <code>{entry.value}</code>
    <p>{entry.type === 'QR' ? 'QR' : 'Code 128'} · {human(entry.kind)}{entry.location && <> · {entry.location.name}</>}</p>
    <p>Issued {when(entry.generatedAt)} {name(entry.issuedBy)}</p>
    {entry.revokedAt && <p>Revoked {when(entry.revokedAt)} {name(entry.revokedBy)} · {entry.revokeReason}</p>}
    <div className="tr-actions">
      <a href={passportHref(entry.kind, entry.targetId)}>Open material passport</a>
      {entry.status === 'ACTIVE' && canPrint && <button onClick={() => setLabel(true)}>Preview or reprint</button>}
      {entry.replacesId && <a href={tracePath + '?identifier=' + entry.replacesId}>Previous identifier</a>}
      {entry.successors?.map(row => <a key={row.id} href={tracePath + '?identifier=' + row.id}>Replacement {row.codeValue}</a>)}
    </div>
    {label && <LabelTools access={access} selected={[entry]} close={() => setLabel(false)} />}
    {canManage && !entry.successors?.length && <form className="tr-form" onSubmit={change}>
      <label>Revocation or replacement reason<textarea name="reason" maxLength={1000} required /></label>
      <div className="tr-actions">
        {entry.status === 'ACTIVE' && <button type="submit" value="revoke" disabled={mutation.busy}>Revoke</button>}
        <button type="submit" value="replace" disabled={mutation.busy}>Issue replacement</button>
      </div>
    </form>}
    {mutation.error != null && <Failure error={mutation.error} />}
  </section>
}

export default function TraceabilityCodes({ access, capabilities, initialId }: { access: Access; capabilities: Record<string, boolean>; initialId?: string }) {
  const [filters, setFilters] = useState('')
  const [page, setPage] = useState(1)
  const [revision, refresh] = useState(0)
  const [selected, setSelected] = useState<Code[]>([])
  const [print, setPrint] = useState(false)
  const [message, setMessage] = useState('')
  const data = useQuery<Page<Code>>(access, codePath + '?page=' + page + '&' + filters, revision)
  return <>
    {initialId && <CodeDetail access={access} id={initialId} canManage={capabilities.manage} canPrint={capabilities.print} onChanged={() => refresh(value => value + 1)} />}
    {capabilities.generate && <Generate access={access} canBulk={capabilities.bulk} onSaved={rows => {
      refresh(value => value + 1); setSelected(rows); setMessage(rows.length + ' identifiers ready.')
      if (capabilities.print) setPrint(true)
    }} />}
    {message && <p role="status">{message}</p>}
    {print && <LabelTools key={selected.map(row => row.id).join(':')} access={access} selected={selected} close={() => setPrint(false)} />}
    <section className="tr-panel">
      <div className="tr-heading"><h2>Codes &amp; labels</h2>
        {capabilities.print && <button disabled={!selected.length} onClick={() => setPrint(true)}>Labels ({selected.length})</button>}</div>
      <form className="tr-filter" onSubmit={event => {
        event.preventDefault()
        const next = new URLSearchParams()
        for (const [key, value] of new FormData(event.currentTarget)) if (String(value).trim()) next.set(key, String(value).trim())
        setFilters(next.toString()); setPage(1)
      }}>
        <label>Identifier, material or batch<input name="search" type="search" /></label>
        <label>Target<select name="kind"><option value="">All targets</option><option value="BATCH">Batch</option><option value="STOCK">Stock</option></select></label>
        <label>Format<select name="type"><option value="">Both</option><option value="QR">QR</option><option value="BARCODE">Code 128</option></select></label>
        <label>Status<select name="status"><option value="">All statuses</option><option value="ACTIVE">Active</option><option value="REVOKED">Revoked</option></select></label>
        <button>Apply filters</button>
      </form>
      {data?.error != null ? <Failure error={data.error} /> : !data?.data ? <p role="status">Loading codes…</p> :
        data.data.items.length ? <div className="tr-table-wrap"><table>
          <thead><tr><th>Identifier</th><th>Target</th><th>Status</th><th>Issued</th></tr></thead>
          <tbody>{data.data.items.map(row => <tr key={row.id}><td>
            {row.status === 'ACTIVE' && capabilities.print && <input type="checkbox" aria-label={'Select ' + row.value}
              checked={selected.some(item => item.id === row.id)} onChange={() => setSelected(current => current.some(item => item.id === row.id)
                ? current.filter(item => item.id !== row.id) : current.length < 20 ? [...current, row] : current)} />}
            <a href={tracePath + '?identifier=' + row.id}>{row.value}</a>
            <small>{row.type === 'QR' ? 'QR' : 'Code 128'}</small></td>
            <td>{row.material.name}<small>{row.batchCode}{row.location && <> · {row.location.name}</>}</small></td>
            <td><span className="tr-chip" data-status={row.status}>{human(row.status)}</span></td><td>{when(row.generatedAt)}</td></tr>)}</tbody>
        </table></div> : <p>No identifiers match the filters.</p>}
      <div className="tr-actions">
        <button disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
        <button disabled={!data?.data?.hasMore} onClick={() => setPage(page + 1)}>Next</button>
      </div>
    </section>
  </>
}
