export const workspacePages = [
  ['overview', 'Overview', 'dashboard'],
  ['material-management', 'Material Management', 'stock'],
  ['procurement-suppliers', 'Procurement & Suppliers', 'procurement'],
  ['insights', 'Insights & Analytics', 'analytics'],
] as const

export type WorkspacePage = (typeof workspacePages)[number][0]

export function workspacePath(path: string) {
  const [, module, view = '', id = ''] = path.split('/')
  switch (module) {
    case 'dashboard':
      return '/overview'
    case 'assessments':
      return target('material-management', 'assessments', view)
    case 'optimization':
      return target('material-management', 'sourcing', view)
    case 'simulator':
      return target('material-management', 'scenarios', view)
    case 'procurement':
      return target(
        'procurement-suppliers',
        ['demands', 'orders', 'requests'].includes(view) ? view : 'boqs',
        view,
        id,
      )
    case 'suppliers':
      return target('procurement-suppliers', 'suppliers', view)
    case 'documents':
      return target('procurement-suppliers', 'documents', '', view)
    case 'analytics':
      return target('insights', view === 'sustainability' ? 'sustainability' : 'reporting')
    case 'predictive':
      return target('insights', view === 'anomalies' ? 'anomalies' : 'forecast')
    default:
      return path
  }
}

function target(page: WorkspacePage, section: string, view = '', id = '') {
  const params = new URLSearchParams({ section })
  if (view) params.set('view', view)
  if (id) params.set('id', id)
  return '/' + page + '?' + params
}

export function readWorkspaceRoute(route: string) {
  const [path, query] = route.split('?')
  const params = new URLSearchParams(query)
  return {
    page: path.slice(1),
    section: params.get('section') ?? '',
    view: params.get('view') ?? undefined,
    id: params.get('id') ?? undefined,
  }
}

export type WorkspaceRoute = ReturnType<typeof readWorkspaceRoute>
