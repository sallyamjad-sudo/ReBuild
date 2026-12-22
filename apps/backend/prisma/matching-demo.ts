import { randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { hash } from 'argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';

const url = new URL(process.env.DATABASE_URL ?? '');
if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.port !== '15433' ||
  url.pathname !== '/rebuild_matching_qa') throw new Error('Demo requires localhost:15433/rebuild_matching_qa');
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.href }) });
const label = randomUUID().slice(0, 8);
const when = (days: number) => Date.parse(new Date().toISOString().slice(0, 10)) + days * 86_400_000;
const users = await Promise.all(['manager', 'requester', 'confirmer', 'restricted', 'driver', 'approver', 'unassigned-driver'].map(async (role) => {
  const password = randomBytes(18).toString('base64url');
  return { role, email: `matching-${role}-${label}@example.invalid`, password, passwordHash: await hash(password) };
}));
const requests = ['read', 'create', 'update', 'submit'].map(action => `material_requests.${action}`);
const matching = ['read', 'run', 'confirm'].map(action => `material_matching.${action}`);
const read = ['material_requests.read', 'material_matching.read'];
const source = ['reservation.create'];
const inventory = ['inventory_stock.read', 'material_batches.read', 'projects.read', 'projects.sites.read', 'projects.warehouses.read'];
const logistics = ['reservation.read', 'stock_movement.create', 'stock_movement.read', 'transfer.receive', 'transfer.demo',
  'approval.request.read', 'approval.request.cancel'];
const capabilities = [
  [...requests, ...matching, ...source, ...inventory, ...logistics],
  [...requests, ...matching.filter(code => !code.endsWith('.confirm')), ...source],
  [...read, 'material_matching.confirm', ...source, ...inventory],
  [],
  ['transfer.drive'],
  ['approval.request.read', 'approval.request.decide', 'approval.transfer.approve'],
  ['transfer.drive'],
];

try {
  const [connected] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  if (connected?.name !== 'rebuild_matching_qa') throw new Error('Unexpected database');
  const output = await db.$transaction(async (tx) => {
    const permissionIds = new Map<string, string>();
    for (const code of new Set(capabilities.flat())) {
      const [resource, action] = code.split('.');
      const permission = await tx.permission.upsert({ where: { code }, update: {}, create: { code, resource, action } });
      if (!permission.isActive) throw new Error(`Demo permission is inactive: ${code}`);
      permissionIds.set(code, permission.id);
    }
    const company = await tx.company.create({ data: { name: `Matching QA ${label}`, status: 'ACTIVE' } });
    await tx.approvalWorkflow.create({ data: {
      companyId: company.id, name: 'QA transfer release', operationType: 'TRANSFER', isActive: true,
      approvalSteps: { create: { stepOrder: 1, name: 'Verify dispatch plan', minimumApprovals: 1,
        isRequired: true, requiredPermissionId: permissionIds.get('approval.transfer.approve')! } },
    } });
    const project = await tx.project.create({ data: { companyId: company.id, code: 'MATCH-TOWER', name: 'Harbor Tower', status: 'ACTIVE' } });
    const other = await tx.project.create({ data: { companyId: company.id, code: 'MATCH-CIVIC', name: 'Civic Centre', status: 'ACTIVE' } });
    const site = await tx.site.create({ data: { projectId: project.id, name: 'Harbor East', status: 'ACTIVE',
      latitude: '32.067', longitude: '34.771' } });
    const annex = await tx.site.create({ data: { projectId: project.id, name: 'Harbor Annex', status: 'ACTIVE' } });
    const civic = await tx.site.create({ data: { projectId: other.id, name: 'Civic East', status: 'ACTIVE', latitude: '32.095', longitude: '34.800' } });
    const warehouse = await tx.warehouse.create({ data: { companyId: company.id, projectId: project.id,
      name: 'Harbor Warehouse', warehouseType: 'PROJECT', latitude: '32.073', longitude: '34.773' } });
    const central = await tx.warehouse.create({ data: { companyId: company.id, name: 'Central Distribution',
      warehouseType: 'CENTRAL', latitude: '32.093', longitude: '34.784' } });
    const locations = [];
    for (const link of [{ siteId: site.id }, { siteId: annex.id }, { warehouseId: warehouse.id }, { warehouseId: central.id }, { siteId: civic.id }]) {
      locations.push(await tx.inventoryLocation.create({ data: { companyId: company.id, ...link } }));
    }
    const accountIds: string[] = [];
    for (const [index, account] of users.entries()) {
      const user = await tx.user.create({ data: { email: account.email, passwordHash: account.passwordHash,
        firstName: 'Matching QA', lastName: account.role, status: 'ACTIVE' } });
      accountIds.push(user.id);
      const member = await tx.companyMember.create({ data: { companyId: company.id, userId: user.id, status: 'ACTIVE' } });
      if (!capabilities[index].length) continue;
      const role = await tx.role.create({ data: { companyId: company.id, code: `matching-${account.role}`, name: account.role } });
      await tx.rolePermission.createMany({
        data: capabilities[index].map(code => ({ roleId: role.id, permissionId: permissionIds.get(code)! })),
      });
      await tx.roleAssignment.create({ data: { companyMemberId: member.id, roleId: role.id, scopeType: 'COMPANY',
        assignedById: accountIds[0], assignedAt: new Date() } });
    }
    const category = await tx.materialCategory.create({ data: { code: `REBAR-${label}`, name: 'Steel reinforcement / حديد التسليح' } });
    const simple = await tx.materialCategory.create({ data: { code: `COMMODITIES-${label}`, name: 'Construction consumables' } });
    const diameter = await tx.attributeDefinition.create({ data: { code: `DIAMETER-${label}`, name: 'Nominal diameter', dataType: 'NUMBER', unit: 'mm' } });
    const grade = await tx.attributeDefinition.create({ data: { code: `GRADE-${label}`, name: 'Steel grade', dataType: 'ENUM', enumOptions: ['B500B', 'B400'] } });
    const finish = await tx.attributeDefinition.create({ data: { code: `FINISH-${label}`, name: 'Finish', dataType: 'ENUM', enumOptions: ['bare', 'coated'] } });
    await tx.categoryAttribute.createMany({ data: [diameter, grade, finish].map((attribute) => ({
      categoryId: category.id, attributeId: attribute.id, isRequired: attribute !== finish, isHardConstraint: attribute !== finish,
    })) });
    async function material(code: string, name: string, description: string, diameterMm?: number, coating = 'bare', strength = 'B500B') {
      return tx.material.create({ data: {
        categoryId: diameterMm === undefined ? simple.id : category.id, code: `MM-${code}-${label}`, name, description, baseUnit: 'kg',
        ...(diameterMm === undefined ? {} : { materialAttributeValues: { create: [
          { attributeId: diameter.id, value: diameterMm }, { attributeId: grade.id, value: strength },
          { attributeId: finish.id, value: coating },
        ] } }),
      } });
    }
    const rebar = await material('RB16', 'Ribbed reinforcing bar 16 mm', 'B500B deformed rebar for reinforced concrete. حديد تسليح مضلع ١٦ مم للخرسانة', 16);
    const alt = await material('AR16', 'قضبان حديد تسليح مضلعة ١٦ مم', 'B500B epoxy-coated deformed steel reinforcement for concrete.', 16, 'coated');
    const compatible = await material('TMT16', 'TMT steel for structural concrete', 'Ribbed steel bars of 16 mm nominal diameter, grade B500B.', 16);
    const incompatible = await material('RB12', 'Ribbed reinforcing bar 12 mm', 'B500B deformed rebar for reinforced concrete. حديد تسليح مضلع ١٢ مم', 12);
    const unsupported = await material('RB20', 'Ribbed reinforcing bar 20 mm', 'B500B reinforcement with 20 mm nominal diameter.', 20);
    const filter = await material('FILTER', 'Concrete release compound', 'Water-based formwork release agent');
    const filler = await material('FILLER', 'Protective joint filler', 'Joint filler for temporary site work');
    const allocation = await material('ALLOC', 'Mortar additive', 'Synthetic allocation scenario');
    const confirmable = await material('FAST', 'Joint sealing compound', 'Sealing compound for prefabricated panels');
    async function batch(materialId: string, batchCode: string, expiresIn?: number) {
      return tx.materialBatch.create({ data: { materialId, ownerCompanyId: company.id, batchCode,
        expiresAt: expiresIn === undefined ? null : new Date(when(expiresIn)) } });
    }
    async function stock(batchId: string, index: number, usableQuantity: string, quarantinedQuantity = '0', damagedQuantity = '0') {
      return tx.inventoryStock.create({ data: { batchId, locationId: locations[index].id, usableQuantity, quarantinedQuantity, damagedQuantity } });
    }
    const shared = await batch(rebar.id, 'REBAR-SPLIT', 45);
    const sharedStock = await stock(shared.id, 0, '20.125', '9.125', '1.500');
    await stock(shared.id, 2, '14.875');
    await stock((await batch(rebar.id, 'REBAR-CENTRAL', 60)).id, 3, '45');
    await stock((await batch(rebar.id, 'REBAR-UNDATED')).id, 1, '3');
    await stock((await batch(rebar.id, 'REBAR-EXPIRED', -1)).id, 0, '1000');
    await stock((await batch(alt.id, 'COATED-16', 70)).id, 2, '55');
    await stock((await batch(compatible.id, 'TMT-16', 70)).id, 1, '65');
    await stock((await batch(incompatible.id, 'REBAR-12', 70)).id, 0, '500');
    await stock((await batch(filter.id, 'EXPIRES-BEFORE-NEED', 2)).id, 0, '200');
    const allocated = await stock((await batch(allocation.id, 'ALLOC-ONE', 90)).id, 0, '10');
    await tx.projectAllocation.createMany({ data: [
      { inventoryStockId: allocated.id, projectId: project.id, quantity: '4.125' },
      { inventoryStockId: allocated.id, projectId: other.id, quantity: '5.875' },
    ] });
    await stock((await batch(confirmable.id, 'HOLD-DIAGNOSTIC', 90)).id, 0, '30.005');
    const examples: Record<string, { requestId: string; itemId: string }> = {};
    async function request(name: string, materialId: string, quantity: string, options: {
      singleBatchOnly?: boolean; alternatives?: boolean; description?: string; preference?: boolean; requiredBy?: number;
    } = {}) {
      const row = await tx.materialRequest.create({ data: {
        companyId: company.id, projectId: project.id, siteId: site.id, requestedById: accountIds[1],
        priority: 'NORMAL', notes: name, status: 'SUBMITTED',
        requiredByDate: options.requiredBy === undefined ? null : new Date(when(options.requiredBy)),
      } });
      const item = await tx.materialRequestItem.create({ data: {
        requestId: row.id, materialId, requestedQuantity: quantity, unit: 'kg', singleBatchOnly: options.singleBatchOnly,
        ...(options.alternatives || options.description || options.preference
          ? { technicalRequirements: { version: 1, allowAlternatives: options.alternatives ?? false,
            ...(options.description ? { description: options.description } : {}),
            attributes: options.preference ? [{ attributeId: finish.id, operator: 'eq', value: 'coated' }] : [],
          } } : {}),
      } });
      examples[name] = { requestId: row.id, itemId: item.id };
      return item;
    }
    await request('01 Full match', rebar.id, '24.375');
    await request('02 Partial match', rebar.id, '90');
    await request('03 No match', filler.id, '7');
    await request('04 Mandatory diameter mismatch', unsupported.id, '20', { alternatives: true });
    await request('05 Coated finish preference', rebar.id, '20', { alternatives: true, preference: true });
    await request('06 English reinforcement terminology', rebar.id, '20', { alternatives: true, description: 'Deformed B500B reinforcing steel for RC, 16 mm' });
    await request('07 Arabic reinforcement terminology', rebar.id, '20', { alternatives: true, description: 'قضبان حديد التسليح المضلعة للخرسانة ١٦ مم' });
    await request('08 Advisory substitution rule', rebar.id, '20', { alternatives: true });
    await request('09 Similar text, incompatible diameter', rebar.id, '20', { alternatives: true, description: 'Ribbed reinforcing bar 12 mm' });
    await request('10 Single batch at two locations', rebar.id, '32', { singleBatchOnly: true });
    const committed = await request('11 Existing single-batch commitment', rebar.id, '32', { singleBatchOnly: true });
    await tx.reservation.create({ data: { requestItemId: committed.id, inventoryStockId: sharedStock.id, quantity: '2',
      reservedById: accountIds[0], reservedAt: new Date(), status: 'ACTIVE' } });
    await request('12 Own project allocation', allocation.id, '3');
    await request('13 Protected other project allocation', allocation.id, '8');
    await request('14 Stale result after another hold', confirmable.id, '20');
    await request('15 Standard and AI comparison', rebar.id, '65', { alternatives: true });
    await request('16 Safe confirmation', confirmable.id, '20');
    await request('17 Scope isolation (NO_MATCH)', filler.id, '5');
    await request('18 Required-by date rejects early expiry', filter.id, '10', { requiredBy: 14 });
    const waterproofing = await material('LOGISTICS', 'Waterproofing membrane', 'Roll stock for the Harbor East podium');
    await stock((await batch(waterproofing.id, 'HARBOR-WP-19', 100)).id, 2, '16.500');
    await stock((await batch(waterproofing.id, 'CIVIC-WP-19', 70)).id, 4, '15.000');
    await request('19 Transfer logistics demo', waterproofing.id, '24.500');
    const brackets = await material('DRIVER', 'Facade brackets', 'Driver tracking and geofence QA');
    await stock((await batch(brackets.id, 'CIVIC-GPS-20', 100)).id, 4, '9.5');
    await request('20 Driver GPS and arrival', brackets.id, '9.5');
    const insulation = await material('RECEIPT', 'Rigid insulation', 'Partial and damaged receipt QA');
    await stock((await batch(insulation.id, 'HARBOR-RECEIPT-21', 100)).id, 2, '12');
    await request('21 Partial and damaged receipt', insulation.id, '12');
    const grout = await material('CANCEL', 'Anchor grout', 'Cancellation and restricted QA');
    await stock((await batch(grout.id, 'HARBOR-CANCEL-22', 100)).id, 2, '7');
    await request('22 Cancel or reject a plan', grout.id, '7');
    await request('Smoke clock and authentication', rebar.id, '1', { alternatives: true, description: 'حديد تسليح مضلع' });
    return { label, companyId: company.id, company: company.name, project: project.name, site: site.name, examples, policies: [
      { companyId: company.id, requestedCode: rebar.code, alternativeCode: alt.code, reference: 'QA synthetic substitution MM-01' },
      { companyId: company.id, requestedCode: rebar.code, alternativeCode: incompatible.code, reference: 'QA negative case MM-02 (technical validation still required)' },
    ] };
  }, { timeout: 25_000 });
  const report = { ...output, users: users.map(({ role, email, password }) => ({ role, email, password })) };
  await writeFile('.env.matching-demo.json', JSON.stringify(report, null, 2));
  console.log(`Created ${Object.keys(output.examples).length} requests for ${output.company}. Temporary credentials are in .env.matching-demo.json.`);
} finally {
  await db.$disconnect();
}
