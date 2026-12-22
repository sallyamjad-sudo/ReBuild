import { useEffect, useState } from 'react'
import { ApiError } from '../Projects/api'
import { useMutation, useQuery, type Access } from '../Projects/project-hooks'
import {
  displayError, exactQuantity, modeLabel, resultLabel, resultState,
  type AiStatus, type Candidate, type Check, type Confirmation, type Item, type Mode, type Result,
} from './matching-model'

const scores: Record<string, string> = {
  technical: 'Technical', exactMaterial: 'Exact material', quantity: 'Quantity',
  location: 'Location priority', distance: 'Distance', expiry: 'Expiry', semantic: 'Semantic AI',
}
const descriptions: Record<string, string> = {
  SAME_SITE: 'Stock at the destination site', PROJECT_WAREHOUSE: 'Warehouse assigned to the receiving project',
  SAME_PROJECT_SITE: 'Stock at another site in the receiving project',
  CENTRAL_WAREHOUSE: 'Stock at the company’s central warehouse', OTHER_LOCATION: 'Stock at another permitted location',
}

function Checks({ entries }: { entries: Check[] }) {
  if (!entries.length) return <p>No category constraints or item preferences apply.</p>
  return <ul>{entries.map(check => <li key={check.code}>
    {check.name} · {check.mandatory ? 'Mandatory' : 'Preference'} · {check.passed ? 'Passed' : 'Unmet'}
    {' · '}{check.actual == null ? 'Missing' : String(check.actual)} {check.unit}
    {check.mandatory && check.baseline != null ? ` (required ${String(check.baseline)})` : ''}
  </li>)}</ul>
}

export function CandidateDetails({ candidate, unit }: { candidate: Candidate; unit: string }) {
  const { explanation, inventoryStock } = candidate
  const source = inventoryStock?.location.site ?? inventoryStock?.location.warehouse
  return <li className="mm-candidate">
    <div className="mm-candidate-head">
      <div><h4>{candidate.rank}. {inventoryStock?.batch.material.name ?? 'Material stock'}</h4>
        <p>{inventoryStock?.batch.material.code} · {explanation?.batchCode ?? inventoryStock?.batch.batchCode} · Exact material</p>
        <p>{[source?.project?.name, source?.name].filter(Boolean).join(' / ') || 'Source unavailable'}</p>
      </div>
      <strong aria-label="Match score">{candidate.matchScore} / 100</strong>
    </div>
    <p>{exactQuantity(candidate.eligibleQuantity, unit)} eligible · {exactQuantity(candidate.proposedQuantity, unit)} proposed</p>
    <details><summary>Recommendation details</summary>
      <p>{descriptions[explanation?.locationMatch ?? ''] ?? 'Historical recommendation'}</p>
      <p>Mandatory technical validation · {explanation?.mandatoryTechnicalPassed ? 'Passed' : 'Unavailable for this result'}</p>
      {explanation?.softPreference !== undefined && <p>Soft preference satisfaction · {Math.round(explanation.softPreference * 100)}%</p>}
      <Checks entries={explanation?.technicalChecks ?? []} />
      <p>Straight-line distance · {explanation?.distanceKm == null ? 'Unavailable' : `${explanation.distanceKm.toFixed(2)} km`}</p>
      <p>Batch expiry · {inventoryStock?.batch.expiresAt?.slice(0, 10) ?? 'Undated'}</p>
      {explanation?.semanticCosine != null && <p>Semantic cosine similarity · {explanation.semanticCosine.toFixed(4)}</p>}
      {explanation?.scoreBreakdown && <dl className="mm-metrics">{Object.entries(explanation.scoreBreakdown).map(([key, value]) =>
        <div key={key}><dt>{scores[key] ?? key}</dt><dd>{value}</dd></div>)}</dl>}
    </details>
  </li>
}

export function Coverage({ result, unit }: { result: Result; unit: string }) {
  return <>
    <p className="mm-mode">{modeLabel(result.metadata?.actualMode ?? 'STANDARD')} · Algorithm {result.algorithmVersion}</p>
    {result.metadata?.fallbackReason && <p role="status">Standard fallback · {result.metadata.fallbackReason}</p>}
    <dl className="mm-metrics">
      <div><dt>Requested</dt><dd>{exactQuantity(result.metadata?.originalRequestedQuantity ?? result.requestedQuantity, unit)}</dd></div>
      <div><dt>Already covered</dt><dd>{result.metadata ? exactQuantity(result.metadata.alreadyCoveredQuantity, unit) : 'Unavailable'}</dd></div>
      <div><dt>Remaining before run</dt><dd>{exactQuantity(result.requestedQuantity, unit)}</dd></div>
      <div><dt>Proposed</dt><dd>{exactQuantity(result.proposedCoveredQuantity, unit)}</dd></div>
      <div><dt>Uncovered</dt><dd>{exactQuantity(result.remainingQuantity, unit)}</dd></div>
      {result.metadata && <div><dt>Coverage</dt><dd>{result.metadata.coveragePercentage}%</dd></div>}
    </dl>
  </>
}

function Comparison({ standard, aiAssisted, unit }: { standard: Result; aiAssisted: Result; unit: string }) {
  const aiByStock = new Map(aiAssisted.matchCandidates.map(candidate => [candidate.inventoryStockId, candidate]))
  return <section className="pm-panel">
    <h3>Mode comparison</h3>
    <p>Preview from one inventory snapshot. Select a mode and run matching to save an operational result.</p>
    <div className="mm-columns">{[standard, aiAssisted].map(result =>
      <section key={result.metadata?.requestedMode}>
        <h4>{modeLabel(result.metadata?.requestedMode ?? 'STANDARD')}</h4>
        <p>{resultLabel[result.status]} · {result.metadata?.executionMs ?? 0} ms</p>
        {result.metadata?.model && <p>{result.metadata.model.state} · {result.metadata.inferenceMs} ms for AI</p>}
        <Coverage result={result} unit={unit} />
      </section>)}</div>
    {standard.matchCandidates.length > 0 && <div className="pm-table-scroll"><table>
      <thead><tr><th scope="col">Batch and source</th><th scope="col">Standard</th><th scope="col">AI run</th><th scope="col">Rank change</th><th scope="col">Semantic points</th></tr></thead>
      <tbody>{standard.matchCandidates.map(candidate => {
        const ai = aiByStock.get(candidate.inventoryStockId)
        const change = ai ? candidate.rank - ai.rank : 0
        const location = candidate.inventoryStock?.location
        return <tr key={candidate.inventoryStockId}>
          <th scope="row">{candidate.explanation?.batchCode} · {location?.site?.name ?? location?.warehouse?.name}</th>
          <td>#{candidate.rank} · {candidate.matchScore}</td><td>{ai ? `#${ai.rank} · ${ai.matchScore}` : '—'}</td>
          <td>{change > 0 ? `Up ${change}` : change < 0 ? `Down ${Math.abs(change)}` : 'Same'}</td>
          <td>{ai?.explanation?.semanticCosine == null ? '—' : ai.explanation.scoreBreakdown?.semantic}</td>
        </tr>
      })}</tbody>
    </table></div>}
    <Advisories result={aiAssisted} />
  </section>
}

export function Advisories({ result }: { result: Result }) {
  if (!result.advisoryAlternatives?.length) return null
  const labels: Record<string, string> = {
    PERMITTED_ALTERNATIVE: 'Permitted pair · advisory',
    AUTHORIZATION_REQUIRED: 'Authorization required',
    TECHNICALLY_INCOMPATIBLE: 'Technically incompatible',
  }
  return <section className="mm-advisories"><h4>Advisory alternatives</h4>
    <ul className="mm-candidates">{result.advisoryAlternatives.map(alternative => <li key={alternative.materialId}>
      <strong>{alternative.name} · {alternative.code}</strong>
      <p>{labels[alternative.classification]} · {alternative.reason}</p>
      {alternative.policyReference && <p>Policy · {alternative.policyReference}</p>}
      {alternative.semanticCosine != null && <p>Semantic cosine similarity · {alternative.semanticCosine.toFixed(4)}</p>}
      <Checks entries={alternative.technicalChecks} />
    </li>)}</ul>
  </section>
}

export function ConfirmationControls({ state, busy, pending, error, confirmation, unit, onConfirm, onRerun }: {
  state: ReturnType<typeof resultState>; busy: boolean; pending: boolean; error?: unknown
  confirmation?: Confirmation; unit: string; onConfirm: () => void; onRerun?: () => void
}) {
  const conflict = error instanceof ApiError && error.status === 409
  const needsRerun = conflict || state === 'Expired'
  if (state !== 'Active' && !needsRerun && error == null && !confirmation) return null

  return <section aria-label="Reservation confirmation">
    <div className="mm-actions">
      {state === 'Active' && <button type="button" disabled={busy || conflict} onClick={onConfirm}>
        {pending ? 'Confirming reservations…' : 'Confirm proposed reservations'}
      </button>}
      {needsRerun && onRerun && <button type="button" disabled={busy} onClick={onRerun}>Run matching again</button>}
    </div>
    {error != null && <p role="alert">Confirmation failed. {displayError(error)}</p>}
    {state === 'Expired' && error == null && <p role="status">This matching result has expired.</p>}
    {needsRerun && !onRerun && <p>Ask a user with matching access to run matching again.</p>}
    {confirmation && <div role="status"><p>Reservations created successfully.</p><ul>
      {confirmation.reservations.map(row => <li key={row.id}>{exactQuantity(row.quantity, unit)} · {row.projectAllocationId ? 'Project allocation' : 'Free stock'} · {row.id}</li>)}
    </ul></div>}
  </section>
}

export default function MatchingResults({ access, item, capabilities }: { access: Access; item: Item; capabilities: string[] }) {
  const path = `/material-matching/request-items/${item.id}`
  const canRun = capabilities.includes('material_matching.run')
  const canRead = capabilities.includes('material_matching.read')
  const canConfirm = capabilities.includes('material_matching.confirm')
  const [mode, setMode] = useState<Mode>('STANDARD')
  const [revision, setRevision] = useState(0)
  const [selected, select] = useState<Result>()
  const [comparison, setComparison] = useState<{ standard: Result; aiAssisted: Result }>()
  const [confirmation, setConfirmation] = useState<Confirmation>()
  const [confirmationResultId, setConfirmationResultId] = useState<string>()
  const [now, setNow] = useState(Date.now)
  const mutation = useMutation(access)
  const confirmMutation = useMutation(access)
  const busy = mutation.busy || confirmMutation.busy
  const history = useQuery<Result[]>(access, canRead ? path + '/results' : undefined, revision)
  const ai = useQuery<AiStatus>(access, canRun ? path + '/ai-status' : undefined, revision)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const state = selected && resultState(selected, now)
  function run() {
    if (busy) return
    select(undefined)
    setConfirmation(undefined)
    setConfirmationResultId(undefined)
    void mutation.submit<Result>(path + '/run', 'POST', { mode }, result => {
      select(result)
      setRevision(value => value + 1)
    })
  }
  function confirm(result: Result) {
    if (!result.id || busy || resultState(result) !== 'Active') return
    setConfirmationResultId(result.id)
    void confirmMutation.submit<Confirmation>(
      `/material-matching/results/${result.id}/confirm`, 'POST', undefined, data => {
        setConfirmation(data)
        select({ ...result, matchConfirmation: { id: data.id } })
        setRevision(value => value + 1)
      },
    )
  }
  return <div className="mm-workspace">
    <section className="pm-panel">
      <h3>Matching workspace</h3>
      {canRun ? <>
        <div className="mm-actions">
          <label>Mode<select value={mode} disabled={busy} onChange={event => {
            setMode(event.target.value as Mode)
            select(undefined)
            setConfirmation(undefined)
          }}>
            <option value="STANDARD">Standard Matching</option><option value="AI_ASSISTED">AI-Assisted Matching</option>
          </select></label>
          <button type="button" disabled={busy} onClick={run}>Run matching</button>
          <button type="button" disabled={busy} onClick={() => void mutation.submit(
            path + '/compare', 'POST', undefined, (data: { standard: Result; aiAssisted: Result }) => {
              setComparison(data); setRevision(value => value + 1)
            })}>Compare modes</button>
        </div>
        <p role="status">{mutation.busy ? 'Working… Local AI may need to initialize on its first run.'
          : ai?.data ? `Local AI · ${ai.data.state.toLowerCase()} · ${ai.data.model}` : 'Checking local AI availability…'}</p>
        {ai?.data?.reason && <p>{ai.data.reason}</p>}
        {ai?.error != null && <p role="alert">{displayError(ai.error)}</p>}
      </> : <p>Your access permits viewing available matching history.</p>}
      {mutation.error != null && <p role="alert">{displayError(mutation.error)}</p>}
    </section>
    {comparison && <Comparison {...comparison} unit={item.unit} />}
    {selected && <section className="pm-panel">
      <div className="mm-candidate-head"><h3>{resultLabel[selected.status]}</h3><strong>{state}</strong></div>
      <Coverage result={selected} unit={item.unit} />
      {selected.expiresAt && <p>Expires {new Date(selected.expiresAt).toLocaleString()}</p>}
      {state === 'Confirmed' && <a className="matching-logistics-link" href={`/transfer-logistics/${item.id}`}>Open transfer logistics</a>}
      {state && canConfirm && selected.id && (selected.status === 'FULL_MATCH' || selected.status === 'PARTIAL_MATCH') &&
        <ConfirmationControls state={state} busy={busy} pending={confirmMutation.busy} unit={item.unit}
          error={confirmationResultId === selected.id ? confirmMutation.error : undefined}
          confirmation={confirmation} onConfirm={() => confirm(selected)} onRerun={canRun ? run : undefined} />}
      {selected.matchCandidates.length > 0 && <ul className="mm-candidates">{selected.matchCandidates.map(candidate =>
        <CandidateDetails candidate={candidate} unit={item.unit} key={candidate.inventoryStockId} />)}</ul>}
      <Advisories result={selected} />
    </section>}
    {canRead && <section className="pm-panel">
      <h3>Result history</h3>
      {history?.error != null ? <p role="alert">{displayError(history.error)}</p>
        : !history?.data ? <p role="status">Loading history…</p>
          : !history.data.length ? <p>No operational results for this item.</p>
            : <ul className="mm-history">{history.data.map(result => <li key={result.id}>
              <button type="button" aria-pressed={selected?.id === result.id} disabled={busy}
                onClick={() => { select(result); setConfirmation(undefined) }}>
                {new Date(result.executedAt).toLocaleString()} · {resultLabel[result.status]} · {resultState(result, now)} · {modeLabel(result.metadata?.actualMode ?? 'STANDARD')} · v{result.algorithmVersion}
              </button>
            </li>)}</ul>}
    </section>}
  </div>
}
