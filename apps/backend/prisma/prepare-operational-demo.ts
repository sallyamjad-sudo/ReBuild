import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import argon2 from 'argon2';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { assertGraduationSeedTarget } from './graduation-seed-target.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
assertGraduationSeedTarget(url, process.env.NODE_ENV);
const credentialPath = join(process.cwd(), '.env.demo-users.json');
const profile = [
  { code:'DEMO_PROJECT_MANAGER', name:'Synthetic Project Manager', email:'demo.pm@rebuild.demo', firstName:'Demo', lastName:'Project Manager', projects:['DEMO-TOWER','DEMO-COMM'], permissions:['projects.read','projects.sites.read','projects.warehouses.read','boq.read','boq.write','material_requests.read','material_requests.create','material_requests.update','material_requests.submit','inventory_stock.read','material_matching.read','material_matching.run','material_matching.confirm','reservation.create','optimization.read','optimization.run','analytics.read','predictive-analytics.read'] },
  { code:'DEMO_PROCUREMENT_OFFICER', name:'Synthetic Procurement Officer', email:'demo.procurement@rebuild.demo', firstName:'Demo', lastName:'Procurement', projects:['DEMO-RENOV'], permissions:['projects.read','projects.sites.read','boq.read','procurement.read','procurement.write','procurement.order','procurement.issue','procurement.receive','supplier-intelligence.read','optimization.read','optimization.run','analytics.read'] },
  { code:'DEMO_APPROVAL_MANAGER', name:'Synthetic Approval Manager', email:'demo.approver@rebuild.demo', firstName:'Demo', lastName:'Approver', company:true, permissions:['projects.read','approval.request.read','approval.request.decide','approval.procurement.approve','approval.transfer.approve','procurement.read','procurement.approve','supplier_quotation.approve','fulfillment.rate.approve'] },
  { code:'DEMO_INVENTORY_MANAGER', name:'Synthetic Inventory Manager', email:'demo.inventory@rebuild.demo', firstName:'Demo', lastName:'Inventory', projects:['DEMO-TOWER','DEMO-COMM','DEMO-RENOV'], permissions:['projects.read','projects.sites.read','projects.warehouses.read','inventory_location.read','inventory_stock.read','inventory_stock.create','stock_movement.read','stock_movement.create','procurement.receive','reservation.read','reservation.create','reservation.close','project_allocation.read','project_allocation.create','material_batches.read','traceability.read','traceability.generate','damage.read','damage.report','surplus_shortage.create','fulfillment.location.verify'] },
  { code:'DEMO_WAREHOUSE_OPERATOR', name:'Synthetic Warehouse Operator', email:'demo.warehouse@rebuild.demo', firstName:'Demo', lastName:'Warehouse', projects:['DEMO-TOWER','DEMO-COMM','DEMO-RENOV'], permissions:['projects.read','projects.sites.read','projects.warehouses.read','inventory_location.read','inventory_stock.read','stock_movement.read','reservation.read','material_batches.read','transfer.receive','traceability.read'] },
  { code:'DEMO_DRIVER', name:'Synthetic Driver', email:'demo.driver@rebuild.demo', firstName:'Demo', lastName:'Driver', company:true, permissions:['transfer.drive'] },
] as const;

const password = () => `RbDemo-${randomBytes(18).toString('base64url')}-9!`;
const prisma = new PrismaClient({adapter:new PrismaPg({connectionString:url})});
try {
  const identity = await prisma.$queryRawUnsafe<Array<{db:string;user:string;is_superuser:boolean}>>('select current_database() as db,current_user as user,(select rolsuper from pg_roles where rolname=current_user) as is_superuser');
  const acceptance = process.env.REBUILD_GRADUATION_ACCEPTANCE === '1';
  if ((acceptance && (identity[0]?.db !== 'rebuild_graduation_acceptance' || identity[0]?.user !== 'rebuild_graduation_app')) || (!acceptance && (identity[0]?.db !== 'rebuild_demo' || identity[0]?.user !== 'rebuild')) || identity[0]?.is_superuser) throw new Error('Refusing: PostgreSQL database/user mismatch or privileged role');
  const company = await prisma.company.findFirst({ where:{name:'ReBuild Demo Company'} });
  const admin = await prisma.user.findUnique({ where:{email:'jana@rebuild.demo'} });
  if (!company || !admin) throw new Error('Existing demo company or Jana admin is missing');
  const projects = await prisma.project.findMany({ where:{companyId:company.id,code:{in:['DEMO-TOWER','DEMO-COMM','DEMO-RENOV']} } });
  if (projects.length !== 3) throw new Error(`Expected all 3 foundation projects, found ${projects.length}`);
  const requiredCodes = [...new Set([...profile.flatMap(r=>[...r.permissions]), 'supplier-intelligence.read','supplier_quotation.create','fulfillment.rate.create'])];
  const perms = await prisma.permission.findMany({ where:{code:{in:requiredCodes},isActive:true},select:{id:true,code:true} });
  const permByCode = new Map(perms.map(p=>[p.code,p.id]));
  const missing = requiredCodes.filter(p=>!permByCode.has(p));
  if (missing.length) throw new Error(`Required seeded permissions missing: ${missing.join(', ')}`);
  const stored: Record<string,{email:string;password:string;role:string}> = existsSync(credentialPath) ? JSON.parse(readFileSync(credentialPath,'utf8')) : {};
  const generated: Record<string,{email:string;password:string;role:string}> = {};
  for (const row of profile) {
    const user = await prisma.user.findUnique({where:{email:row.email}});
    if (user && !stored[row.email]) throw new Error(`Account conflict for ${row.email}: account exists but ignored credential file is absent`);
    generated[row.email] = stored[row.email] ?? { email:row.email, password:password(), role:row.name };
  }
  await prisma.$transaction(async tx=>{
    for (const row of profile) {
      const credentials=generated[row.email];
      const u=await tx.user.upsert({where:{email:row.email},create:{email:row.email,passwordHash:await argon2.hash(credentials.password),firstName:row.firstName,lastName:row.lastName,status:'ACTIVE',emailVerifiedAt:new Date()},update:{}});
      const member=await tx.companyMember.upsert({where:{companyId_userId:{companyId:company.id,userId:u.id}},create:{companyId:company.id,userId:u.id,status:'ACTIVE',joinedAt:new Date()},update:{}});
      const role=await tx.role.upsert({where:{companyId_code:{companyId:company.id,code:row.code}},create:{companyId:company.id,code:row.code,name:row.name,description:'Synthetic least-privilege local graduation demo role',isActive:true},update:{name:row.name,isActive:true}});
      for(const code of row.permissions) await tx.rolePermission.upsert({where:{roleId_permissionId:{roleId:role.id,permissionId:permByCode.get(code)!}},create:{roleId:role.id,permissionId:permByCode.get(code)!},update:{}});
      const isCompanyScoped='company' in row && row.company;
      const projectCodes='projects' in row ? row.projects : [];
      const scopes=isCompanyScoped?[{scopeType:'COMPANY' as const,projectId:null}]:projects.filter(p=>projectCodes.includes(p.code)).map(p=>({scopeType:'PROJECT' as const,projectId:p.id}));
      for(const scope of scopes) {
        const existing=await tx.roleAssignment.findFirst({where:{companyMemberId:member.id,roleId:role.id,scopeType:scope.scopeType,projectId:scope.projectId,siteId:null,isActive:true}});
        if(!existing) await tx.roleAssignment.create({data:{companyMemberId:member.id,roleId:role.id,scopeType:scope.scopeType,projectId:scope.projectId,assignedById:admin.id,assignedAt:new Date(),isActive:true}});
      }
    }
    // Supplier comparison is company-scoped in the API. Keep that one read permission separate from project-scoped procurement permissions.
    const procurementUser=await tx.user.findUniqueOrThrow({where:{email:'demo.procurement@rebuild.demo'}});
    const member=await tx.companyMember.findUniqueOrThrow({where:{companyId_userId:{companyId:company.id,userId:procurementUser.id}}});
    const supplierRole=await tx.role.upsert({where:{companyId_code:{companyId:company.id,code:'DEMO_SUPPLIER_COMPARISON'}},create:{companyId:company.id,code:'DEMO_SUPPLIER_COMPARISON',name:'Synthetic Supplier Comparison Reader',description:'Single company-level supplier comparison permission for local demo',isActive:true},update:{isActive:true}});
    for (const code of ['supplier-intelligence.read','supplier_quotation.create','fulfillment.rate.create']) await tx.rolePermission.upsert({where:{roleId_permissionId:{roleId:supplierRole.id,permissionId:permByCode.get(code)!}},create:{roleId:supplierRole.id,permissionId:permByCode.get(code)!},update:{}});
    if(!await tx.roleAssignment.findFirst({where:{companyMemberId:member.id,roleId:supplierRole.id,scopeType:'COMPANY',projectId:null,siteId:null,isActive:true}})) await tx.roleAssignment.create({data:{companyMemberId:member.id,roleId:supplierRole.id,scopeType:'COMPANY',assignedById:admin.id,assignedAt:new Date(),isActive:true}});
  },{timeout:120000});
  writeFileSync(credentialPath,JSON.stringify({...stored,...generated},null,2),{encoding:'utf8',mode:0o600});
  const counts=await Promise.all([prisma.user.count(),prisma.role.count({where:{companyId:company.id}}),prisma.roleAssignment.count({where:{role:{companyId:company.id},isActive:true}}),prisma.approvalWorkflow.count({where:{companyId:company.id,isActive:true}})]);
  console.log(JSON.stringify({database:identity[0].db,user:identity[0].user,accounts:profile.map(r=>({email:r.email,role:r.name})),users:counts[0],roles:counts[1],activeAssignments:counts[2],activeWorkflows:counts[3],credentialsFile:credentialPath}));
} finally { await prisma.$disconnect(); }
