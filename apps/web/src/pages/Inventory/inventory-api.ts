import { useRef, useState, type FormEvent } from 'react'
import { ApiError, api, query, type Company, type Page } from '../Projects/api'
import type { Access } from '../Projects/project-hooks'
import { isApprovalResult, stockApprovalMessage } from '../Approvals/approval-outcome'

export const permissions = {
  register: 'inventory_stock.create',
  move: 'stock_movement.create',
  movements: 'stock_movement.read',
  adjust: 'inventory.adjust',
  threshold: 'inventory.threshold.manage',
  inspections: 'inventory.inspection.read',
  count: 'inventory.inspection.count',
  review: 'inventory.inspection.review',
  batchRead: 'material_batches.read',
  batchCreate: 'material_batches.create',
  batchUpdate: 'material_batches.update',
} as const

export type Scope = { companyId?: string; projectId?: string }
export type InventoryLocation = {
  id: string
  name: string
  company: Company
  project?: { id: string; name: string; companyId: string }
  kind: 'site' | 'warehouse' | 'central'
  active: boolean
  canConfigure: boolean
  canSettle: boolean
  canReview: boolean
  latitude?: string | null
  longitude?: string | null
  capabilities: string[]
}
export type Context = {
  companies: Company[]
  projects: NonNullable<InventoryLocation['project']>[]
  locations: InventoryLocation[]
  companyCapabilities: { code: string; companyId: string }[]
  canManageCatalog: boolean
}
export type Attribute = {
  id: string
  code: string
  name: string
  dataType: 'STRING' | 'NUMBER' | 'BOOLEAN' | 'ENUM'
  unit?: string
  enumOptions: string[]
}
export type Category = {
  id: string
  name: string
  code: string
  description?: string
  isActive: boolean
  categoryAttributes: {
    attributeId: string
    attribute: Attribute
    isRequired: boolean
    isHardConstraint: boolean
  }[]
}
export type Material = {
  id: string
  name: string
  code: string
  baseUnit: string
  isActive: boolean
  description?: string
  category: Category
  materialAttributeValues?: {
    attributeId: string
    value: string | number | boolean
  }[]
}
export type Batch = {
  id: string
  batchCode: string
  materialId: string
  material: Omit<Material, 'category' | 'materialAttributeValues'> & {
    category: Pick<Category, 'id' | 'name' | 'code' | 'isActive'>
  }
  isActive: boolean
  expiresAt?: string | null
  manufacturedAt?: string | null
  receivedAt?: string | null
  supplier?: { id: string; name: string } | null
}

export type Balances = {
  usableQuantity: string
  quarantinedQuantity: string
  damagedQuantity: string
}
export type Quantities = Balances & {
  physicalQuantity: string
  allocatedQuantity: string
  reservedQuantity: string
  reservedWithoutAllocation: string
  freeQuantity: string
  availableQuantity: string
}
export type Stock = Quantities & {
  pendingAdjustments?: {
    approvalRequestId: string
    approvalRequest: { requestedAt: string }
  }[]
  id: string
  batch: Batch
  location: InventoryLocation
  updatedAt: string
  active: boolean
  expiration: 'none' | 'expired' | 'expiring' | 'current'
  issues: string[]
  allocationBalances: {
    allocatedQuantity: string
    reservedQuantity: string
    remainingQuantity: string
  }[]
}

export type Alert = {
  id: string
  severity: 'critical' | 'warning' | 'info'
  type: string
  explanation: string
  stockId?: string
  locationId: string
  materialId: string
  location: string
  material: string
  quantity: string
  unit: string
  minimumQuantity?: string
}
export type Movement = {
  id: string
  batchId: string
  sourceLocationId?: string
  destinationLocationId?: string
  movementType: string
  quantity: string
  condition?: string
  referenceId?: string
  reason?: string
  createdAt: string
  batch: { material: { name: string; code: string; baseUnit: string } }
}
export type Inspection = {
  reconciliationPending?: boolean
  approvalRequestId?: string
  id: string
  inventoryStockId: string
  status: string
  inspectedAt: string
  recordedConditions?: Balances
  observedConditions?: Balances
  conditionNotes?: string
  recordedQuantity?: string
  observedQuantity?: string
  resolution?: string
}
export type MaterialGroup = {
  material: Material
  stockRecords: number
  quantities: Quantities
}
export type UnitGroup = {
  unit: string
  stockRecords: number
  quantities: Quantities
}
export type Threshold = {
  locationId: string
  material: Material
  minimumQuantity: string
}
export type Overview = {
  asOf: string
  counts: {
    stockRecords: number
    materials: number
    batches: number
    locations: number
  }
  byUnit: UnitGroup[]
  byMaterial: MaterialGroup[]
  recentMovements: Movement[]
  alerts: Alert[]
  locations: (InventoryLocation & {
    stockRecords: number
    byUnit: UnitGroup[]
    byMaterial: MaterialGroup[]
  })[]
  thresholds: Threshold[]
}
export type NearbyLocation = InventoryLocation & {
  availableQuantity: string | null
  distanceKm: number | null
}
export type Nearby = {
  items: NearbyLocation[]
  missingCoordinates: NearbyLocation[]
}
export type Recommendation = {
  covered: boolean
  requiredQuantity: string
  remainingQuantity: string
  items: {
    stockId: string
    batch: Batch
    location: InventoryLocation
    rankingDate: string | null
    suggestedQuantity: string
    availableQuantity: string
    explanation: string
  }[]
}
export type WorkspaceProps = {
  access: Access
  scope: Scope
  context: Context
  revision: number
  change: (message: string, approvalId?: string) => void
  clearNotice: () => void
}
export type StockPage = Page<Stock>

export function inventoryLink(
  tab: string,
  filters: Record<string, string | undefined> = {},
) {
  return '/inventory' + query({ tab, ...filters })
}

export function mutation(
  access: Access,
  path: string,
  method: string,
  body?: Record<string, unknown>,
) {
  return api(path, access.session, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

export function useInventoryForm(
  access: Access,
  done: (message: string, approvalId?: string) => void,
) {
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const attempt = useRef<{ payload: string; key: string } | undefined>(
    undefined,
  )
  async function submit(
    event: FormEvent<HTMLFormElement>,
    perform: (values: FormData, key: string) => Promise<unknown>,
    message: string,
    approvalOperation?: 'Adjustment' | 'Reconciliation',
  ) {
    event.preventDefault()
    if (pending.current) return
    const values = new FormData(event.currentTarget)
    const payload = JSON.stringify(Array.from(values))
    if (attempt.current?.payload !== payload)
      attempt.current = { payload, key: crypto.randomUUID() }
    pending.current = true
    setBusy(true)
    setError(undefined)
    try {
      const result = await perform(values, attempt.current.key)
      attempt.current = undefined
      if (approvalOperation && isApprovalResult(result))
        done(
          stockApprovalMessage(result, approvalOperation),
          result.approvalRequestId,
        )
      else done(message)
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) access.expire()
      setError(failure)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return { error, busy, submit }
}

export const value = (data: FormData, name: string) =>
  String(data.get(name) ?? '')
export const displayDate = (date?: string | null) => date?.slice(0, 10) || '—'
export const displayTime = (date: string) => new Date(date).toLocaleString()
export function eligibleLocations(context: Context, scope: Scope) {
  return context.locations.filter(
    (row) =>
      (!scope.companyId || row.company.id === scope.companyId) &&
      (!scope.projectId || row.project?.id === scope.projectId),
  )
}
