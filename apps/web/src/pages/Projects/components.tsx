import { useEffect, useRef, type ReactNode } from 'react'
import { ApiError, type Activity, type Check } from './api'

import { label } from './format'

export function Status({ value }: { value: string }) {
  return (
    <span className={`pm-status pm-status-${value.toLowerCase()}`}>
      {label(value)}
    </span>
  )
}

export function Failure({
  error,
  retry,
}: {
  error: unknown
  retry?: () => void
}) {
  if (!error) return null
  const title =
    error instanceof ApiError && error.status === 403
      ? 'Access denied'
      : error instanceof ApiError && error.status === 404
        ? 'Resource unavailable'
        : 'Request failed'
  return (
    <div className="pm-feedback pm-error" role="alert">
      <strong>{title}</strong>
      <p>{error instanceof Error ? error.message : 'Please try again.'}</p>
      {retry && (
        <button type="button" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  )
}

export function Pending({ children = 'Loading…' }: { children?: ReactNode }) {
  return (
    <p className="pm-feedback" role="status">
      {children}
    </p>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="pm-feedback">{children}</p>
}

export function Pager({
  page,
  pageSize,
  total,
  onPage,
}: {
  page: number
  pageSize: number
  total: number
  onPage: (page: number) => void
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  return (
    <nav className="pm-pager" aria-label="Pagination">
      <span>
        {total} {total === 1 ? 'result' : 'results'} · Page {page} of {pages}
      </span>
      <div className="pm-actions">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPage(Math.min(page - 1, pages))}
        >
          Previous
        </button>
        <button
          type="button"
          disabled={page >= pages}
          onClick={() => onPage(page + 1)}
        >
          Next
        </button>
      </div>
    </nav>
  )
}

export function Dialog({
  title,
  children,
  close,
  busy = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  busy?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => {
      dialog?.close()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby="pm-dialog-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) close()
      }}
    >
      <div className="pm-heading">
        <h2 id="pm-dialog-title">{title}</h2>
        <button
          type="button"
          onClick={close}
          disabled={busy}
          aria-label="Close dialog"
        >
          ×
        </button>
      </div>
      {children}
    </dialog>
  )
}

export function Checks({
  checks,
  includeClear = true,
}: {
  checks: Check[]
  includeClear?: boolean
}) {
  const shown = checks.filter(
    (check) => includeClear || check.status !== 'CLEAR',
  )
  if (!shown.length) return <Empty>No outstanding records.</Empty>
  return (
    <ul className="pm-checks">
      {shown.map((item) => (
        <li key={item.id}>
          <div className="pm-heading">
            <strong>{item.title}</strong>
            <Status value={item.status} />
          </div>
          <p>
            {item.count !== null && <strong>{item.count} · </strong>}
            {item.explanation}
          </p>
          {item.status !== 'CLEAR' && <small>{item.resolution}</small>}
        </li>
      ))}
    </ul>
  )
}

export function Timeline({ items }: { items: Activity[] }) {
  if (!items.length) return <Empty>No activity matches these filters.</Empty>
  return (
    <ol className="pm-timeline">
      {items.map((item) => (
        <li key={item.id}>
          <strong>{label(item.action)}</strong>
          <small>{new Date(item.occurredAt).toLocaleString()}</small>
          {item.newValues?.name && <p>{item.newValues.name}</p>}
          {item.previousValues?.status && item.newValues?.status && (
            <p>
              {label(item.previousValues.status)} →{' '}
              {label(item.newValues.status)}
            </p>
          )}
          {item.previousValues?.isActive !== undefined &&
            item.newValues?.isActive !== undefined &&
            item.previousValues.isActive !== item.newValues.isActive && (
              <p>{item.newValues.isActive ? 'Activated' : 'Deactivated'}</p>
            )}
          {item.newValues?.reason && <p>{item.newValues.reason}</p>}
          {item.actorUserId && <small>Actor {item.actorUserId}</small>}
        </li>
      ))}
    </ol>
  )
}
