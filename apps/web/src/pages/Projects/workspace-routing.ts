export const workspaceLinks = [
  { key: 'projects', href: '/projects', label: 'Projects' },
  { key: 'location-map', href: '/projects/map', label: 'Location map' },
  { key: 'inventory', href: '/inventory', label: 'Inventory' },
  { key: 'approvals', href: '/approvals', label: 'Approvals' },
  { key: 'material-matching', href: '/material-matching', label: 'Material matching' },
  { key: 'transfer-logistics', href: '/transfer-logistics', label: 'Transfer logistics' },
  { key: 'damage-waste', href: '/damage-waste', label: 'Damage & Waste' },
  { key: 'traceability', href: '/traceability', label: 'Traceability' },
  { key: 'material-demand', href: '/material-demand', label: 'Material Demand' },
  { key: 'driver', href: '/driver', label: 'Driver Dashboard' },
  { key: 'assessments', href: '/assessments', label: 'Assessments' },
  { key: 'optimization', href: '/optimization', label: 'Transfer vs purchase' },
  { key: 'what-if', href: '/what-if', label: 'What-if simulation' },
  { key: 'procurement', href: '/procurement', label: 'BOQ & procurement' },
  { key: 'suppliers', href: '/suppliers', label: 'Supplier intelligence' },
  { key: 'analytics', href: '/analytics', label: 'Analytics & sustainability' },
  { key: 'predictive', href: '/predictive', label: 'Predictive analytics' },
] as const

const landingOrder = ['projects', 'transfer-logistics', 'material-matching', 'inventory',
  'damage-waste', 'traceability', 'approvals', 'location-map', 'material-demand', 'driver', 'assessments', 'optimization', 'what-if', 'procurement', 'suppliers', 'analytics', 'predictive']

export function workspaceFor(pathname: string) {
  if (/^\/projects\/map\/?$/.test(pathname)) return workspaceLinks[1]
  return workspaceLinks.find(link => link.key !== 'location-map' &&
    (pathname === link.href || pathname.startsWith(link.href + '/')))
}

export function workspaceRouting(pathname: string, search: string, permissions: string[], freshLogin = false) {
  const links = workspaceLinks.filter(link => permissions.includes(link.key))
  const current = workspaceFor(pathname)
  const landing = landingOrder.map(key => links.find(link => link.key === key)).find(Boolean)
  const permitted = !!current && links.some(link => link.key === current.key)
  // Only a known notification-inbox flag may be carried across a workspace redirect.
  const inbox = new URLSearchParams(search).get('notifications') === '1' ? '?notifications=1' : ''
  const redirect = landing && !permitted && (!current || freshLogin || (links.length === 1 && landing.key === 'driver'))
    ? landing.href + inbox : undefined
  return { links, current, landing, permitted, redirect }
}
