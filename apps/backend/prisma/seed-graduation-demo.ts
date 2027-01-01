import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { assertGraduationSeedTarget } from './graduation-seed-target.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
assertGraduationSeedTarget(url, process.env.NODE_ENV);
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
const synthetic = '[SYNTHETIC GRADUATION DEMO]';
const projects = [
  ['DEMO-TOWER', 'Residential Tower', 'Steel surplus; concrete and electrical demand.'],
  ['DEMO-COMM', 'Commercial Building', 'Steel demand and inter-project transfer scenario.'],
  ['DEMO-RENOV', 'Renovation Project', 'Procurement and supplier comparison scenario.'],
] as const;
const materialSpecs = [
  ['STEEL-REBAR-16', 'Reinforcing steel bar 16 mm', 'kg'], ['STEEL-REBAR-12', 'Reinforcing steel bar 12 mm', 'kg'],
  ['CONC-C30', 'Ready-mix concrete C30', 'm3'], ['CEMENT-OPC', 'Ordinary Portland cement', 'bag'],
  ['BLOCK-200', 'Concrete block 200 mm', 'each'], ['SAND-WASH', 'Washed construction sand', 'm3'],
  ['AGG-20', 'Crushed aggregate 20 mm', 'm3'], ['CABLE-4C', 'Copper cable 4 core', 'm'],
  ['PIPE-PPR-25', 'PPR pipe 25 mm', 'm'], ['PAINT-EXT', 'Exterior coating', 'L'],
  ['TILE-CER', 'Ceramic floor tile', 'm2'], ['GYPSUM-BOARD', 'Gypsum board', 'sheet'],
  ['WATERPROOF', 'Waterproofing membrane', 'roll'], ['FORM-PLY', 'Formwork plywood', 'sheet'],
  ['FASTENER-MIX', 'Construction fastener assortment', 'box'],
] as const;

async function main() {
  const ident = await prisma.$queryRawUnsafe<Array<{ db: string; role: string; is_superuser: boolean }>>('select current_database() as db, current_user as role, (select rolsuper from pg_roles where rolname=current_user) as is_superuser');
  const acceptance = process.env.REBUILD_GRADUATION_ACCEPTANCE === '1';
  if (
    (acceptance && (ident[0]?.db !== 'rebuild_graduation_acceptance' || ident[0]?.role !== 'rebuild_graduation_app')) ||
    (!acceptance && (ident[0]?.db !== 'rebuild_demo' || ident[0]?.role !== 'rebuild')) ||
    ident[0]?.is_superuser
  ) throw new Error('Refusing to seed: PostgreSQL identity mismatch or privileged role');
  const companies = await prisma.company.findMany({ where: { name: 'ReBuild Demo Company' }, select: { id: true } });
  if (companies.length !== 1) throw new Error(`Expected exactly one ReBuild Demo Company; found ${companies.length}`);
  const companyId = companies[0].id;
  const admin = await prisma.user.findUnique({ where: { email: 'jana@rebuild.demo' } });
  if (!admin) throw new Error('Expected existing Jana demo administrator');
  const existingProjects = await prisma.project.findMany({ where: { companyId, code: { in: projects.map(p => p[0]) } }, select: { code: true } });
  const knownCodes = new Set(existingProjects.map(p => p.code));
  if (existingProjects.length && existingProjects.length !== projects.length) throw new Error(`Conflicting partial demo project namespace: ${[...knownCodes].join(', ')}`);

  const ids: { project: string; sites: string[]; warehouse: string; location: string }[] = [];
  await prisma.$transaction(async tx => {
    const categorySpecs = [['STRUCT', 'Structural'], ['CIVIL', 'Civil'], ['MEP', 'MEP'], ['FINISH', 'Finishes'], ['GENERAL', 'General']] as const;
    const categories = new Map<string, string>();
    for (const [code, name] of categorySpecs) {
      const c = await tx.materialCategory.upsert({ where: { code }, create: { code, name, description: `${synthetic} material category` }, update: {} });
      categories.set(code, c.id);
    }
    const materials: { id: string; code: string; name: string; unit: string }[] = [];
    for (let i = 0; i < materialSpecs.length; i++) {
      const [code, name, unit] = materialSpecs[i];
      const category = i < 2 ? 'STRUCT' : i < 7 ? 'CIVIL' : i < 9 ? 'MEP' : i < 13 ? 'FINISH' : 'GENERAL';
      const m = await tx.material.upsert({ where: { code }, create: { code, name, baseUnit: unit, categoryId: categories.get(category)!, description: `${synthetic} — ${name}` }, update: {} });
      materials.push({ id: m.id, code, name, unit });
    }
    const suppliers = [];
    for (let i = 1; i <= 5; i++) suppliers.push(await tx.supplier.upsert({ where: { id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` }, create: { id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, companyId, name: `${synthetic} Supplier ${i}`, contactEmail: `supplier${i}@demo.invalid`, status: 'ACTIVE' }, update: {} }));
    for (const [index, [code, name, desc]] of projects.entries()) {
      const p = await tx.project.upsert({ where: { companyId_code: { companyId, code } }, create: { companyId, code, name: `${synthetic} ${name}`, description: `${synthetic} ${desc}`, status: 'ACTIVE' }, update: {} });
      const siteCount = index === 0 ? 2 : index === 1 ? 2 : 1;
      const siteIds: string[] = [];
      for (let s = 1; s <= siteCount; s++) {
        const siteName = `${synthetic} ${name} Site ${s}`;
        let site = await tx.site.findFirst({ where: { projectId: p.id, name: siteName } });
        site ??= await tx.site.create({ data: { projectId: p.id, name: siteName, address: 'Synthetic demo location, Riyadh', status: 'ACTIVE' } });
        siteIds.push(site.id);
        if (!await tx.inventoryLocation.findFirst({ where: { siteId: site.id } })) await tx.inventoryLocation.create({ data: { companyId, siteId: site.id } });
      }
      const warehouseName = `${synthetic} ${name} Warehouse`;
      let warehouse = await tx.warehouse.findFirst({ where: { companyId, projectId: p.id, name: warehouseName } });
      warehouse ??= await tx.warehouse.create({ data: { companyId, projectId: p.id, name: warehouseName, warehouseType: 'PROJECT', address: 'Synthetic demo location, Riyadh' } });
      let location = await tx.inventoryLocation.findFirst({ where: { warehouseId: warehouse.id } });
      location ??= await tx.inventoryLocation.create({ data: { companyId, warehouseId: warehouse.id } });
      ids.push({ project: p.id, sites: siteIds, warehouse: warehouse.id, location: location.id });
    }
    const offerIds: string[] = [];
    for (const [i, m] of materials.entries()) {
      const supplier = suppliers[i % suppliers.length];
      let offer = await tx.supplierMaterialOffer.findFirst({ where: { supplierId: supplier.id, materialId: m.id } });
      offer ??= await tx.supplierMaterialOffer.create({ data: { supplierId: supplier.id, materialId: m.id, unitPrice: 10 + i, currencyCode: 'SAR', minimumOrderQuantity: 1, estimatedLeadTimeDays: 5 + i % 5, isActive: true } });
      offerIds.push(offer.id);
      const batchCode = `SYN-${m.code}`;
      let batch = await tx.materialBatch.findFirst({ where: { ownerCompanyId: companyId, materialId: m.id, batchCode } });
      batch ??= await tx.materialBatch.create({ data: { ownerCompanyId: companyId, materialId: m.id, batchCode, supplierId: supplier.id, receivedAt: new Date('2026-11-01T00:00:00Z') } });
      const location = ids[i % ids.length].location;
      let stock = await tx.inventoryStock.findFirst({ where: { batchId: batch.id, locationId: location } });
      stock ??= await tx.inventoryStock.create({ data: { batchId: batch.id, locationId: location, usableQuantity: i < 2 ? 800 : 40 } });
      if (i < 2) {
        const project = ids[0].project;
        const allocation = await tx.projectAllocation.findFirst({ where: { inventoryStockId: stock.id, projectId: project } });
        if (!allocation) await tx.projectAllocation.create({ data: { inventoryStockId: stock.id, projectId: project, quantity: 300 } });
      }
      if (i < 5) {
        const boqCode = `DEMO-BOQ-${projects[i % 3][0]}`;
        const project = ids[i % 3];
        let boq = await tx.bOQ.findFirst({ where: { projectId: project.project, code: boqCode, version: 1 } });
        if (!boq) {
          boq = await tx.bOQ.create({ data: { projectId: project.project, code: boqCode, title: `${synthetic} Bill of Quantities`, version: 1, status: 'DRAFT', preparedById: admin.id } });
        }
        const itemCode = `ITEM-${m.code}`;
        let item = await tx.bOQItem.findFirst({ where: { boqId: boq.id, itemCode } });
        if (!item) item = await tx.bOQItem.create({ data: { boqId: boq.id, itemCode, description: `${synthetic} ${m.name}`, materialId: m.id, quantity: 120, unit: m.unit, estimatedUnitCost: 15 } });
      }
    }
    // Keep seeded BOQs in DRAFT; the approval service creates their demands.
    for (let i = 0; i < 3; i++) {
      const code = `DEMO-BOQ-${projects[i][0]}`;
      let boq = await tx.bOQ.findFirst({ where: { projectId: ids[i].project, code, version: 1 } });
      if (!boq) boq = await tx.bOQ.create({ data: { projectId: ids[i].project, code, title: `${synthetic} ${projects[i][1]} BOQ`, version: 1, status: 'DRAFT', preparedById: admin.id } });
      const mat = materials[2 + i];
      if (!await tx.bOQItem.findFirst({ where: { boqId: boq.id, itemCode: 'DEMO-PRIMARY' } })) {
        await tx.bOQItem.create({ data: { boqId: boq.id, itemCode: 'DEMO-PRIMARY', description: `${synthetic} ${mat.name}`, materialId: mat.id, quantity: 120, unit: mat.unit, estimatedUnitCost: 15 } });
      }
    }
    for (let i = 0; i < 10; i++) {
      const projectIndex = i % 3;
      const project = ids[projectIndex];
      const marker = `${synthetic} REQUEST-${String(i + 1).padStart(2, '0')}`;
      let request = await tx.materialRequest.findFirst({ where: { companyId, notes: marker } });
      if (!request) {
        request = await tx.materialRequest.create({ data: { companyId, projectId: project.project, siteId: project.sites[0], requestedById: admin.id, status: 'SUBMITTED', priority: i % 3 === 0 ? 'HIGH' : 'NORMAL', notes: marker, materialRequestItems: { create: { materialId: materials[(i + 3) % materials.length].id, requestedQuantity: 50 + i * 5, unit: materials[(i + 3) % materials.length].unit } } } });
        const line = await tx.materialRequestItem.findFirst({ where: { requestId: request.id } });
        if (line && !await tx.materialDemand.findFirst({ where: { requestItemId: line.id } })) await tx.materialDemand.create({ data: { companyId, projectId: project.project, siteId: project.sites[0], materialId: line.materialId, requestItemId: line.id, requiredQuantity: line.requestedQuantity, source: 'MATERIAL_REQUEST', status: 'OPEN' } });
      }
    }
    for (const [i, offerId] of offerIds.slice(0, 5).entries()) {
      const offer = await tx.supplierMaterialOffer.findUniqueOrThrow({ where: { id: offerId }, include: { supplier: true, material: true } });
      let dispatch = await tx.fulfillmentLocation.findFirst({ where: { supplierId: offer.supplierId } });
      if (!dispatch) dispatch = await tx.fulfillmentLocation.create({ data: { companyId, supplierId: offer.supplierId, latitude: 24.7 + i / 100, longitude: 46.6 + i / 100, verifiedAt: new Date(), verifiedById: admin.id, metadata: { source: 'SYNTHETIC_GRADUATION_DEMO' } } });
      let quotation = await tx.supplierQuotation.findFirst({ where: { offerId, reference: `SYN-QUOTE-${i + 1}` } });
      if (!quotation) quotation = await tx.supplierQuotation.create({ data: { offerId, dispatchLocationId: dispatch.id, reference: `SYN-QUOTE-${i + 1}`, currencyCode: 'SAR', unit: offer.material.baseUnit, unitPrice: offer.unitPrice, minimumQuantity: 1, handlingFee: 0, deliveryFee: 0, deliveryIncludesTransport: true, validFrom: new Date('2026-01-01'), validUntil: new Date('2027-12-31') } });
      if (!quotation.approvedAt && !quotation.revokedAt) {
        const linkedOrder = await tx.purchaseOrderItem.findFirst({ where: { supplierCommitment: { quotationId: quotation.id } }, select: { id: true } });
        if (!linkedOrder && quotation.handlingFee === null) {
          quotation = await tx.supplierQuotation.update({ where: { id: quotation.id }, data: { handlingFee: 0 } });
        }
        const creatorAudit = await tx.auditLog.findFirst({ where: { companyId, entityType: 'SupplierQuotation', entityId: quotation.id, action: { in: ['SUPPLIER_QUOTATION_CREATED', 'SUPPLIER_QUOTATION_REVISED'] } }, select: { id: true } });
        // This is a real audit event for the synthetic quotation created by this seed.
        if (!creatorAudit) await tx.auditLog.create({ data: { companyId, actorUserId: admin.id, action: 'SUPPLIER_QUOTATION_CREATED', entityType: 'SupplierQuotation', entityId: quotation.id, newValues: { reference: quotation.reference, unitPrice: quotation.unitPrice.toString(), currencyCode: quotation.currencyCode, unit: quotation.unit }, occurredAt: new Date() } });
      }
      if (!await tx.supplierQuantityCommitment.findFirst({ where: { quotationId: quotation.id, reference: `SYN-COMMIT-${i + 1}` } })) await tx.supplierQuantityCommitment.create({ data: { quotationId: quotation.id, reference: `SYN-COMMIT-${i + 1}`, confirmedQuantity: 500, remainingQuantity: 500, confirmedAt: new Date(), readyAt: new Date(), expiresAt: new Date('2027-12-31'), supplierBatchRef: `SYN-BATCH-${i + 1}` } });
    }
  }, { timeout: 120000 });
  const counts = await Promise.all([
    prisma.company.count(), prisma.user.count(), prisma.role.count({ where: { companyId } }),
    prisma.project.count({ where: { companyId, code: { in: projects.map(p => p[0]) } } }),
    prisma.site.count({ where: { project: { companyId }, name: { startsWith: synthetic } } }),
    prisma.warehouse.count({ where: { companyId, name: { startsWith: synthetic } } }),
    prisma.material.count({ where: { code: { in: materialSpecs.map(m => m[0]) } } }),
    prisma.supplier.count({ where: { companyId, name: { startsWith: synthetic } } }),
    prisma.bOQ.count({ where: { title: { startsWith: synthetic } } }),
    prisma.materialRequest.count({ where: { companyId, notes: { startsWith: synthetic } } }),
    prisma.materialDemand.count({ where: { companyId, OR: [{ source: 'BOQ', boqItem: { boq: { title: { startsWith: synthetic } } } }, { source: 'MATERIAL_REQUEST', requestItem: { request: { notes: { startsWith: synthetic } } } }] } }),
    prisma.inventoryStock.count({ where: { batch: { ownerCompanyId: companyId, batchCode: { startsWith: 'SYN-' } } } }),
    prisma.supplierMaterialOffer.count({ where: { supplier: { companyId, name: { startsWith: synthetic } } } }),
    prisma.supplierQuantityCommitment.count({ where: { reference: { startsWith: 'SYN-COMMIT-' } } }),
  ]);
  console.log(JSON.stringify({ database: ident[0].db, databaseUser: ident[0].role, companyId, counts: Object.fromEntries(['companies','users','roles','projects','sites','warehouses','materials','suppliers','boqs','materialRequests','materialDemands','inventoryStocks','supplierOffers','supplierCommitments'].map((k,i)=>[k,counts[i]])) }));
}

try { await main(); } finally { await prisma.$disconnect(); }
