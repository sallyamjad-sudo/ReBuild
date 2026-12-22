import type { Material } from '../Inventory/inventory-api'

export type Mode = 'STANDARD' | 'AI_ASSISTED'
export type AiStatus = { state: 'DISABLED' | 'COLD' | 'INITIALIZING' | 'READY' | 'UNAVAILABLE'; reason: string | null; model: string }
export type Priority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT'
export type Destination = {
  id: string; name: string; status: string; capabilities: string[]
  project: { id: string; name: string; status: string; company: { id: string; name: string } }
}
export type Rule = { attributeId: string; operator: 'eq' | 'min' | 'max' | 'range' | 'in'; unit?: string | null;
  value?: string | number | boolean; min?: number; max?: number; values?: string[] }
export type Requirements = { version: 1; attributes: Rule[]; allowAlternatives?: boolean; description?: string }
export type Item = {
  id: string; materialId: string; material?: Material; unit: string; requestedQuantity: string
  singleBatchOnly: boolean; technicalRequirements: Requirements | null
}
export type Request = {
  id: string; siteId: string; status: string; priority: Priority; notes: string | null; requiredByDate: string | null
  materialRequestItems: Item[]
}
export type Check = {
  code: string; name: string; unit: string | null; actual: unknown; baseline: unknown
  mandatory: boolean; passed: boolean; requirement: Rule | null
}
export type Candidate = {
  inventoryStockId: string; rank: number; eligibleQuantity: string; proposedQuantity: string; matchScore: string
  inventoryStock?: {
    batch: { batchCode: string; expiresAt: string | null; material: Material }
    location: { site?: { name: string; project?: { name: string } }; warehouse?: { name: string; project?: { name: string } } }
  }
  explanation?: {
    locationMatch?: string; batchCode?: string; technicalChecks?: Check[]; mandatoryTechnicalPassed?: boolean
    softPreference?: number; distanceKm?: number | null; semanticCosine?: number | null; scoreBreakdown?: Record<string, number>
    availableWithoutAllocation?: string; availableFromProjectAllocations?: string
  }
}
export type Advisory = {
  materialId: string; name: string; code: string; unit: string; classification: string; reason: string
  policyReference: string | null; technicalChecks: Check[]; semanticCosine: number | null
}
export type Confirmation = { id: string; reservations: { id: string; quantity: string; projectAllocationId: string | null }[] }
export type Result = {
  id: string | null; status: 'FULL_MATCH' | 'PARTIAL_MATCH' | 'NO_MATCH' | 'ALREADY_COVERED'; algorithmVersion: string
  requestedQuantity: string; proposedCoveredQuantity: string; remainingQuantity: string; executedAt: string; expiresAt: string | null
  matchConfirmation?: { id: string } | null
  metadata?: {
    requestedMode: Mode; actualMode: Mode; fallbackReason: string | null; model: AiStatus | null
    originalRequestedQuantity: string; alreadyCoveredQuantity: string; coveragePercentage: number; executionMs: number; inferenceMs: number
  } | null
  matchCandidates: Candidate[]; advisoryAlternatives?: Advisory[]
}

export const modeLabel = (mode: Mode) => mode === 'AI_ASSISTED' ? 'AI-Assisted Matching' : 'Standard Matching'
export const resultLabel: Record<Result['status'], string> = {
  FULL_MATCH: 'Full match', PARTIAL_MATCH: 'Partial match', NO_MATCH: 'No match', ALREADY_COVERED: 'Demand already covered',
}
export const resultState = (result: Result, now = Date.now()) => result.matchConfirmation ? 'Confirmed'
  : result.expiresAt && Date.parse(result.expiresAt) <= now ? 'Expired' : result.id ? 'Active' : 'Preview'
export const exactQuantity = (value: string, unit: string) => `${value} ${unit}`

export function displayError(error: unknown) {
  return error instanceof Error ? error.message : 'The request could not be completed.'
}
