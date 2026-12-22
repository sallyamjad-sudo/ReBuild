export function label(key: string) {
  return key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .replace(/^./, (s) => s.toUpperCase())
}
export const areas = {
  'material-demand': 'Material demand',
  assessments: 'Surplus & shortage',
  optimization: 'Transfer vs purchase',
  'what-if': 'What-if simulation',
  procurement: 'BOQ & procurement',
  suppliers: 'Supplier intelligence',
  analytics: 'Analytics & sustainability',
  predictive: 'Predictive analytics',
}
export type Area = keyof typeof areas
export function isPlanning(value?: string): value is Area {
  return !!value && Object.hasOwn(areas, value)
}
export type Grant = {
  code: string
  companyId: string
  projectId?: string
  siteId?: string
  expiresAt?: string | null
}
export type Scope = { companyId: string; projectId: string; siteId: string }
export type Assessment = {
  availableQuantity: string
  projectedDemand: string
  safetyStock: string
  surplusQuantity: string
  shortageQuantity: string
  assessmentDate: string
  locationId: string
  materialId: string
}
export type SupplierComparison = {
  currencyCode: string
  material: { baseUnit: string }
  requiredQuantity: string
  candidates: {
    id: string
    name: string
    evidenceCount: number
    coverage: string
  }[]
  ranking: { supplierId: string; quotationId: string; total: string }[]
}
export type Forecast = {
  materials: {
    material: { id: string; name: string; baseUnit: string }
    currentAvailableQuantity: string | null
    demand: { status: string; quantity?: string }
    consumption: { status: string; quantity?: string }
  }[]
}
export type Simulation = {
  baseline: Run
  scenarios: {
    name: string
    result: Run
    comparison: {
      cost: {
        comparable: boolean
        absolute: string | null
        reason: string | null
      }
    }
  }[]
}
export type Plan = {
  shipments?: {
    sourceId: string
    quantity: string
    trips: number
    arrival: string
    route: { distanceMeters: number } | null
  }[]
  category: string
  totalCost: string
  remaining: string
  transferQuantity: string
  purchaseQuantity: string
}
export type Run = {
  runId?: string
  currencyCode: string
  recommendedCategory: string | null
  plans: Plan[]
}
export type Receipt = {
  requestKey: string
  batchId: string
  locationId: string
  usable: string
  damaged: string
  quarantined: string
}
export type Line = {
  itemCode: string
  materialId: string
  description: string
  unit: string
  quantity: string
  estimatedUnitCost?: string
}
export type Fields = Record<string, string>
export type Action = {
  title: string
  permission: string
  path: string
  fields: string
  method?: 'GET' | 'POST' | 'PATCH'
  status?: string
  note?: string
}
const projects = '/projects/:projectId/'
const item = '/material-request-items/:requestItemId/'
const opt = item + 'optimization-runs'
const operations: Record<Area, Action[]> = {
  'material-demand': [
    {
      title: 'Material requests',
      permission: 'material_requests.read',
      method: 'GET',
      path: '/material-requests',
      fields: '',
    },
    {
      title: 'Calculate assessment',
      permission: 'surplus_shortage.create',
      path: '/surplus-shortage/locations/:locationId/assessments',
      fields:
        'locationId materialId safetyStock planningHorizonDays assessmentDate',
    },
  ],
  assessments: [
    {
      title: 'Calculate assessment',
      permission: 'surplus_shortage.create',
      path: '/surplus-shortage/locations/:locationId/assessments',
      fields:
        'locationId materialId safetyStock planningHorizonDays assessmentDate',
      note: 'Use the material base unit. Project demand must be assigned explicitly before site assessment.',
    },
  ],
  optimization: [
    {
      title: 'Compare sources',
      permission: 'optimization.run',
      path: opt,
      fields: 'requestItemId currencyCode deadline?',
    },
    {
      title: 'Review saved run',
      permission: 'optimization.read',
      path: opt + '/:runId',
      method: 'GET',
      fields: 'requestItemId runId',
      note: 'Historical recommendation. Availability and prices may have changed.',
    },
    {
      title: 'Confirm transfer',
      permission:
        'optimization.run optimization.read material_matching.confirm',
      path: opt + '/:runId/confirm-transfer',
      fields: 'requestItemId runId',
      note: 'Only complete transfer recommendations. The server checks the plan again before reserving stock.',
    },
  ],
  'what-if': [
    {
      title: 'Simulate',
      permission: 'optimization.run',
      path: item + 'what-if-simulations',
      fields:
        'requestItemId currencyCode deadline? name requiredQuantity scenarioDeadline? sourceId? maxQuantity? unitPrice?',
      note: 'Simulation only. Compare a scenario against the same baseline without booking stock.',
    },
  ],
  suppliers: [
    {
      title: 'Compare quotes',
      permission: 'supplier-intelligence.read',
      path: '/companies/:companyId/supplier-intelligence/compare',
      fields: 'materialId requiredQuantity currencyCode deadlineTime?',
      note: 'Company evidence only. Unknown quality or delivery history is not a score.',
    },
    {
      title: 'Supplier scorecard',
      permission: 'supplier-intelligence.read',
      path: projects + 'suppliers/:supplierId/scorecard',
      fields: 'supplierId',
      method: 'GET',
    },
  ],
  analytics: ['overview', 'materials', 'sustainability'].map((view) => ({
    title: view,
    permission: 'analytics.read',
    path: projects + 'analytics/' + view,
    fields: 'materialId? from? to?',
    method: 'GET',
    note: 'Actual movements, planned demand and recommendations are reported separately. No simulated savings.',
  })),
  predictive: ['forecast', 'anomalies'].map((view) => ({
    title: view,
    permission: 'predictive-analytics.read',
    path: projects + 'predictive-analytics/' + view,
    fields:
      'materialId? historyWeeks? ' +
      (view === 'forecast' ? 'horizonDays?' : 'to?'),
    method: 'GET',
    note: 'Statistical estimates and rule-based anomalies. Insufficient data is not a zero forecast.',
  })),
  procurement: [
    {
      title: 'BOQs',
      permission: 'boq.read',
      path: 'boqs',
      method: 'GET',
      fields: '',
    },
    {
      title: 'Revision & demands',
      permission: 'boq.read',
      path: 'boqs/:boqId',
      method: 'GET',
      fields: 'boqId',
    },
    {
      title: 'Create BOQ',
      permission: 'boq.write',
      path: 'boqs',
      fields: 'code title items',
    },
    {
      title: 'Revise BOQ',
      permission: 'boq.write',
      path: 'boqs/:boqId/revisions',
      fields: 'boqId title items',
    },
    {
      title: 'Approve BOQ',
      permission: 'boq.approve',
      path: 'boqs/:boqId/approve',
      fields: 'boqId',
    },
    {
      title: 'Link demand',
      permission: 'procurement.write',
      path: 'material-demands/:demandId/request-link',
      fields: 'demandId requestItemId',
    },
    {
      title: 'Requests',
      permission: 'procurement.read',
      path: 'purchase-requests',
      method: 'GET',
      fields: '',
    },
    {
      title: 'New request',
      permission: 'procurement.write',
      path: 'purchase-requests',
      fields:
        'clientReference demandId quantity optimizationOptionLineId? justification?',
    },
    {
      title: 'Approval status',
      permission: 'procurement.read approval.request.read',
      path: 'purchase-requests/:requestId/approval',
      method: 'GET',
      fields: 'requestId',
    },
    ...['PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'CANCELLED'].map(
      (status, i) => ({
        title: [
          'Submit request',
          'Approve request',
          'Reject request',
          'Cancel request',
        ][i],
        permission:
          i === 1 || i === 2 ? 'procurement.approve' : 'procurement.write',
        path: 'purchase-requests/:requestId/status',
        fields: 'requestId' + (i ? ' stepId? reason?' : ''),
        method: 'PATCH' as const,
        status,
        note: 'Configured workflows require an active approval step. A separate authorized approver is required.',
      }),
    ),
    {
      title: 'Orders',
      permission: 'procurement.read',
      path: 'purchase-orders',
      method: 'GET',
      fields: '',
    },
    {
      title: 'Prepare order',
      permission: 'procurement.order',
      path: 'purchase-orders',
      fields:
        'purchaseRequestItemId supplierCommitmentId orderNumber quantity expectedDeliveryDate?',
    },
    ...['ISSUED', 'CANCELLED'].map((status, i) => ({
      title: i ? 'Cancel order' : 'Issue order',
      permission: i ? 'procurement.order' : 'procurement.issue',
      path: 'purchase-orders/:orderId/status',
      fields: 'orderId',
      method: 'PATCH' as const,
      status,
    })),
    {
      title: 'Receive order',
      permission:
        'procurement.receive inventory_stock.create stock_movement.create',
      path: 'purchase-orders/:orderId/receipts',
      fields:
        'orderId requestKey batchId locationId usable damaged quarantined',
      note: 'Single-line issued orders only. Use the order unit and an existing supplier batch. Reuse the same receipt key for retries. Only usable quantity fulfills demand.',
    },
    {
      title: 'Documents',
      permission: 'documents.read',
      path: 'documents/:target/:targetId',
      fields: 'target targetId',
      method: 'GET',
    },
    {
      title: 'Attach document',
      permission: 'documents.write',
      path: 'documents/:target/:targetId',
      fields: 'target targetId kind? previousDocumentId? file',
    },
    {
      title: 'Download',
      permission: 'documents.read',
      path: 'documents/:target/:targetId/:documentId/content',
      fields: 'target targetId documentId',
      method: 'GET',
    },
  ].map((a) => ({
    ...a,
    path: projects + a.path,
    method: a.method as Action['method'],
  })),
}
export function actions(area: Area, grants: Grant[], scope: Scope) {
  return operations[area].filter((a) =>
    a.permission
      .split(' ')
      .every((code) =>
        grants.some(
          (g) =>
            g.code === code &&
            g.companyId === scope.companyId &&
            (!g.expiresAt || Date.parse(g.expiresAt) > Date.now()) &&
            (!g.projectId || g.projectId === scope.projectId) &&
            (!g.siteId || g.siteId === scope.siteId) &&
            !(
              g.projectId &&
              (a.path.startsWith('/companies/') ||
                (code === 'procurement.order' && a.title === 'Prepare order'))
            ) &&
            !(
              g.siteId &&
              a.path.startsWith('/projects/') &&
              !['stock_movement.create', 'inventory_stock.create'].includes(
                code,
              )
            ),
        ),
      ),
  )
}
export const uuid =
  '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
export const targets = [
  'boqs',
  'purchase-requests',
  'purchase-orders',
  'supplier-quotations',
]
export function requestFor(
  a: Action,
  scope: Scope,
  fields: Fields,
  items: Line[] = [],
) {
  const data = { ...fields }
  if (a.path === '/material-requests') {
    data.companyId = scope.companyId
    if (scope.projectId) data.projectId = scope.projectId
  }
  const values: Fields = { ...scope, ...data }
  let path = a.path.replace(/:(\w+)/g, (_, k: string) => {
    const value = values[k]
    if (
      k === 'target'
        ? !targets.includes(value)
        : !new RegExp('^' + uuid + '$').test(value)
    )
      throw Error('Invalid ' + k)
    delete data[k]
    return encodeURIComponent(value)
  })
  const method = a.method ?? 'POST'
  if (method === 'GET') {
    const q = new URLSearchParams(data).toString()
    if (q) path += '?' + q
    return { path, method, body: undefined }
  }
  let body: object = { ...data, ...(a.status ? { status: a.status } : {}) }
  if (a.fields.includes('items')) body = { ...body, items }
  if (data.planningHorizonDays)
    body = { ...body, planningHorizonDays: Number(data.planningHorizonDays) }
  if (data.deadlineTime) {
    const { deadlineTime, ...rest } = data
    body = { ...rest, deadline: new Date(deadlineTime).toISOString() }
  }
  if (path.endsWith('/what-if-simulations')) {
    const {
      currencyCode,
      deadline,
      name,
      requiredQuantity,
      scenarioDeadline,
      sourceId,
      maxQuantity,
      unitPrice,
    } = data
    if (!sourceId && (maxQuantity || unitPrice))
      throw Error('Choose a source for a price or capacity override.')
    body = {
      currencyCode,
      deadline,
      scenarios: [
        {
          name,
          overrides: {
            requiredQuantity,
            deadline: scenarioDeadline,
            sources: sourceId
              ? [{ sourceId, maxQuantity, unitPrice }]
              : undefined,
          },
        },
      ],
    }
  }
  if (path.endsWith('/receipts')) {
    const { requestKey, batchId, locationId, usable, damaged, quarantined } =
      data
    if (![usable, damaged, quarantined].some((x) => /[1-9]/.test(x)))
      throw Error('Enter a positive receipt quantity.')
    body = {
      requestKey,
      batchId,
      locationId,
      usable,
      damaged,
      quarantined,
    } satisfies Receipt
  }
  return { path, method, body: JSON.stringify(body) }
}
