import { useState } from 'react'
import { query } from './api'
import { Dialog, Empty, Failure, Pending, Status } from './components'
import { dateOnly } from './format'
import { useMutation, useQuery, type Access } from './project-hooks'

type RequestSummary = {
  id: string
  status: string
  priority: string
  requiredByDate: string | null
}

export default function ClosureRequests({
  access,
  projectId,
  canCancel,
  close,
  settled,
}: {
  access: Access
  projectId: string
  canCancel: boolean
  close: () => void
  settled: () => void
}) {
  const [status, setStatus] = useState('DRAFT')
  const [selected, setSelected] = useState<RequestSummary>()
  const result = useQuery<RequestSummary[]>(
    access,
    '/material-requests' + query({ projectId, status }),
  )
  const mutation = useMutation(access)
  return (
    <Dialog title="Open material requests" busy={mutation.busy} close={close}>
      {selected ? (
        <>
          <p>
            Cancel this request after any reservations and transfers are
            settled? Fulfilled quantities remain recorded.
          </p>
          <Failure error={mutation.error} />
          <div className="pm-actions">
            <button
              type="button"
              disabled={mutation.busy}
              onClick={() => setSelected(undefined)}
            >
              Go back
            </button>
            <button
              type="button"
              className="pm-danger"
              disabled={mutation.busy}
              onClick={() =>
                void mutation.submit(
                  `/material-requests/${selected.id}/cancel`,
                  'POST',
                  undefined,
                  settled,
                )
              }
            >
              {mutation.busy ? 'Cancelling…' : 'Confirm cancellation'}
            </button>
          </div>
        </>
      ) : (
        <>
          <label>
            Request status
            <select
              value={status}
              onChange={(event) => setStatus(event.target.value)}
            >
              <option value="DRAFT">Draft</option>
              <option value="SUBMITTED">Submitted</option>
              <option value="PARTIALLY_FULFILLED">Partially fulfilled</option>
            </select>
          </label>
          {!result && <Pending />}
          <Failure error={result?.error} />
          {result?.data &&
            (result.data.length ? (
              <ul className="pm-checks">
                {result.data.map((row) => (
                  <li key={row.id}>
                    <div className="pm-heading">
                      <strong>Request {row.id.slice(0, 8)}</strong>
                      <Status value={row.status} />
                    </div>
                    <p>Required by {dateOnly(row.requiredByDate)}</p>
                    {canCancel && (
                      <button type="button" onClick={() => setSelected(row)}>
                        Cancel request
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>No requests with this status.</Empty>
            ))}
        </>
      )}
    </Dialog>
  )
}
