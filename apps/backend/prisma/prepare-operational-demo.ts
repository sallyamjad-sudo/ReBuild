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
  { code:'DEMO_INVENTORY_MANAGER', name:'Synthetic Inventory Manager', email:'demo.inventory@rebuild.demo', firstName:'Demo', lastName:'Inventory', projects:['DEMO-TOWER','DEMO-COMM','DEMO-RENOV'], permissions:['projects.read','projects.sites.read','projects.warehouses.read','inventory_location.read','inventory_stock.read','inventory_stock.create','stock_movement.read','stock_movement.create','procurement.receive','reservation.read','reservation.create','reservation.close','project_allocation.read','project_allocation.create','material_batches.read','traceability.read','traceability.generate','damage.read','damage.report','damage.evidence','damage.assess','damage.propose','damage.recovery.verify','damage.recovery.complete','damage.waste.complete','surplus_shortage.create','fulfillment.location.verify'] },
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
  const requiredCodes = [...new Set([...profile.flatMap(r=>[...r.permissions]), 'supplier-intelligence.read','supplier_quotation.create','fulfillment.rate.create','damage.read','damage.recovery.approve','approval.damage_disposal.approve'])];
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
      if(u.status!=='ACTIVE'||member.status!=='ACTIVE') throw new Error(`Refusing inactive existing demo account or membership for ${row.email}`);
      const role=await tx.role.upsert({where:{companyId_code:{companyId:company.id,code:row.code}},create:{companyId:company.id,code:row.code,name:row.name,description:'Synthetic least-privilege local graduation demo role',isActive:true},update:{}});
      if(!role.isActive||role.name!==row.name) throw new Error(`Refusing conflicting or inactive existing demo role ${row.code}`);
      const priorPermissions=await tx.rolePermission.findMany({where:{roleId:role.id},include:{permission:true}});
      const expectedPermissions=new Set<string>(row.permissions);
      if(priorPermissions.some(item=>!expectedPermissions.has(item.permission.code))) throw new Error(`Refusing extra permission on existing demo role ${row.code}`);
      for(const code of row.permissions) await tx.rolePermission.upsert({where:{roleId_permissionId:{roleId:role.id,permissionId:permByCode.get(code)!}},create:{roleId:role.id,permissionId:permByCode.get(code)!},update:{}});
      const isCompanyScoped='company' in row && row.company;
      const projectCodes='projects' in row ? row.projects : [];
      const scopes=isCompanyScoped?[{scopeType:'COMPANY' as const,projectId:null}]:projects.filter(p=>projectCodes.includes(p.code)).map(p=>({scopeType:'PROJECT' as const,projectId:p.id}));
      const assignments=await tx.roleAssignment.findMany({where:{roleId:role.id},select:{companyMemberId:true,scopeType:true,projectId:true,siteId:true,isActive:true}});
      const scopeKey=(scope:{scopeType:string;projectId:string|null})=>`${scope.scopeType}:${scope.projectId??''}:`;
      const wantedScopes=new Set(scopes.map(scopeKey));
      if(assignments.some(item=>item.companyMemberId!==member.id||!item.isActive||item.siteId!==null||!wantedScopes.has(scopeKey({scopeType:item.scopeType,projectId:item.projectId})))) throw new Error(`Refusing conflicting or inactive existing scope assignment for ${row.code}`);
      for(const scope of scopes) {
        const existing=assignments.filter(item=>item.companyMemberId===member.id&&item.scopeType===scope.scopeType&&item.projectId===scope.projectId&&item.siteId===null);
        if(existing.length>1) throw new Error(`Refusing duplicate existing scope assignment for ${row.code}`);
        if(existing.length===0) await tx.roleAssignment.create({data:{companyMemberId:member.id,roleId:role.id,scopeType:scope.scopeType,projectId:scope.projectId,assignedById:admin.id,assignedAt:new Date(),isActive:true}});
      }
    }
    // Supplier comparison is company-scoped in the API. Keep that one read permission separate from project-scoped procurement permissions.
    const procurementUser=await tx.user.findUniqueOrThrow({where:{email:'demo.procurement@rebuild.demo'}});
    const member=await tx.companyMember.findUniqueOrThrow({where:{companyId_userId:{companyId:company.id,userId:procurementUser.id}}});
    const supplierPermissions=['supplier-intelligence.read','supplier_quotation.create','fulfillment.rate.create'];
    const supplierRole=await tx.role.upsert({where:{companyId_code:{companyId:company.id,code:'DEMO_SUPPLIER_COMPARISON'}},create:{companyId:company.id,code:'DEMO_SUPPLIER_COMPARISON',name:'Synthetic Supplier Comparison Reader',description:'Single company-level supplier comparison permission for local demo',isActive:true},update:{}});
    if(!supplierRole.isActive||supplierRole.name!=='Synthetic Supplier Comparison Reader') throw new Error('Refusing conflicting or inactive supplier-comparison role');
    const supplierRolePermissions=await tx.rolePermission.findMany({where:{roleId:supplierRole.id},include:{permission:true}});
    if(supplierRolePermissions.some(item=>!supplierPermissions.includes(item.permission.code))) throw new Error('Refusing extra permission on supplier-comparison role');
    for (const code of supplierPermissions) await tx.rolePermission.upsert({where:{roleId_permissionId:{roleId:supplierRole.id,permissionId:permByCode.get(code)!}},create:{roleId:supplierRole.id,permissionId:permByCode.get(code)!},update:{}});
    const supplierAssignments=await tx.roleAssignment.findMany({where:{roleId:supplierRole.id},select:{companyMemberId:true,scopeType:true,projectId:true,siteId:true,isActive:true}});
    if(supplierAssignments.length>1||supplierAssignments.some(item=>item.companyMemberId!==member.id||item.scopeType!=='COMPANY'||item.projectId!==null||item.siteId!==null||!item.isActive)) throw new Error('Refusing conflicting or inactive supplier-comparison scope assignment');
    if(supplierAssignments.length===0) await tx.roleAssignment.create({data:{companyMemberId:member.id,roleId:supplierRole.id,scopeType:'COMPANY',assignedById:admin.id,assignedAt:new Date(),isActive:true}});

    // Damage approval includes only the report-read dependency and approval actions, scoped only to Tower.
    const approverUser=await tx.user.findUniqueOrThrow({where:{email:'demo.approver@rebuild.demo'}});
    const approverMember=await tx.companyMember.findUniqueOrThrow({where:{companyId_userId:{companyId:company.id,userId:approverUser.id}}});
    const tower=projects.find((row)=>row.code==='DEMO-TOWER');
    if(!tower) throw new Error('DEMO-TOWER project is required for scoped damage approval');
    const damageApproverCode='DEMO_DAMAGE_APPROVER_TOWER';
    const damageApproverName='Synthetic Tower Damage Approver';
    const existingDamageApprover=await tx.role.findUnique({where:{companyId_code:{companyId:company.id,code:damageApproverCode}},include:{rolePermissions:{include:{permission:true}},roleAssignments:true}});
    if(existingDamageApprover && (!existingDamageApprover.isActive||existingDamageApprover.name!==damageApproverName||existingDamageApprover.rolePermissions.some((row)=>!['damage.read','damage.recovery.approve','approval.damage_disposal.approve'].includes(row.permission.code))||existingDamageApprover.roleAssignments.length>1||existingDamageApprover.roleAssignments.some((row)=>row.companyMemberId!==approverMember.id||row.scopeType!=='PROJECT'||row.projectId!==tower.id||row.siteId!==null||!row.isActive))) throw new Error('Refusing conflicting or inactive pre-existing Tower damage approval role');
    const damageApproverRole=await tx.role.upsert({where:{companyId_code:{companyId:company.id,code:damageApproverCode}},create:{companyId:company.id,code:damageApproverCode,name:damageApproverName,description:'Project-scoped recovery and disposal approval for the synthetic Tower scenario',isActive:true},update:{}});
    for(const code of ['damage.read','damage.recovery.approve','approval.damage_disposal.approve']) await tx.rolePermission.upsert({where:{roleId_permissionId:{roleId:damageApproverRole.id,permissionId:permByCode.get(code)!}},create:{roleId:damageApproverRole.id,permissionId:permByCode.get(code)!},update:{}});
    if(!existingDamageApprover||existingDamageApprover.roleAssignments.length===0) await tx.roleAssignment.create({data:{companyMemberId:approverMember.id,roleId:damageApproverRole.id,scopeType:'PROJECT',projectId:tower.id,assignedById:admin.id,assignedAt:new Date(),isActive:true}});

    // Waste disposal requires an explicit active approval workflow. Reuse only an exact existing definition.
    const disposalWorkflows=await tx.approvalWorkflow.findMany({where:{companyId:company.id,operationType:'DAMAGE_DISPOSAL',isActive:true},include:{approvalSteps:{include:{requiredPermission:true}}}});
    if(disposalWorkflows.length>1) throw new Error('Refusing multiple active damage-disposal approval workflows');
    if(disposalWorkflows.length===1) {
      const workflow=disposalWorkflows[0]!;
      if(workflow.approvalSteps.length!==1||workflow.approvalSteps[0]?.requiredPermission.code!=='approval.damage_disposal.approve'||workflow.approvalSteps[0]?.stepOrder!==1||workflow.approvalSteps[0]?.minimumApprovals!==1||!workflow.approvalSteps[0]?.isRequired) throw new Error('Refusing a conflicting active damage-disposal approval workflow');
    } else {
      await tx.approvalWorkflow.create({data:{companyId:company.id,name:'Synthetic Tower damage disposal approval',operationType:'DAMAGE_DISPOSAL',isActive:true,approvalSteps:{create:{stepOrder:1,name:'Independent synthetic damage-disposal review',requiredPermissionId:permByCode.get('approval.damage_disposal.approve')!,minimumApprovals:1,isRequired:true}}}});
    }
  },{timeout:120000});
  writeFileSync(credentialPath,JSON.stringify({...stored,...generated},null,2),{encoding:'utf8',mode:0o600});
  const counts=await Promise.all([prisma.user.count(),prisma.role.count({where:{companyId:company.id}}),prisma.roleAssignment.count({where:{role:{companyId:company.id},isActive:true}}),prisma.approvalWorkflow.count({where:{companyId:company.id,isActive:true}})]);
  console.log(JSON.stringify({database:identity[0].db,user:identity[0].user,accounts:profile.map(r=>({email:r.email,role:r.name})),users:counts[0],roles:counts[1],activeAssignments:counts[2],activeWorkflows:counts[3],credentialsFile:credentialPath}));
} finally { await prisma.$disconnect(); }
