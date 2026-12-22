import { workspacePath } from './workspaceRoutes'
import { useRef } from 'react'
import type { ReactNode } from 'react'

const icons: Record<string, string> = {
  dashboard: 'M3 3h7v7H3zm11 0h7v7h-7zM3 14h7v7H3zm11 0h7v7h-7z',
  stock: 'M3 7l9-4 9 4v10l-9 4-9-4zm0 0l9 5 9-5m-9 5v9m-4-16l9 5',
  optimization: 'M3 7h17m-4-4l4 4-4 4M21 17H4m4-4l-4 4 4 4',
  simulator: 'M9 3h6m-5 0v6l-6 10a1 1 0 001 2h14a1 1 0 001-2L14 9V3M7 15h10',
  procurement: 'M5 3h10l4 4v14H5zm10 0v5h4M8 12h8m-8 4h8',
  supplier:
    'M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2m18 0v-2a4 4 0 00-3-4M9 3a4 4 0 100 8 4 4 0 000-8zm7 0a4 4 0 010 8',
  analytics: 'M3 3v18h18M8 16v-5m5 5V7m5 9V4',
  predictive: 'M3 18l6-7 4 4 8-10m-6 0h6v6',
  documents: 'M3 7a2 2 0 012-2h5l2 3h7a2 2 0 012 2v9H3z',
  calendar: 'M4 5h16v16H4zM4 10h16M8 3v4m8-4v4',
  bell: 'M18 8a6 6 0 00-12 0c0 7-3 8-3 8h18s-3-1-3-8m-4 12a2 2 0 01-4 0',
  chevron: 'M9 18l6-6-6-6',
  down: 'M6 9l6 6 6-6',
  plus: 'M12 5v14M5 12h14',
  arrow: 'M4 12h16m-6-6l6 6-6 6',
  up: 'M7 17L17 7M7 7h10v10',
  building: 'M3 21h18M5 21V7l9-4v18m5 0V10h-5M8 9h2m-2 4h2m-2 4h2',
  money: 'M3 6h18v12H3zm9 3a3 3 0 100 6 3 3 0 000-6zM5 12h1m12 0h1',
  warning: 'M12 3L2 21h20zm0 6v5m0 3v1',
  menu: 'M4 6h16M4 12h16M4 18h16',
  search: 'M10 4a6 6 0 100 12 6 6 0 000-12zm5 11l5 5',
  upload: 'M12 16V4m-5 5l5-5 5 5M4 16v4h16v-4',
  logout: 'M10 4H4v16h6m-1-8h12m-4-4l4 4-4 4',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7zm10-3a3 3 0 100 6 3 3 0 000-6z',
  clock: 'M12 3a9 9 0 100 18 9 9 0 000-18zm0 4v5l4 2',
  pin: 'M19 10c0 5-7 10-7 10S5 15 5 10a7 7 0 0114 0zm-7-2a2 2 0 100 4 2 2 0 000-4z',
  leaf: 'M20 4C7 4 4 9 5 15s13 7 15-11zM4 21l10-10',
}

export function Icon({ name, size = 19 }: { name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={icons[name] ?? icons.documents} />
    </svg>
  )
}

export function BrandMark() {
  return (
    <svg className="brand-mark" width="32" height="28" viewBox="0 0 32 28" fill="none" aria-hidden="true">
      <path
        d="M1.5 25.5h29M4 25.5v-8.8l6-3.7m1 12.5V7.8L18 2l6.3 5.2v3.1l3 1.7v13.5M18 2v23.5"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path className="brand-accent" d="M4 25.5h6m14.5 0h6" stroke="currentColor" strokeWidth="1.45" />
    </svg>
  )
}

export function Brand() {
  return (
    <a href="#/" className="brand">
      <BrandMark />
      ReBuild
    </a>
  )
}

export function Action({
  children,
  to,
  variant = 'primary',
  onClick,
  submit,
}: {
  children: ReactNode
  to?: string
  variant?: 'primary' | 'secondary' | 'amber' | 'quiet'
  onClick?: () => void
  submit?: boolean
}) {
  const className = 'button button-' + variant
  return to ? (
    <a className={className} href={'#' + workspacePath(to)}>
      {children}
    </a>
  ) : (
    <button className={className} type={submit ? 'submit' : 'button'} onClick={onClick}>
      {children}
    </button>
  )
}

export function Header({
  title,
  subtitle,
  children,
  nested = false,
}: {
  title: string
  subtitle: string
  nested?: boolean
  children?: ReactNode
}) {
  return (
    <header className="page-header">
      <div>
        {nested ? <h3>{title}</h3> : <h1>{title}</h1>}
        <p>{subtitle}</p>
      </div>
      {children && <div className="actions">{children}</div>}
    </header>
  )
}

export function Card({
  title,
  subtitle,
  action,
  children,
  className = '',
}: {
  title?: string
  subtitle?: string
  action?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={'card ' + className}>
      {(title || action) && (
        <header className="card-header">
          <div>
            {title && <h2>{title}</h2>}
            {subtitle && <p>{subtitle}</p>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  )
}

export function Stat({
  label,
  value,
  icon,
  note,
  tone = 'green',
}: {
  label: string
  value: ReactNode
  icon: string
  note?: ReactNode
  tone?: string
}) {
  return (
    <Card className="stat">
      <div className="stat-head">
        <span className={'tile ' + tone}>
          <Icon name={icon} />
        </span>
      </div>
      <div className="stat-label">{label}</div>
      <strong>{value}</strong>
      {note && <div className="stat-note">{note}</div>}
    </Card>
  )
}

export function Badge({ children }: { children: string }) {
  const kind = /high|shortage|excluded|disposal/i.test(children)
    ? 'red'
    : /medium|pending|draft|insufficient|unverified|not_measurable|purchase|review/i.test(children)
      ? 'amber'
      : 'green'
  return <span className={'badge ' + kind}>{children}</span>
}

export function Field({
  label,
  name,
  options,
  type = 'text',
  value,
  optional = false,
  min,
  max,
  step,
}: {
  label: string
  name: string
  options?: readonly string[]
  type?: string
  value?: string | number
  optional?: boolean
  min?: number
  max?: number
  step?: string
}) {
  return (
    <label className="field">
      {label}
      {options ? (
        <select name={name} defaultValue={value} required={!optional}>
          {options.map((option) => (
            <option key={option}>{option}</option>
          ))}
        </select>
      ) : (
        <input
          name={name}
          type={type}
          defaultValue={value}
          required={!optional}
          min={min}
          max={max}
          step={step}
        />
      )}
    </label>
  )
}

export function DateRange() {
  return (
    <div className="date-range">
      <Field label="From" name="from" type="date" value="2026-11-01" />
      <Field label="To" name="to" type="date" value="2026-11-30" />
    </div>
  )
}

export function Search({
  value,
  onChange,
  placeholder = 'Search records',
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
}) {
  return (
    <label className="search">
      <Icon name="search" size={17} />
      <input
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  )
}

export function Tabs({
  items,
  value,
  onChange,
}: {
  items: string[]
  value: string
  onChange: (value: string) => void
}) {
  return (
    <div className="tabs" role="group" aria-label="Views">
      {items.map((item) => (
        <button type="button" key={item} aria-pressed={item === value} onClick={() => onChange(item)}>
          {item}
        </button>
      ))}
    </div>
  )
}

export function Empty({
  title = 'No records found',
  detail = 'Try changing the filters or adding a record.',
  visual,
}: {
  title?: string
  detail?: string
  visual?: ReactNode
}) {
  return (
    <div className="empty">
      {visual ?? (
        <span className="tile green">
          <Icon name="documents" />
        </span>
      )}
      <strong>{title}</strong>
      <p>{detail}</p>
    </div>
  )
}

export function Loading() {
  return (
    <div className="skeleton" role="status" aria-label="Loading records">
      <span />
      <span />
      <span />
    </div>
  )
}

export function Alert({ title, children }: { title: string; children: ReactNode }) {
  return (
    <aside className="alert">
      <Icon name="warning" />
      <div>
        <strong>{title}</strong>
        <div>{children}</div>
      </div>
    </aside>
  )
}

export function Modal({ label, title, children }: { label: string; title: string; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  return (
    <>
      <Action variant="secondary" onClick={() => dialog.current?.showModal()}>
        {label}
      </Action>
      <dialog ref={dialog} aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" aria-label="Close" onClick={() => dialog.current?.close()}>
            ×
          </button>
        </div>
        {children}
      </dialog>
    </>
  )
}

export function Table({ columns, rows }: { columns: string[]; rows: ReactNode[][] }) {
  if (!rows.length) return <Empty />
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, column) => (
                <td key={column}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function Upload({ onFiles }: { onFiles: (files: File[]) => void }) {
  return (
    <label
      className="upload"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault()
        onFiles(Array.from(event.dataTransfer.files))
      }}
    >
      <span className="tile green">
        <Icon name="upload" />
      </span>
      <strong>Choose or drop PDF files</strong>
      <small>Invoices, delivery notes and certificates</small>
      <input
        type="file"
        accept="application/pdf,.pdf"
        multiple
        onChange={(event) => {
          onFiles(Array.from(event.target.files ?? []))
          event.target.value = ''
        }}
      />
    </label>
  )
}

export function WorkflowSection({
  id,
  title,
  detail,
  initialOpen = false,
  children,
}: {
  id: string
  title: string
  detail: string
  initialOpen?: boolean
  children: ReactNode
}) {
  return (
    <details className="workflow-section" id={id} tabIndex={-1} open={initialOpen || undefined}>
      <summary>
        <span>
          <strong>{title}</strong>
          <small>{detail}</small>
        </span>
        <Icon name="down" />
      </summary>
      <div className="workflow-content">{children}</div>
    </details>
  )
}
