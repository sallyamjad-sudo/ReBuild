import { useState, type FormEvent } from 'react'
import type { Material } from '../Inventory/inventory-api'
import { query } from '../Projects/api'
import { useMutation, useQuery, type Access } from '../Projects/project-hooks'
import ItemEditor from './ItemEditor'
import MatchingResults from './MatchingResults'
import { displayError, exactQuantity, type Destination, type Item, type Priority, type Request } from './matching-model'
import './matching.css'

const requestsPath = '/material-requests'

function RequestForm({ access, site, request, saved, close }: {
  access: Access; site: Destination; request?: Request; saved: (request: Request) => void; close: () => void
}) {
  const [priority, setPriority] = useState<Priority>(request?.priority ?? 'NORMAL')
  const [date, setDate] = useState(request?.requiredByDate?.slice(0, 10) ?? '')
  const [notes, setNotes] = useState(request?.notes ?? '')
  const mutation = useMutation(access)
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void mutation.submit<Request>(request ? `${requestsPath}/${request.id}` : requestsPath, request ? 'PATCH' : 'POST', {
      ...(request ? {} : { companyId: site.project.company.id, projectId: site.project.id, siteId: site.id }),
      priority, requiredByDate: date || null, notes: notes.trim() || null,
    }, saved)
  }
  return <form className="mm-form" onSubmit={submit}>
    <div className="mm-columns">
      <label>Priority<select value={priority} onChange={event => setPriority(event.target.value as Priority)}>
        <option value="LOW">Low</option><option value="NORMAL">Normal</option><option value="HIGH">High</option><option value="URGENT">Urgent</option>
      </select></label>
      <label>Required by<input type="date" value={date} onChange={event => setDate(event.target.value)} /></label>
    </div>
    <label>Request notes<textarea value={notes} onChange={event => setNotes(event.target.value)} /></label>
    {mutation.error != null && <p role="alert">{displayError(mutation.error)}</p>}
    <div className="mm-actions"><button disabled={mutation.busy} type="submit">{request ? 'Save changes' : 'Create draft'}</button>
      <button disabled={mutation.busy} type="button" onClick={close}>Cancel</button></div>
  </form>
}

function RequestDetails({ access, site, id, initialItem, revision, refresh }: {
  access: Access; site: Destination; id: string; initialItem?: string; revision: number; refresh: () => void
}) {
  const path = `${requestsPath}/${id}`
  const detail = useQuery<Request>(access, path, revision, { keepDataOnRefresh: true })
  const [editing, editRequest] = useState(false)
  const [itemEditor, editItem] = useState<'new' | Item>()
  const [itemId, setItemId] = useState(initialItem ?? '')
  const [savedMessage, message] = useState('')
  const mutation = useMutation(access)
  const request = detail?.data
  const draft = request?.status === 'DRAFT'
  const canEdit = draft && site.capabilities.includes('material_requests.update')
  const canSubmit = draft && site.capabilities.includes('material_requests.submit')
  const catalog = useQuery<Material[]>(access, canEdit ? '/materials' : undefined)
  if (detail?.error != null) return <p role="alert">{displayError(detail.error)}</p>
  if (!request) return <p role="status">Loading request…</p>
  const selectedItem = request.materialRequestItems.find(item => item.id === itemId) ?? request.materialRequestItems[0]
  const matchingOpen = ['SUBMITTED', 'PARTIALLY_FULFILLED'].includes(request.status)
  const matchingAccess = site.capabilities.some(code => ['material_matching.run', 'material_matching.read'].includes(code))
  return <>
    <section className="pm-panel">
      <div className="mm-candidate-head"><h3>{request.notes || 'Material request'}</h3><strong>{request.status.replaceAll('_', ' ')}</strong></div>
      <p>{site.name} · {request.priority.toLowerCase()} priority{request.requiredByDate ? ` · Required ${request.requiredByDate.slice(0, 10)}` : ''}</p>
      <div className="mm-actions">
        {canEdit && !editing && <button type="button" onClick={() => editRequest(true)}>Edit draft</button>}
        {canEdit && !itemEditor && <button type="button" onClick={() => editItem('new')}>Add material item</button>}
        {canSubmit && <button type="button" disabled={!request.materialRequestItems.length || mutation.busy || !!itemEditor || editing}
          onClick={() => void mutation.submit(path + '/submit', 'POST', undefined, () => { message('Request submitted.'); refresh() })}>Submit request</button>}
      </div>
      {savedMessage && <p role="status">{savedMessage}</p>}
      {mutation.error != null && <p role="alert">{displayError(mutation.error)}</p>}
      {editing && <RequestForm access={access} site={site} request={request} close={() => editRequest(false)}
        saved={() => { editRequest(false); message('Draft updated.'); refresh() }} />}
      {!request.materialRequestItems.length ? <p>No material items.</p> : <ul className="mm-history">
        {request.materialRequestItems.map(item => <li key={item.id}>
          <button type="button" aria-pressed={item.id === selectedItem?.id} onClick={() => setItemId(item.id)}>
            {item.material?.name ?? 'Material'} · {exactQuantity(item.requestedQuantity, item.unit)}{item.singleBatchOnly && ' · Single batch'}
          </button>
          {canEdit && <button type="button" aria-label={`Edit ${item.material?.name ?? 'material item'}`} onClick={() => editItem(item)}>Edit</button>}
        </li>)}
      </ul>}
      {itemEditor && canEdit && (catalog?.error != null ? <p role="alert">{displayError(catalog.error)}</p>
        : !catalog?.data ? <p role="status">Loading catalog…</p>
          : <ItemEditor key={itemEditor === 'new' ? 'new' : itemEditor.id} access={access} path={path + '/items'}
            item={itemEditor === 'new' ? undefined : itemEditor}
            materials={catalog.data.filter(material => (material.isActive && material.category.isActive) ||
              (itemEditor !== 'new' && itemEditor.materialId === material.id))}
            cancel={() => editItem(undefined)} saved={() => { editItem(undefined); message('Material item saved.'); refresh() }} />)}
    </section>
    {selectedItem && matchingOpen && (matchingAccess
      ? <MatchingResults key={selectedItem.id} access={access} item={selectedItem} capabilities={site.capabilities} />
      : <p role="status">You don’t have matching access for this request.</p>)}
  </>
}

function SiteWorkspace({ access, site, target }: { access: Access; site: Destination; target?: { id: string; item?: string } }) {
  const [selected, select] = useState(target?.id ?? '')
  const [creating, create] = useState(false)
  const [revision, setRevision] = useState(0)
  const refresh = () => setRevision(value => value + 1)
  const canRead = site.capabilities.includes('material_requests.read')
  const canCreate = site.capabilities.includes('material_requests.create') &&
    site.status === 'ACTIVE' && site.project.status === 'ACTIVE'
  const requests = useQuery<Request[]>(access, canRead
    ? requestsPath + query({ companyId: site.project.company.id, projectId: site.project.id }) : undefined,
  revision, { keepDataOnRefresh: true })
  const siteRequests = requests?.data?.filter(request => request.siteId === site.id)
  const active = siteRequests?.some(request => request.id === selected) ? selected : siteRequests?.[0]?.id
  return <>
    <section className="pm-panel">
      <div className="mm-candidate-head"><h2>Material requests</h2>
        {canCreate && !creating && <button type="button" onClick={() => create(true)}>New request</button>}
      </div>
      {creating && <RequestForm access={access} site={site} close={() => create(false)} saved={request => {
        create(false); select(request.id); refresh()
      }} />}
      {!canRead ? <p>You don’t have permission to view requests at this site.</p>
        : requests?.error != null ? <p role="alert">{displayError(requests.error)}</p>
          : !siteRequests ? <p role="status">Loading requests…</p>
            : !siteRequests.length ? <p>No requests at this site.</p>
              : <label className="mm-request-picker">Request<select value={active} onChange={event => select(event.target.value)}>
                {siteRequests.map(request => <option key={request.id} value={request.id}>
                  {request.notes || `Request ${request.id.slice(0, 8)}`} · {request.status.replaceAll('_', ' ')}
                </option>)}
              </select></label>}
    </section>
    {active && <RequestDetails key={active} access={access} site={site} id={active}
      initialItem={target?.id === active ? target.item : undefined} revision={revision} refresh={refresh} />}
  </>
}

export default function MatchingWorkspace({ access }: { access: Access }) {
  const context = useQuery<Destination[]>(access, '/material-matching/context')
  const params = new URLSearchParams(globalThis.location?.search ?? '')
  const requestId = params.get('request')
  const linked = useQuery<Request>(access, /^[a-f0-9-]{36}$/i.test(requestId ?? '') ? requestsPath + '/' + requestId : undefined)
  const [company, chooseCompany] = useState('')
  const [project, chooseProject] = useState('')
  const [siteId, chooseSite] = useState('')
  const sites = context?.data ?? []
  const companies = [...new Map(sites.map(site => [site.project.company.id, site.project.company])).values()]
  const linkedSite = sites.find(site => site.id === linked?.data?.siteId)
  const companyId = company || linkedSite?.project.company.id || companies[0]?.id
  const projects = [...new Map(sites.filter(site => site.project.company.id === companyId).map(site => [site.project.id, site.project])).values()]
  const projectId = project || (linkedSite?.project.company.id === companyId ? linkedSite?.project.id : undefined) || projects[0]?.id
  const projectSites = sites.filter(site => site.project.id === projectId)
  const site = projectSites.find(entry => entry.id === (siteId || linkedSite?.id)) ?? projectSites[0]
  return <div className="mm-workspace">
    <header className="pm-heading"><div><h1>Material matching</h1><p>Find eligible stock and reserve materials for submitted requests.</p></div></header>
    {context?.error != null ? <p role="alert">{displayError(context.error)}</p>
      : !context?.data ? <p role="status">Loading authorized locations…</p>
        : !sites.length ? <section className="pm-panel"><p role="status">Your account has no material matching workspace access.</p></section>
          : <>
            <section className="pm-panel mm-filters" aria-label="Request destination">
              <label>Company<select value={companyId} onChange={event => { chooseCompany(event.target.value); chooseProject(''); chooseSite('') }}>
                {companies.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
              </select></label>
              <label>Project<select value={projectId} onChange={event => { chooseProject(event.target.value); chooseSite('') }}>
                {projects.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
              </select></label>
              <label>Site<select value={site?.id} onChange={event => chooseSite(event.target.value)}>
                {projectSites.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
              </select></label>
            </section>
            {site && <SiteWorkspace key={site.id + ':' + (linked?.data?.id ?? '')} site={site} access={access}
              target={linked?.data?.siteId === site.id && linked.data ? { id: linked.data.id, item: params.get('item') ?? undefined } : undefined} />}
          </>}
  </div>
}
