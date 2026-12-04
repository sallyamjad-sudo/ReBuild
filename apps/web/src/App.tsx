import { lazy, Suspense } from 'react'

const MaterialDemand = lazy(() => import('./pages/MaterialDemand/MaterialDemand'))
const Projects = lazy(() => import('./pages/Projects/ProjectsPage'))

export default function App() {
  const workspace = /^\/(?:projects|inventory|approvals|material-matching)(?:\/|$)/.test(location.pathname)
  return <Suspense fallback={<p role="status">Loading ReBuild…</p>}>
    {workspace ? <Projects /> : <MaterialDemand />}
  </Suspense>
}
