export const tracePath = '/traceability'
export type Kind = 'BATCH' | 'STOCK'
export type SymbolType = 'QR' | 'BARCODE'
export type Actor = { firstName: string; lastName: string }
export type Place = { id: string; name: string; projectName?: string; projectId?: string }
export type Material = { id: string; name: string; code: string; baseUnit: string; category?: { name: string } }
export type Target = { id: string; kind: Kind; batchCode: string; material: Material; location: Place | null }
export type Code = {
  id: string; value: string; kind: Kind; type: SymbolType; status: 'ACTIVE' | 'REVOKED'; targetId: string;
  batchId: string; batchCode: string; material: Material; location: Place | null; generatedAt: string;
  revokedAt?: string; revokeReason?: string; replacesId?: string; issuedBy?: Actor; revokedBy?: Actor;
  successors?: { id: string; codeValue: string; status: string }[];
}
export type Scan = {
  result: 'SUCCESS' | 'INVALID' | 'DENIED'; reasonCode: string; message: string; identifier?: Code;
  actions: { label: string; href: string }[]; warnings: string[]; scannedAt: string;
}
export type Event = { id: string; at: string; type: string; category: string; actor?: Actor; location?: Place;
  destination?: Place; quantity?: string; notes?: string; href?: string; custody?: boolean }
export type ScanRow = { id: string; at: string; result: string; scanType: string; source?: string; actor: Actor;
  reasonCode?: string; identifier?: Code; location?: Place }
export type Page<T> = { items: T[]; hasMore: boolean; capabilities?: Record<string, boolean> }
export type History<T> = { items: T[]; next: string | null }
export type Alert = { id: string; label: string; type: string; severity: string; count: number; threshold: number;
  at: string; href: string; material?: string; location?: string; review: string }
export type Dashboard = {
  activeQr: number; activeBarcodes: number; revoked: number;
  batches: { covered: number; total: number }; stocks: { covered: number; total: number };
  scans: { success: number; invalid: number; denied: number; successRate: number | null };
  alerts: Alert[]; recent: ScanRow[]; capabilities: Record<string, boolean>;
}
export const human = (value: string) => value.replaceAll('_', ' ').toLowerCase().replace(/^./, text => text.toUpperCase())
export const name = (value?: Actor) => value ? value.firstName + ' ' + value.lastName : ''
export const when = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
export const passportHref = (kind: Kind, id: string) => tracePath + '?passport=' + kind + ':' + id
export const uuidPattern = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i
export const codeFormat = /^RB1[A-F0-9]{32}$/
export const quantity = (amount: string, unit: string) =>
  amount + ' ' + (unit === 'pieces' && /^1(?:\.0+)?$/.test(amount) ? 'piece' : unit)
