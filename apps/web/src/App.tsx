import { lazy, Suspense } from 'react'

const Workspace = lazy(() => import('./pages/Projects/ProjectsPage'))

export default function App() {
  return <Suspense fallback={<p role="status">Loading ReBuild…</p>}>
    <Workspace />
  </Suspense>
}
