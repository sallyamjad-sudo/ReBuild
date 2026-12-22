export const statuses = [
  'PLANNING',
  'ACTIVE',
  'ON_HOLD',
  'COMPLETED',
  'CANCELLED',
  'ARCHIVED',
] as const
export type ProjectStatus = (typeof statuses)[number]

export const permission = {
  update: 'projects.update',
  transition: 'projects.transition',
  archive: 'projects.archive',
  sitesRead: 'projects.sites.read',
  sitesManage: 'projects.sites.manage',
  warehousesRead: 'projects.warehouses.read',
  warehousesManage: 'projects.warehouses.manage',
  teamRead: 'projects.team.read',
  teamManage: 'projects.team.manage',
  activity: 'projects.activity.read',
  closure: 'projects.closure.read',
} as const

export type Company = { id: string; name: string; canCreate?: boolean }
export type Project = {
  id: string
  companyId: string
  company: Company
  code: string
  name: string
  description: string | null
  status: ProjectStatus
  startDate: string | null
  endDate: string | null
  schedule: { overdue: boolean; upcoming: boolean; daysToEnd: number | null }
}
export type Check = {
  id: string
  title: string
  count: number | null
  status: 'CLEAR' | 'BLOCKED' | 'WARNING'
  severity: 'BLOCKER' | 'INFO'
  explanation: string
  resolution: string
}
export type Readiness = { ready: boolean; checks: Check[] }
export type Activity = {
  id: string
  actorUserId?: string
  occurredAt: string
  action: string
  entityType: string
  previousValues?: { status?: string; isActive?: boolean }
  newValues?: {
    status?: string
    isActive?: boolean
    reason?: string
    name?: string
  }
}
export type Workspace = Project & {
  capabilities: string[]
  overview: {
    sites?: number
    warehouses?: number
    team?: number
    teamMembers?: number
    readiness?: Readiness
    recentActivity?: Activity[]
  }
}
export type Page<T> = {
  items: T[]
  page: number
  pageSize: number
  total: number
}
export type Place = {
  id: string
  name: string
  address: string | null
  status?: string
  isActive?: boolean
  latitude?: string | null
  longitude?: string | null
  warehouseType?: 'CENTRAL' | 'PROJECT'
}
export type PlaceDetail = Place & {
  canManage?: boolean
  inventoryLocation: { id: string; isActive: boolean } | null
  checks: Check[]
}
export type TeamMember = {
  id: string
  user: { firstName: string; lastName: string }
}
export type Assignment = {
  current: boolean
  isActive: boolean
  id: string
  scopeType: 'PROJECT' | 'SITE'
  site: { id: string; name: string } | null
  assignedAt: string
  expiresAt: string | null
  role: { id: string; name: string; isSystemRole: boolean }
  companyMember: TeamMember
}
export type TeamOptions = {
  members: TeamMember[]
  roles: { id: string; name: string }[]
  page: number
  pageSize: number
  total: number
}
export type Session = { accessToken: string; expiresAt: number; name: string }

const apiBase = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '')
const storageKey = 'rebuild.projectSession'

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function api<T>(
  path: string,
  session?: Session,
  options: RequestInit = {},
): Promise<T> {
  if (session && session.expiresAt <= Date.now())
    throw new ApiError(401, 'Your session expired. Sign in again.')
  const headers = new Headers(options.headers)
  if (options.body && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json')
  if (session) headers.set('Authorization', `Bearer ${session.accessToken}`)
  const response = await fetch(`${apiBase}${path}`, { ...options, headers })
  if (response.ok && options.headers && headers.get('Accept') === 'application/octet-stream')
    return await response.blob() as T
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const message =
      body && typeof body === 'object' && 'message' in body
        ? body.message
        : null
    throw new ApiError(
      response.status,
      Array.isArray(message)
        ? message.join('. ')
        : typeof message === 'string'
          ? message
          : `Request failed (${response.status})`,
    )
  }
  return body as T
}

export function query(values: Record<string, string | number | undefined>) {
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(values))
    if (value !== undefined && value !== '') params.set(name, String(value))
  const encoded = params.toString()
  return encoded ? `?${encoded}` : ''
}

export function readSession(): Session | undefined {
  try {
    const raw = sessionStorage.getItem(storageKey)
    if (!raw) return
    const value = JSON.parse(raw) as Partial<Session>
    if (
      typeof value.accessToken === 'string' &&
      typeof value.name === 'string' &&
      typeof value.expiresAt === 'number' &&
      value.expiresAt > Date.now()
    )
      return value as Session
  } catch {
    /* Browser storage can be unavailable. */
  }
}

export function storeSession(value?: Session) {
  try {
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value))
    else sessionStorage.removeItem(storageKey)
  } catch {
    /* Keep the session in memory when browser storage is unavailable. */
  }
}

export async function signIn(email: string, password: string) {
  const data = await api<{
    accessToken: string
    expiresIn: number
    user: { firstName: string; lastName: string }
  }>('/auth/login', undefined, {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  })
  if (
    typeof data?.accessToken !== 'string' ||
    !Number.isFinite(data.expiresIn)
  ) {
    throw new Error('The sign-in endpoint returned an invalid response.')
  }
  return {
    accessToken: data.accessToken,
    expiresAt: Date.now() + data.expiresIn * 1000,
    name: `${data.user.firstName} ${data.user.lastName}`,
  }
}
