import { Activity, useEffect, useState } from 'react'
import { assessments, demoOrders } from './data'
import { Empty } from './ui'
import { Home, Login } from './Public'
import Dashboard from './Dashboard'
import WorkspaceLayout from './WorkspaceLayout'
import { MaterialWorkspace, ProcurementWorkspace, InsightsWorkspace } from './Workspaces'
import { readWorkspaceRoute, workspacePages, workspacePath } from './workspaceRoutes'
import type { WorkspacePage } from './workspaceRoutes'

function getRoute() {
  return workspacePath(window.location.hash.slice(1) || window.location.pathname)
}

export default function App() {
  const [route, setRoute] = useState(getRoute)
  const [signedIn, setSignedIn] = useState(() => sessionStorage.getItem('rebuild-demo') === 'yes')
  const [records, setRecords] = useState(assessments)
  const [orders, setOrders] = useState(demoOrders)
  const [visited, setVisited] = useState<Partial<Record<WorkspacePage, string>>>({})
  const active = readWorkspaceRoute(route)
  const isHome = ['', 'features', 'how-it-works'].includes(active.page)

  useEffect(() => {
    function onNavigate() {
      const next = getRoute()
      if (window.location.hash && window.location.hash !== '#' + next)
        window.history.replaceState(null, '', '#' + next)
      if (!window.location.hash && window.location.pathname !== next)
        window.history.replaceState(null, '', '/#' + next)
      setRoute(next)
      const page = workspacePages.find(([key]) => key === readWorkspaceRoute(next).page)?.[0]
      if (page) setVisited((previous) => ({ ...previous, [page]: next }))
    }
    onNavigate()
    window.addEventListener('hashchange', onNavigate)
    return () => window.removeEventListener('hashchange', onNavigate)
  }, [])

  useEffect(() => {
    document.title =
      'ReBuild | ' +
      (isHome
        ? 'Construction Resource Management'
        : active.page === 'login' || !signedIn
          ? 'Log in'
          : (workspacePages.find(([key]) => key === active.page)?.[1] ?? 'Workspace'))

    if (isHome && active.page) {
      document.getElementById(active.page)?.scrollIntoView()
      return
    }
    if (active.section && signedIn) {
      const section = document.getElementById(active.section)
      if (section instanceof HTMLDetailsElement) section.open = true
      if (section) {
        section.focus({ preventScroll: true })
        section.scrollIntoView({ block: 'start' })
        return
      }
    }
    window.scrollTo(0, 0)
  }, [route, active.page, active.section, signedIn, isHome])

  function login() {
    sessionStorage.setItem('rebuild-demo', 'yes')
    setSignedIn(true)
    window.location.hash = active.page === 'login' ? '/overview' : route
  }

  function logout() {
    sessionStorage.removeItem('rebuild-demo')
    setSignedIn(false)
    setRecords(assessments)
    setOrders(demoOrders)
    setVisited({})
    window.location.hash = '/login'
  }

  if (isHome) return <Home signedIn={signedIn} />
  if (!signedIn || active.page === 'login') return <Login onLogin={login} />

  function renderPage(page: WorkspacePage) {
    const context = page === active.page ? active : readWorkspaceRoute(visited[page] ?? '/' + page)
    switch (page) {
      case 'overview':
        return <Dashboard records={records} orders={orders} />
      case 'material-management':
        return (
          <MaterialWorkspace
            route={context}
            records={records}
            add={(record) => setRecords((previous) => [...previous, record])}
          />
        )
      case 'procurement-suppliers':
        return <ProcurementWorkspace route={context} orders={orders} setOrders={setOrders} />
      case 'insights':
        return <InsightsWorkspace />
    }
  }

  return (
    <WorkspaceLayout module={active.page} onLogout={logout}>
      {workspacePages.map(([page]) =>
        page === active.page || visited[page] ? (
          <Activity key={page} mode={page === active.page ? 'visible' : 'hidden'}>
            {renderPage(page)}
          </Activity>
        ) : null,
      )}
      {!workspacePages.some(([page]) => page === active.page) && (
        <Empty title="Page not found" detail="Choose a page from workspace navigation." />
      )}
    </WorkspaceLayout>
  )
}
