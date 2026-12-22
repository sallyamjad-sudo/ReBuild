export const projects = ['Nablus Residential Complex', 'Ramallah Commercial Center', 'Hebron Housing Project']
export const materials = ['Rebar', 'Cement', 'Concrete blocks', 'PVC pipes', 'Plywood']
export const demoCurrency = 'ILS'
export const currencies = [demoCurrency]
export const money = (value: number, currency = demoCurrency) => {
  const formatter = new Intl.NumberFormat('en', { style: 'currency', currency })
  return formatter
    .formatToParts(value)
    .map((part, index, parts) =>
      part.type === 'currency' && parts[index + 1]?.type === 'integer' ? part.value + ' ' : part.value,
    )
    .join('')
}

export const transferSource = 'Nablus Materials Yard'
export const demoUnitPrices: Record<string, number> = {
  Rebar: 2450,
  Cement: 31.5,
  'Concrete blocks': 8.75,
  'PVC pipes': 22,
  Plywood: 95,
}
export const demoSupplierFactor = [1, 1.12, 1.18]
export const number = (value: number) => value.toLocaleString('en')
export const units = ['t', 'bags', 'pcs', 'm', 'sheets']

export type Assessment = {
  id: string
  project: string
  material: string
  date: string
  stock: number
  demand: number
  reserve: number
  horizon: number
}
export function assessmentBalance(item: Assessment) {
  const balance = item.stock - item.demand - item.reserve
  return {
    surplus: Math.max(0, balance),
    shortage: Math.max(0, -balance),
    status: balance > 0 ? 'Surplus' : balance < 0 ? 'Shortage' : 'Balanced',
  }
}

export const assessments: Assessment[] = [
  {
    id: 'ASM-1042',
    project: projects[0],
    material: materials[0],
    date: '2026-11-28',
    stock: 58,
    demand: 25,
    reserve: 5,
    horizon: 30,
  },
  {
    id: 'ASM-1041',
    project: projects[1],
    material: materials[1],
    date: '2026-11-26',
    stock: 170,
    demand: 285,
    reserve: 5,
    horizon: 30,
  },
  {
    id: 'ASM-1040',
    project: projects[2],
    material: materials[2],
    date: '2026-11-24',
    stock: 1200,
    demand: 1150,
    reserve: 50,
    horizon: 30,
  },
]

export const anomalies = [
  ['Stock-issue spike', 'High', projects[0], 'Rebar', '42% above the eight-week average'],
  ['High quotation price', 'Medium', projects[1], 'Cement', '18% above comparable quotes'],
  [
    'Request-volume spike',
    'Medium',
    projects[2],
    'Concrete blocks',
    '3 more requests than the weekly average',
  ],
]

export const supplierNames = [
  'Al-Bireh Materials Supply',
  'Hebron Building Supply',
  'Bethlehem Materials Trading',
]

export function forecastMaterial(project: string, material: string, weeks: number, days: number) {
  const index = materials.indexOf(material)
  const sufficient = weeks >= 6 && project !== projects[2] && index >= 0 && index < 3
  const stock = [58, 170, 1200][index] ?? 0
  const daily = ([3, 8, 52][index] ?? 0) * (project === projects[0] ? 1 : 0.8)
  const forecast = Math.round(days * daily)
  const depletion = daily ? Math.ceil(stock / daily) : 0
  return { index, sufficient, stock, forecast, depletion, shortage: Math.max(0, forecast - stock) }
}

export const demoOrders = [
  {
    id: 'PO-203',
    request: 'PR-303',
    demand: 'DEM-102',
    material: 'Cement',
    quantity: 285,
    vendor: supplierNames[0],
    unitRate: demoUnitPrices.Cement,
    status: 'Issued',
    date: '2026-11-28',
  },
  {
    id: 'PO-204',
    request: 'PR-304',
    demand: 'DEM-101',
    material: 'Rebar',
    quantity: 120,
    vendor: supplierNames[1],
    unitRate: demoUnitPrices.Rebar * demoSupplierFactor[1],
    status: 'Pending approval',
    date: '2026-11-30',
  },
]

export function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function demoPdf() {
  const stream = 'BT /F1 18 Tf 48 750 Td (ReBuild sample document) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = pdf.length
    pdf += index + 1 + ' 0 obj\n' + object + '\nendobj\n'
    return offset
  })
  const start = pdf.length
  pdf +=
    'xref\n0 6\n0000000000 65535 f \n' +
    offsets.map((offset) => String(offset).padStart(10, '0') + ' 00000 n \n').join('')
  pdf += 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF'
  return new Blob([pdf], { type: 'application/pdf' })
}
