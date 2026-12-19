import ProjectLocationMap from './ProjectLocationMap'
import { lazy, useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import logo from '../MaterialDemand/assets/demand/logo.webp'
import { readSession, signIn, storeSession, type Session } from './api'
import { Failure } from './components'
import NotificationBell from './NotificationBell'
import { disconnectDevicePush } from './device-push'
import Portfolio from './Portfolio'
import ProjectWorkspace from './ProjectWorkspace'
import { useQuery, type Access } from './project-hooks'
import { workspaceRouting } from './workspace-routing'
import './projects.css'

const InventoryWorkspace = lazy(() => import('../Inventory/InventoryWorkspace'))
const ApprovalsWorkspace = lazy(() => import('../Approvals/ApprovalsWorkspace'))
const MatchingWorkspace = lazy(() => import('../MaterialMatching/MatchingWorkspace'))
const LogisticsWorkspace = lazy(() => import('../TransferLogistics/LogisticsWorkspace'))
const DamageWorkspace = lazy(() => import('../DamageWaste/DamageWorkspace'))
const TraceabilityWorkspace = lazy(() => import('../Traceability/TraceabilityWorkspace'))
const DriverWorkspace = lazy(() => import('../TransferLogistics/DriverWorkspace'))
const MaterialDemand = lazy(() => import('../MaterialDemand/MaterialDemand'))

export default function ProjectsPage() {
  const [session, setSession] = useState(readSession)
  const [expired, setExpired] = useState(false)
  const [freshLogin, setFreshLogin] = useState(false)
  const endSession = useCallback((didExpire: boolean) => {
    void disconnectDevicePush(readSession())
    storeSession()
    setSession(undefined)
    setExpired(didExpire)
    setFreshLogin(false)
  }, [])
  const expire = useCallback(() => endSession(true), [endSession])

  useEffect(() => {
    if (!session) return
    const timer = window.setTimeout(expire, Math.max(0, session.expiresAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [session, expire])

  function signedIn(value: Session) {
    void disconnectDevicePush()
    storeSession(value)
    setSession(value)
    setExpired(false)
    setFreshLogin(true)
  }

  return session
    ? <AuthenticatedWorkspace access={{ session, expire }} freshLogin={freshLogin} signOut={() => endSession(false)} />
    : <div className="pm-root pm-login-shell">
        <main className="pm-main">
          <img src={logo} alt="ReBuild" className="pm-login-logo" />
          <Login onSuccess={signedIn} expired={expired} />
        </main>
      </div>
}

function AuthenticatedWorkspace({ access, freshLogin, signOut }: { access: Access; freshLogin: boolean; signOut: () => void }) {
  const [revision, refresh] = useState(0)
  const result = useQuery<{ workspaces: string[] }>(access, '/auth/workspaces', revision)
  const permissions = Array.isArray(result?.data?.workspaces) ? result.data.workspaces : []
  const { links, current, landing, permitted, redirect } =
    workspaceRouting(location.pathname, location.search, permissions, freshLogin)
  const workspace = current?.key
  const driverOnly = links.length === 1 && workspace === 'driver'
  const id = location.pathname.split('/')[2]

  useEffect(() => {
    if (redirect) location.replace(redirect)
  }, [redirect])
  useEffect(() => {
    document.title = permitted && current ? current.label + ' | ReBuild' : 'ReBuild'
  }, [current, permitted])

  const account = <div className="pm-account">
    <span>{access.session.name}</span>
    <button type="button" onClick={signOut}>Sign out</button>
  </div>

  if (permitted && workspace === 'material-demand') {
    return <>
      <header className="pm-root pm-demand-session">
        {landing && landing.key !== 'material-demand' && <a href={landing.href}>Back to {landing.label}</a>}
        <NotificationBell access={access} workspaces={permissions} />
        {account}
      </header>
      <MaterialDemand />
    </>
  }

  return <div className={driverOnly ? 'pm-root pm-driver-shell' : 'pm-root'}>
    <aside className="pm-sidebar">
      <a href={landing?.href ?? '/'} aria-label="ReBuild home"><img src={logo} alt="ReBuild" /></a>
      {!!links.length && <nav aria-label="ReBuild">
        {links.map(link => <a key={link.key} href={link.href} aria-current={workspace === link.key ? 'page' : undefined}>
          {link.label}
        </a>)}
      </nav>}
      <NotificationBell access={access} workspaces={permissions} />
      {account}
    </aside>
    <main className="pm-main" id="project-main">
      {result?.error ? <Failure error={result.error} retry={() => refresh(value => value + 1)} />
        : !result || redirect ? <p role="status">Opening your workspace…</p>
        : !permitted ? <section className="pm-panel">
          <h1>{links.length ? 'Access denied' : 'No workspace access'}</h1>
          <p>{links.length ? 'Your current permissions do not include this workspace.' : 'Ask your company administrator for workspace access.'}</p>
          {landing && <a href={landing.href}>Open {landing.label}</a>}
        </section>
        : workspace === 'driver' ? <DriverWorkspace access={access} />
        : workspace === 'transfer-logistics' ? <LogisticsWorkspace access={access} requestItemId={id} />
        : workspace === 'damage-waste' ? <DamageWorkspace key={id ?? 'list'} access={access} reportId={id} />
        : workspace === 'traceability' ? <TraceabilityWorkspace access={access} />
        : workspace === 'material-matching' ? <MatchingWorkspace access={access} />
        : workspace === 'approvals' ? <ApprovalsWorkspace access={access} />
        : workspace === 'inventory' ? <InventoryWorkspace access={access} />
        : workspace === 'location-map' ? <ProjectLocationMap access={access} />
        : id ? <ProjectWorkspace id={id} access={access} /> : <Portfolio access={access} />}
    </main>
  </div>
}
function Login({
  onSuccess,
  expired,
}: {
  onSuccess: (session: Session) => void
  expired: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const pending = useRef(false)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError(undefined)
    const values = new FormData(event.currentTarget)
    try {
      onSuccess(
        await signIn(
          String(values.get('email')),
          String(values.get('password')),
        ),
      )
    } catch (failure) {
      setError(failure)
    } finally {
      setBusy(false)
      pending.current = false
    }
  }
  return (
    <section className="pm-panel pm-login">
      <h1>Sign in to ReBuild</h1>
      <p>
        {expired
          ? 'Your session has ended. Sign in again to continue.'
          : 'Use your ReBuild account to access your workspace.'}
      </p>
      <form className="pm-form" onSubmit={(event) => void submit(event)}>
        <fieldset className="pm-fields" disabled={busy}>
          <label>
            Email
            <input
              name="email"
              type="email"
              autoComplete="username"
              maxLength={255}
              required
            />
          </label>
          <label>
            Password
            <input
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
          </label>
        </fieldset>
        <Failure error={error} />
        <button className="pm-primary" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </section>
  )
}
