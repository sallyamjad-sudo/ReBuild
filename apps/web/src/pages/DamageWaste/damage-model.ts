export type Person = { firstName: string; lastName: string }
export type CaseRow = {
  id: string; code: string; companyId: string; locationId: string; locationName: string; inventoryStockId: string;
  projectId?: string; projectName: string; materialId: string; material: string; materialCode: string;
  batchId: string; batchCode: string; unit: string; reason: string; description: string;
  status: string; remaining: string; reportedQuantity: string; assessedQuantity: string;
  heldQuantity: string | null; sourceCondition: string | null; reportedAt: string; reportedBy: Person;
  thumbnail?: Evidence | null;
}
export type UnitTotal = {
  unit: string; reported: string; recovered: string; restricted: string; recycled: string; disposed: string;
  quarantined: string; damaged: string; remaining: string; diversion: string | null;
}
export type Alert = {
  id: string; type: string; severity: string; subject: string; explanation: string;
  observed: number; threshold: number; window: string; action: string;
  supporting: { id: string; code: string }[];
}
export type Dashboard = {
  items: CaseRow[]; page: number; pageSize: number; total: number; canReport: boolean; alerts: Alert[];
  damageRate: { explanation: string };
  metrics: { open: number; awaiting: number; units: UnitTotal[]; finances: {
    currency: string; recoveryCosts: string | null; wasteCosts: string | null; proceeds: string | null;
    estimatedNet: string | null;
  }[] };
}
export type Source = 'USABLE' | 'QUARANTINED' | 'DAMAGED'
export type Stock = {
  id: string; projectId?: string; projectName: string; locationName: string; locationId: string;
  material: string; materialCode: string; batchCode: string; unit: string; physical: string;
  free: string; reserved: string; eligible: Record<Source, string>;
}
export type Evidence = {
  id: string; filename: string; description: string | null; stage: string; uploadedAt: string;
  uploadedBy: Person; assessmentId?: string; recoveryId?: string; wasteId?: string;
}
export type TimelineEvent = {
  id: string; type: string; actor: Person; occurredAt: string; quantity: string | null;
  details?: { reason?: string; notes?: string; movementIds?: string[]; status?: string; evidenceId?: string };
}
export type Option = {
  option: string; excluded: string | null; cost: string | null; value: string | null; net: string | null;
  quantity: string | null; rank: number | null; missing: string[]; explanation: string;
}
export type Decision = {
  id: string; currency: string; quantity: string; eligibilityCurrent: boolean;
  result: { options: Option[]; recommended: string[]; comparisonComplete: boolean };
}
export type Operation = {
  id: string; recoveryType?: string; wasteType?: string; status: string; quantity: string;
  estimatedCost: string | null; actualCost: string | null; currency: string | null;
  completedAt: string | null; completedBy: Person | null; approvedBy?: Person; verifiedBy?: Person;
  proposedById?: string; verifiedQuantity?: string; verificationNotes?: string;
  intendedApplication?: string; approvalRequest?: { id: string; status: string };
  reason?: string; handlingDetails?: string; notes?: string; actualProceeds?: string; estimatedProceeds?: string;
}
export type Assessment = {
  id: string; assessedQuantity: string; available: string; condition: string;
  findings: string; assessedAt: string; assessedBy: Person; recommendations: string | null;
  permittedOperations: string[]; restrictions: string | null; alternativeApplication: string | null;
  eligibleOptions: string[];
  reuseCleared: boolean; materialRecoverys: Operation[]; wasteRecords: Operation[]; decisionRuns: Decision[];
}
export type CaseDetail = CaseRow & {
  managed: boolean; receipt: { id: string; transferId: string } | null; inspectionId: string | null;
  evidence: Evidence[]; assessments: Assessment[]; timeline: TimelineEvent[];
  balances: { usableQuantity: string; quarantinedQuantity: string; damagedQuantity: string };
  movements: { id: string; condition: string; movementType: string; quantity: string; sourceLocationId?: string }[];
  impacts: { id: string; quantity: string; previousQuantity: string; status: string; projectName: string | null;
    requestId: string | null; requestItemId: string | null; canMatch: boolean }[];
  capabilities: Record<'report' | 'assess' | 'propose' | 'approveRecovery' | 'verifyRecovery' | 'completeRecovery' |
    'completeWaste' | 'evidence' | 'upload', boolean> & { actor: string };
}

export const reasons = ['STORAGE_DAMAGE', 'TRANSPORT_DAMAGE', 'DEFECTIVE', 'EXPIRED', 'ACCIDENT', 'OTHER']
export const statuses = ['REPORTED', 'UNDER_INSPECTION', 'ASSESSED', 'RESOLVED', 'CANCELLED']
export const byCondition: Record<string, string[]> = {
  USABLE: ['RETURN_TO_STOCK', 'ALTERNATIVE_USE'],
  RECOVERABLE: ['REPAIR', 'REPROCESS', 'ALTERNATIVE_USE', 'RECYCLING', 'DISPOSAL'],
  RECYCLABLE: ['RECYCLING', 'DISPOSAL'],
  UNUSABLE: ['DISPOSAL'],
}
export const label = (value: string) => value.toLowerCase().replaceAll('_', ' ').replace(/^./, char => char.toUpperCase())
export const person = (value: Person | null | undefined) => value ? value.firstName + ' ' + value.lastName : ''
export const time = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
export function amount(quantity: string | null, unit: string) {
  if (quantity === null) return 'Unavailable'
  const singular = /^1(?:\.0+)?$/.test(quantity)
  if (unit === 'piece' || unit === 'pieces') unit = singular ? 'piece' : 'pieces'
  if (unit === 'unit' || unit === 'units') unit = singular ? 'unit' : 'units'
  return quantity + ' ' + unit
}
export const isWaste = (type: string) => ['RECYCLING', 'DISPOSAL'].includes(type)

function thousandths(text: string) {
  const [whole, fraction = ''] = text.replace(/^-/, '').split('.')
  const value = BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, '0'))
  return text.startsWith('-') ? -value : value
}
export function quantityValid(value: string, maximum: string) {
  if (!/^\d{1,15}(\.\d{1,3})?$/.test(value)) return false
  const count = thousandths(value)
  return count > 0n && count <= thousandths(maximum)
}

export function mayAffectCommitments(quantity: string, free: string, source: Source) {
  return source === 'USABLE' && /^\d{1,15}(\.\d{1,3})?$/.test(quantity) && thousandths(quantity) > thousandths(free)
}

export const timelineLabels: Record<string, string> = {
  REPORTED: 'Damage reported', RECEIPT_LINKED: 'Physical damaged receipt linked', QUARANTINED: 'Stock moved to quarantine',
  EXISTING_AFFECTED_STOCK_LINKED: 'Existing affected stock claimed', RESERVATION_AFFECTED: 'Reservation reduced or released',
  ALLOCATION_REDUCED: 'Project stock allocation reduced', INSPECTION_STARTED: 'Technical inspection started',
  ASSESSED_PORTION: 'Technical assessment recorded', OPTIONS_COMPARED: 'Recovery and waste options compared',
  WASTE_APPROVAL_CLOSED: 'Waste approval closed', WASTE_COMPLETED: 'Waste removal confirmed',
  RESOLVED: 'Report resolved', CANCELLED: 'Report cancelled', EVIDENCE_UPLOADED: 'Photographic evidence added',
}
