import ProjectLocationMap from './ProjectLocationMap'
import { lazy, useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import logo from '../MaterialDemand/assets/demand/logo.webp'
import { readSession, signIn, storeSession, type Session } from './api'
import { Failure } from './components'
import Portfolio from './Portfolio'
import ProjectWorkspace from './ProjectWorkspace'
import './projects.css'

const InventoryWorkspace = lazy(() => import('../Inventory/InventoryWorkspace'))
const ApprovalsWorkspace = lazy(() => import('../Approvals/ApprovalsWorkspace'))
const MatchingWorkspace = lazy(() => import('../MaterialMatching/MatchingWorkspace'))

export default function ProjectsPage() {
  const inventory = location.pathname.startsWith('/inventory')
  const approvals = location.pathname.startsWith('/approvals')
  const matching = location.pathname.startsWith('/material-matching')
  useEffect(() => {
    document.title = `${matching ? 'Material Matching' : approvals ? 'Approvals' : inventory ? 'Inventory' : 'Projects'} | ReBuild`
  }, [inventory, approvals, matching])
  const [session, setSession] = useState(readSession)
  const [expired, setExpired] = useState(false)
  const expire = useCallback(() => {
    storeSession()
    setSession(undefined)
    setExpired(true)
  }, [])
  useEffect(() => {
    if (!session) return
    const timer = window.setTimeout(
      expire,
      Math.max(0, session.expiresAt - Date.now()),
    )
    return () => window.clearTimeout(timer)
  }, [session, expire])
  const id = location.pathname.split('/')[2]
  function signedIn(value: Session) {
    storeSession(value)
    setSession(value)
    setExpired(false)
  }
  if (!session)
    return (
      <div className="pm-root pm-login-shell">
        <main className="pm-main">
          <img src={logo} alt="ReBuild" className="pm-login-logo" />
          <Login onSuccess={signedIn} expired={expired} />
          <a href="/material-demand">Material demand</a>
        </main>
      </div>
    )
  return (
    <div className="pm-root">
      <aside className="pm-sidebar">
        <a href="/projects" aria-label="ReBuild projects">
          <img src={logo} alt="ReBuild" />
        </a>
        <nav aria-label="ReBuild">
          <a href="/projects" aria-current={!inventory && !approvals && !matching && id !== 'map' ? 'page' : undefined}>
            Projects
          </a>
          <a
            href="/projects/map"
            aria-current={!inventory && !approvals && id === 'map' ? 'page' : undefined}
          >
            Location map
          </a>
          <a href="/inventory" aria-current={inventory ? 'page' : undefined}>Inventory</a>
          <a href="/approvals" aria-current={approvals ? 'page' : undefined}>Approvals</a>
          <a href="/material-matching" aria-current={matching ? 'page' : undefined}>Material matching</a>
          <a href="/material-demand">Material demand</a>
        </nav>
        {session && (
          <div className="pm-account">
            <span>{session.name}</span>
            <button
              type="button"
              onClick={() => {
                storeSession()
                setSession(undefined)
                setExpired(false)
              }}
            >
              Sign out
            </button>
          </div>
        )}
      </aside>
      <main className="pm-main" id="project-main">
        {matching ? (
          <MatchingWorkspace access={{ session, expire }} />
        ) : approvals ? (
          <ApprovalsWorkspace access={{ session, expire }} />
        ) : inventory ? (
          <InventoryWorkspace access={{ session, expire }} />
        ) : id === 'map' ? (
          <ProjectLocationMap access={{ session, expire }} />
        ) : id ? (
          <ProjectWorkspace id={id} access={{ session, expire }} />
        ) : (
          <Portfolio access={{ session, expire }} />
        )}
      </main>
    </div>
  )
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
