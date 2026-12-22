import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Failure } from '../Projects/components'
import { useMutation, useQuery, type Access } from '../Projects/project-hooks'
import { EvidenceGallery, EvidenceUpload } from './damage-evidence'
import {
  amount, byCondition, isWaste, label, person, time, timelineLabels,
  type Assessment, type CaseDetail, type Operation,
} from './damage-model'

type Action = { action: string; [key: string]: unknown }
type Save = (action: Action, onSaved?: () => void) => void

export default function DamageCase({ access, id }: { access: Access; id: string }) {
  const result = useQuery<CaseDetail>(access, '/damage-waste/reports/' + id)
  const [updated, setUpdated] = useState<CaseDetail>()
  const [saved, setSaved] = useState('')
  const mutation = useMutation(access)
  const request = useRef({ payload: '', key: '' })
  const detail = updated ?? result?.data
  useEffect(() => {
    if (detail && location.hash)
      document.getElementById(location.hash.slice(1))?.scrollIntoView()
  }, [detail?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  function save(action: Action, onSaved?: () => void) {
    const payload = JSON.stringify(action)
    if (payload !== request.current.payload) request.current = { payload, key: crypto.randomUUID() }
    setSaved('')
    void mutation.submit<CaseDetail>('/damage-waste/reports/' + id + '/actions', 'POST',
      { ...action, requestKey: request.current.key }, value => {
        setUpdated(value)
        request.current = { payload: '', key: '' }
        setSaved(label(action.action) + ' saved.')
        onSaved?.()
      })
  }
  if (result?.error) return <Failure error={result.error} />
  if (!detail) return <p role="status">Loading damage case…</p>
  return <DamageCaseView access={access} detail={detail} busy={mutation.busy} error={mutation.error}
    saved={saved} save={save} onSaved={setUpdated} />
}

export function DamageCaseView({ access, detail, busy, error, saved, save, onSaved }: {
  access: Access; detail: CaseDetail; busy: boolean; error?: unknown; saved?: string;
  save: Save; onSaved: (detail: CaseDetail) => void;
}) {
  const id = detail.id
  const capabilities = detail.capabilities
  return <>
    <div className="dw-case-nav"><a href="/damage-waste">← Damage &amp; Waste</a><span>{detail.code}</span></div>
    <header className="dw-heading">
      <div><h1>{detail.material}</h1><p>{detail.materialCode} · Batch {detail.batchCode} · {detail.projectName} · {detail.locationName}</p></div>
      <span className="dw-status" data-state={detail.status}>{label(detail.status)}</span>
    </header>
    <nav className="dw-tabs" aria-label="Case sections">
      <a href="#assessments">Assessments</a><a href="#recovery">Recovery</a><a href="#waste">Waste &amp; disposal</a>
      <a href="#impacts">Reservations</a><a href="#history">History</a>
    </nav>
    {error != null && <div className="dw-mutation-feedback"><Failure error={error} /></div>}
    {saved && <p className="dw-mutation-feedback" role="status">{saved}</p>}
    <div className="dw-kpis">
      <div className="dw-kpi"><span>Reported</span><strong>{amount(detail.reportedQuantity, detail.unit)}</strong></div>
      <div className="dw-kpi"><span>Assessed</span><strong>{amount(detail.assessedQuantity, detail.unit)}</strong></div>
      <div className="dw-kpi"><span>Unresolved</span><strong>{amount(detail.remaining, detail.unit)}</strong></div>
      <div className="dw-kpi"><span>Held by case</span><strong>{amount(detail.heldQuantity, detail.unit)}</strong></div>
    </div>
    <section className="dw-panel">
      <div className="dw-heading dw-compact"><h2>{label(detail.reason)}</h2><small>{person(detail.reportedBy)} · {time(detail.reportedAt)}</small></div>
      <p>{detail.description}</p>
      <small>Current stock · {amount(detail.balances.usableQuantity, detail.unit)} usable · {amount(detail.balances.quarantinedQuantity, detail.unit)} quarantined · {amount(detail.balances.damagedQuantity, detail.unit)} damaged</small>
      {detail.receipt && <p>Linked to a confirmed damaged transfer receipt.</p>}
      {detail.inspectionId && <p><a href={'/inventory?tab=inspections&stockId=' + detail.inventoryStockId}>View linked inventory inspection</a></p>}
      {!detail.managed && <p className="dw-warning">This historical report has no verified condition ownership.</p>}
      {detail.status === 'REPORTED' && <div className="dw-actions">
        {capabilities.assess && <button className="dw-primary" disabled={busy} onClick={() => save({ action: 'START_INSPECTION' })}>Start inspection</button>}
        {capabilities.report && !detail.receipt && <ActionForm labelText="Cancel report" action="CANCEL_REPORT"
          fields={[{ key: 'reason', title: 'Cancellation reason', required: true }]} busy={busy} save={save} confirm="Cancel this report and release its hold? Stock will stay in its current condition." />}
      </div>}
      {capabilities.upload && capabilities.report && <EvidenceUpload access={access} report={id} stage="INITIAL" onSaved={onSaved} />}
    </section>
    <EvidenceGallery access={access} detail={detail} />
    <section className="dw-panel" id="assessments">
      <h2>Technical assessments</h2>
      {!detail.assessments.length && <p>No technical assessments recorded.</p>}
      {detail.assessments.map(assessment => <article className="dw-assessment" key={assessment.id}>
        <div className="dw-heading dw-compact"><h3>{label(assessment.condition)} · {amount(assessment.assessedQuantity, detail.unit)}</h3>
          <span>{amount(assessment.available, detail.unit)} available for outcomes</span></div>
        <small>{person(assessment.assessedBy)} · {time(assessment.assessedAt)}</small>
        <p>{assessment.findings}</p>
        {assessment.recommendations && <p><strong>Recommendations</strong> {assessment.recommendations}</p>}
        {assessment.restrictions && <p><strong>Restrictions</strong> {assessment.restrictions}</p>}
        {assessment.alternativeApplication && <p><strong>Approved application</strong> {assessment.alternativeApplication}</p>}
        <p><strong>Permitted outcomes</strong> {assessment.permittedOperations.map(label).join(', ') || 'Unavailable'}</p>
        {capabilities.upload && capabilities.assess &&
          <EvidenceUpload access={access} report={id} operationId={assessment.id} stage="ASSESSMENT" onSaved={onSaved} />}
        <DecisionOptions assessment={assessment} detail={detail} save={save} busy={busy} />
      </article>)}
      {capabilities.assess && detail.status === 'UNDER_INSPECTION' && <AssessmentForm save={save} busy={busy} unit={detail.unit} />}
    </section>
    <section className="dw-panel" id="recovery"><h2>Recovery</h2>
      {detail.assessments.some(assessment => assessment.materialRecoverys.length)
        ? detail.assessments.flatMap(assessment => assessment.materialRecoverys.map(operation =>
          <OperationCard key={operation.id} detail={detail} operation={operation} access={access} busy={busy} save={save} onSaved={onSaved} />))
        : <p>No recovery operations proposed.</p>}
    </section>
    <section className="dw-panel" id="waste"><h2>Waste &amp; disposal</h2>
      {detail.assessments.some(assessment => assessment.wasteRecords.length)
        ? detail.assessments.flatMap(assessment => assessment.wasteRecords.map(operation =>
          <OperationCard key={operation.id} detail={detail} operation={operation} access={access} busy={busy} save={save} onSaved={onSaved} />))
        : <p>No recycling or disposal operations proposed.</p>}
    </section>
    <section className="dw-panel" id="impacts">
      <h2>Reservation impact</h2>
      {!detail.impacts.length ? <p>No reservations were reduced by this case.</p> : <ul className="dw-history">
        {detail.impacts.map(row => <li key={row.id}>
          <strong>{amount(row.quantity, detail.unit)} released{row.projectName ? ' · ' + row.projectName : ''}</strong>
          <small>Originally {amount(row.previousQuantity, detail.unit)} · {label(row.status)}</small>
          {row.requestId && row.requestItemId && <a href={'/material-matching?request=' + row.requestId + '&item=' + row.requestItemId}>
            {row.canMatch ? 'Open request and find replacement stock' : 'Open material request'}</a>}
        </li>)}
      </ul>}
    </section>
    <section className="dw-panel" id="history">
      <h2>Lifecycle history</h2>
      {!detail.timeline.length ? <p>No lifecycle events recorded.</p> : <ol className="dw-history dw-timeline">
        {detail.timeline.map(event => <li key={event.id}>
          <strong>{timelineLabels[event.type] ?? label(event.type)}{event.quantity !== null ? ' · ' + amount(event.quantity, detail.unit) : ''}</strong>
          <small>{person(event.actor)} · {time(event.occurredAt)}</small>
          {event.details?.reason && <p>{event.details.reason}</p>}
          {event.details?.notes && <p>{event.details.notes}</p>}
          {!!event.details?.movementIds?.length && <a href="#stock-ledger">{event.details.movementIds.length} inventory movements</a>}
        </li>)}
      </ol>}
      {!!detail.movements.length && <details id="stock-ledger"><summary>Stock ledger · {detail.movements.length} movements</summary>
        <ul>{detail.movements.map(row => <li key={row.id}>{label(row.movementType)} · {row.sourceLocationId ? 'Out' : 'In'} · {label(row.condition)} · {amount(row.quantity, detail.unit)}</li>)}</ul>
      </details>}
    </section>
  </>
}

type Field = { key: string; title: string; required?: boolean; numeric?: boolean }
function ActionForm({ labelText, action, fields = [], busy, save, operationId, confirm }: {
  labelText: string; action: string; fields?: Field[]; busy: boolean; save: Save; operationId?: string; confirm?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  return <>
    <button type="button" disabled={busy} onClick={() => {
      if (fields.length || confirm) dialog.current?.showModal()
      else save({ action, operationId })
    }}>{labelText}</button>
    <dialog ref={dialog} className="dw-dialog">
      <form className="dw-form" onSubmit={event => {
        event.preventDefault()
        if (!event.currentTarget.reportValidity()) return
        const values = Object.fromEntries(new FormData(event.currentTarget))
        save({ action, operationId, ...values })
        dialog.current?.close()
      }}>
        <h3>{labelText}</h3>
        {confirm && <p>{confirm}</p>}
        {fields.map(field => <label key={field.key}>{field.title}
          {field.numeric ? <input name={field.key} required={field.required} inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,3})?" />
            : <textarea name={field.key} required={field.required} maxLength={4000} />}</label>)}
        <div className="dw-actions">
          <button type="submit" className="dw-primary" disabled={busy}>Confirm</button>
          <button type="button" onClick={() => dialog.current?.close()}>Back</button>
        </div>
      </form>
    </dialog>
  </>
}

function AssessmentForm({ save, busy, unit }: { save: Save; busy: boolean; unit: string }) {
  const [condition, setCondition] = useState('RECOVERABLE')
  const [error, setError] = useState('')
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const operations = data.getAll('operations')
    if (!operations.length) { setError('Select at least one technically permitted outcome.'); return }
    setError('')
    save({ ...Object.fromEntries(data), action: 'ASSESS', condition, operations,
      reuseCleared: data.get('reuseCleared') === 'on' }, () => form.reset())
  }
  return <details className="dw-form-drawer">
    <summary>Add a technical assessment</summary>
    <form className="dw-form" onSubmit={submit}>
      <label>Condition<select value={condition} onChange={event => setCondition(event.target.value)}>
        {Object.keys(byCondition).map(value => <option key={value} value={value}>{label(value)}</option>)}
      </select></label>
      <label>Assessed quantity ({unit})<input name="quantity" inputMode="decimal" required pattern="[0-9]+(\.[0-9]{1,3})?" /></label>
      <label>Technical findings<textarea name="findings" required maxLength={4000} /></label>
      <label>Recommendations and verification instructions<textarea name="recommendations" maxLength={4000} /></label>
      <fieldset key={condition}><legend>Permitted outcomes</legend>{byCondition[condition].map(option =>
        <label key={option} className="dw-check"><input type="checkbox" name="operations" value={option} />{label(option)}</label>)}</fieldset>
      {byCondition[condition].some(option => !isWaste(option)) && <label className="dw-check"><input type="checkbox" name="reuseCleared" />I authorize technical reuse under the documented findings and restrictions.</label>}
      <label>Application restrictions<textarea name="restrictions" maxLength={4000} /></label>
      {byCondition[condition].includes('ALTERNATIVE_USE') && <label>Approved alternative application<input name="alternativeApplication" maxLength={4000} /></label>}
      {error && <p role="alert">{error}</p>}
      <button className="dw-primary" disabled={busy}>Record assessment</button>
    </form>
  </details>
}

function DecisionOptions({ assessment, detail, save, busy }: {
  assessment: Assessment; detail: CaseDetail; save: Save; busy: boolean;
}) {
  const eligible = assessment.eligibleOptions
  const savedComparison = assessment.decisionRuns[0]
  const latest = savedComparison?.eligibilityCurrent ? savedComparison : undefined
  const [selected, select] = useState('')
  const type = eligible.includes(selected) ? selected : eligible[0]
  const canPropose = detail.capabilities.propose && Number(assessment.available) > 0
  return <>
    {savedComparison && !latest && <p role="status">
      The saved comparison used earlier eligibility.
      {eligible.length > 0 && <> Current eligible outcomes include {eligible.map(label).join(', ')}.</>}
      {canPropose && ' Run a fresh comparison to update the results.'}
    </p>}
    {latest && <div className="dw-decision">
      <h4>Latest comparison · {latest.currency}</h4>
      <div className="dw-options dw-decision-options">{latest.result.options.map(option => <article key={option.option} data-excluded={!!option.excluded}>
        <strong>{label(option.option)}</strong>
        {option.rank === 1 && <span className="dw-status" data-state="VERIFIED">Recommended</span>}
        {option.rank !== null && option.rank > 1 && <small>Rank {option.rank}</small>}
        <p>{option.explanation}</p>
        {!option.excluded && <dl>
          <dt>Estimated cost</dt><dd>{amount(option.cost, latest.currency)}</dd>
          <dt>Estimated benefit</dt><dd>{amount(option.value, latest.currency)}</dd>
          <dt>Estimated net</dt><dd>{amount(option.net, latest.currency)}</dd>
          <dt>{option.option === 'DISPOSAL' ? 'Quantity disposed' : 'Recovered or diverted'}</dt><dd>{amount(option.quantity, detail.unit)}</dd>
        </dl>}
        {!option.excluded && !!option.missing.length && <small>Missing {option.missing.join(', ')}</small>}
      </article>)}</div>
    </div>}
    {canPropose && <details className="dw-form-drawer">
      <summary>Compare technically eligible options</summary>
      <form className="dw-form" onSubmit={event => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        save({ action: 'COMPARE', assessmentId: assessment.id, quantity: data.get('quantity'), currency: data.get('currency'),
          estimates: Object.fromEntries(eligible.map(option => [option, Object.fromEntries(
            ['cost', 'value', 'quantity'].map(key => [key, data.get(option + '.' + key)]),
          )])) })
      }}>
        <label>Comparison quantity ({detail.unit})<input name="quantity" defaultValue={assessment.available} required inputMode="decimal" /></label>
        <label>Currency code<input name="currency" defaultValue={savedComparison?.currency} required pattern="[A-Z]{3}" placeholder="ILS" /></label>
        <div className="dw-options">{eligible.map(option => <fieldset key={option}>
          <legend>{label(option)}</legend>
          <label>Incremental cost<input name={option + '.cost'} inputMode="decimal" /></label>
          {option !== 'DISPOSAL' && <>
            <label>{option === 'RECYCLING' ? 'Expected proceeds' : 'Estimated replacement or reuse value'}<input name={option + '.value'} inputMode="decimal" /></label>
            <label>Expected quantity ({detail.unit})<input name={option + '.quantity'} inputMode="decimal" /></label>
          </>}
        </fieldset>)}</div>
        <button disabled={busy}>Compare estimates</button>
      </form>
    </details>}
    {canPropose && type && <details className="dw-form-drawer">
      <summary>Propose an outcome</summary>
      <form className="dw-form" onSubmit={event => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        const quantity = data.get('quantity')
        const currency = data.get('currency')
        const waste = isWaste(type)
        save({
          action: waste ? 'PROPOSE_WASTE' : 'PROPOSE_RECOVERY', assessmentId: assessment.id,
          type, quantity, currency, estimatedCost: data.get('estimatedCost'),
          ...(latest && Number(latest.quantity) === Number(quantity) && latest.currency === currency
            ? { decisionRunId: latest.id, selectionReason: data.get('selectionReason') } : {}),
          ...(waste ? { reason: data.get('reason'), estimatedProceeds: data.get('estimatedProceeds'), handlingDetails: data.get('handlingDetails') }
            : { notes: data.get('notes') }),
        })
      }}>
        <label>Outcome<select value={type} onChange={event => select(event.target.value)}>
          {eligible.map(option => <option key={option} value={option}>{label(option)}</option>)}</select></label>
        <label>Quantity ({detail.unit})<input name="quantity" defaultValue={assessment.available} required inputMode="decimal" /></label>
        <label>Currency code<input name="currency" defaultValue={latest?.currency} required pattern="[A-Z]{3}" placeholder="ILS" /></label>
        <label>Estimated cost<input name="estimatedCost" inputMode="decimal" /></label>
        {!!latest?.result.recommended.length && !latest.result.recommended.includes(type) &&
          <label>Reason for selecting this option<textarea name="selectionReason" required maxLength={4000} /></label>}
        {isWaste(type) ? <>
          <label>Reason<textarea name="reason" required maxLength={4000} /></label>
          <label>Handling details<textarea name="handlingDetails" maxLength={4000} /></label>
          {type === 'RECYCLING' && <label>Expected proceeds<input name="estimatedProceeds" inputMode="decimal" /></label>}
        </> : <label>Recovery notes<textarea name="notes" maxLength={4000} /></label>}
        <button className="dw-primary" disabled={busy}>Propose {isWaste(type) ? 'waste handling' : 'recovery'}</button>
      </form>
    </details>}
  </>
}


function OperationCard({ detail, operation, access, busy, save, onSaved }: {
  detail: CaseDetail; operation: Operation; access: Access; busy: boolean; save: Save; onSaved: (detail: CaseDetail) => void;
}) {
  const type = operation.recoveryType ?? operation.wasteType ?? 'OTHER'
  const waste = isWaste(type)
  const capabilities = detail.capabilities
  const operationId = operation.id
  const reasonField = [{ key: 'reason', title: 'Reason', required: true }]
  const actualCost = { key: 'actualCost', title: 'Actual cost' + (operation.currency ? ' (' + operation.currency + ')' : ''), numeric: true }
  const evidence = (stage: string) => detail.evidence.some(entry => entry.stage === stage &&
    (entry.recoveryId === operationId || entry.wasteId === operationId))
  return <article className="dw-operation">
    <div className="dw-heading dw-compact">
      <h3>{label(type)} · {amount(operation.quantity, detail.unit)}</h3>
      <span className="dw-status" data-state={operation.status}>{label(operation.status)}</span>
    </div>
    <dl>
      <dt>Estimated cost</dt><dd>{amount(operation.estimatedCost, operation.currency ?? '')}</dd>
      <dt>Actual cost</dt><dd>{amount(operation.actualCost, operation.currency ?? '')}</dd>
      {type === 'RECYCLING' && <>
        <dt>Estimated proceeds</dt><dd>{amount(operation.estimatedProceeds ?? null, operation.currency ?? '')}</dd>
        <dt>Actual proceeds</dt><dd>{amount(operation.actualProceeds ?? null, operation.currency ?? '')}</dd>
      </>}
      {operation.verifiedQuantity && <><dt>Verified</dt><dd>{amount(operation.verifiedQuantity, detail.unit)} · {person(operation.verifiedBy)}</dd></>}
      {operation.completedAt && <><dt>Completed</dt><dd>{time(operation.completedAt)} · {person(operation.completedBy)}</dd></>}
    </dl>
    {operation.intendedApplication && <p className="dw-warning">Restricted application · {operation.intendedApplication}. Material is held outside usable stock.</p>}
    {operation.notes && <p>{operation.notes}</p>}
    {operation.verificationNotes && <p>Verification · {operation.verificationNotes}</p>}
    {operation.reason && <p>{operation.reason}</p>}
    {operation.handlingDetails && <p>{operation.handlingDetails}</p>}
    {operation.approvalRequest && <a href={'/approvals/requests/' + operation.approvalRequest.id}>Approval · {label(operation.approvalRequest.status)}</a>}
    {waste ? <>
      {operation.status === 'APPROVED' && capabilities.completeWaste && <>
        {capabilities.upload && <EvidenceUpload access={access} report={detail.id} operationId={operationId} stage="WASTE_COMPLETION" onSaved={onSaved} />}
        <div className="dw-actions">
          <ActionForm labelText="Confirm physical removal" action="COMPLETE_WASTE" operationId={operationId} busy={busy || (capabilities.evidence && !evidence('WASTE_COMPLETION'))}
            save={save} confirm={'Confirm that ' + amount(operation.quantity, detail.unit) + ' has physically left inventory.'}
            fields={[actualCost, ...(type === 'RECYCLING' ? [{ key: 'actualProceeds', title: 'Actual proceeds', numeric: true }] : []),
              { key: 'handlingDetails', title: 'Completion details', required: true }]} />
          <ActionForm labelText="Cancel waste operation" action="CANCEL_WASTE" operationId={operationId} busy={busy} save={save} fields={reasonField} />
        </div>
      </>}
    </> : <>
      <div className="dw-actions">
        {operation.status === 'PROPOSED' && capabilities.approveRecovery && operation.proposedById !== capabilities.actor && <>
          <ActionForm labelText="Approve recovery" action="APPROVE_RECOVERY" operationId={operationId} busy={busy} save={save} />
          <ActionForm labelText="Reject recovery" action="REJECT_RECOVERY" operationId={operationId} busy={busy} save={save} fields={reasonField} />
        </>}
        {operation.status === 'APPROVED' && capabilities.completeRecovery &&
          <ActionForm labelText="Start recovery" action="START_RECOVERY" operationId={operationId} busy={busy} save={save} />}
        {operation.status === 'PROCESSING' && capabilities.verifyRecovery && <ActionForm labelText="Record verification" action="VERIFY_RECOVERY"
          operationId={operationId} busy={busy} save={save} fields={[
            { key: 'quantity', title: 'Successfully recovered (' + detail.unit + ', enter 0 if unsuccessful)', numeric: true, required: true },
            { key: 'verificationNotes', title: 'Verification findings', required: true },
          ]} />}
        {operation.status === 'VERIFIED' && capabilities.completeRecovery &&
          <ActionForm labelText="Complete recovery" action="COMPLETE_RECOVERY" operationId={operationId} busy={busy} save={save}
            confirm="Record this verified outcome and update inventory where eligible?"
            fields={[actualCost, { key: 'notes', title: 'Completion details', required: true }]} />}
        {['PROPOSED', 'APPROVED', 'PROCESSING', 'VERIFIED'].includes(operation.status) && capabilities.completeRecovery &&
          <ActionForm labelText="Cancel recovery" action="CANCEL_RECOVERY" operationId={operationId} busy={busy} save={save} fields={reasonField} />}
      </div>
      {capabilities.upload && ((capabilities.propose && operation.status === 'PROPOSED') ||
        (capabilities.completeRecovery && ['APPROVED', 'PROCESSING'].includes(operation.status))) &&
        <EvidenceUpload access={access} report={detail.id} operationId={operationId} stage="BEFORE_RECOVERY" onSaved={onSaved} />}
      {capabilities.upload && capabilities.completeRecovery && ['PROCESSING', 'VERIFIED'].includes(operation.status) &&
        <EvidenceUpload access={access} report={detail.id} operationId={operationId} stage="AFTER_RECOVERY" onSaved={onSaved} />}
      {capabilities.upload && capabilities.verifyRecovery && operation.status === 'PROCESSING' &&
        <EvidenceUpload access={access} report={detail.id} operationId={operationId} stage="VERIFICATION" onSaved={onSaved} />}
      {detail.evidence.some(entry => entry.recoveryId === operationId) && <EvidenceGallery access={access} detail={detail} operationId={operationId} />}
    </>}
  </article>
}
