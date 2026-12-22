# ReBuild | تقرير المرحلتين 6 و7

## الخلاصة
نفّذت تعديلات Backend وFrontend داخل ReBuild-Integration-V2 فقط. الدمج مفتوح من دون commit أو push أو deployment. لم أغيّر النسخة الاحتياطية أو أي worktree محمية. قرأت واجهة جنى مرجعًا واستفدت من Bars، وأبقيت App.tsx وتسجيل الدخول ومسارات سالي. لم أشغّل PostgreSQL أو migrations أو seeds.

- **Phase 6 — Implemented but Not Database-Verified** نجح البناء والاختبار المعزول. لم يثبت تكامل دورة العمل كاملة على بيانات دائمة.
- **Phase 7 — Implemented but Not Database-Verified** الواجهات متصلة بمسارات API الفعلية، مع اختبارات العقود وSSR ودون Browser E2E.
- **Not Started** النشر والتغيير في البنية المشتركة.

## Implemented and Verified | التحقق النهائي
نفّذت الأوامر التالية داخل apps/backend مع حذف DATABASE_URL من بيئة العملية وتعطيل اختبارات DB وتنزيل النموذج. لا تشمل الأعداد إعادة الاختبارات المستهدفة.

|الأمر|النتيجة|
|---|---|
|node_modules\.bin\prisma.cmd validate --config prisma7.config.ts|نجح|
|node_modules\.bin\prisma.cmd generate --config prisma7.config.ts|نجح Prisma 7.10.1|
|npm run build|نجح Nest|
|node_modules\.bin\oxlint.cmd --type-aware src/ test/ --format=json|0 diagnostics بعد معالجة 13 تحذيرًا|
|npm run --silent test -- --reporter=json --maxWorkers=5|66 ملفًا، 415 ناجحًا، 0 فشل، 17 متخطى|
|npm run --silent test:e2e -- --reporter=json --maxWorkers=4|17 ملفًا، 79 ناجحًا، 0 فشل، 57 متخطى|

داخل apps/web نجح npm run build متضمنًا tsc -b وvite build، ونجح npm run lint. سجّل npm test في 10 ملفات 54 ناجحًا و0 فشل و0 متخطى. المجموع الفريد 548 ناجحًا و74 متخطى. لا أضم فحوص الصور الإضافية إلى هذا المجموع.

### QR وCode128
كان encodeLabel يمرر ارتفاع الباركود إلى QR فأعطى PNG بأبعاد 290×215. أعدت إنتاج إخفاق 8 من 180 معرّفًا دون اختبارات متوازية. قصر الارتفاع على Code128 أعاد شبكة QR مربعة 290×290 مع إبقاء quiet zone وscale وتصحيح الخطأ الافتراضي. لم يكن ذلك كافيًا وحده، إذ أخفق الاكتشاف العام في 6 من 180 صورة مربعة في التجربة المنفصلة. اختبار PNG المستخرجة يقرأ رمزًا واحدًا بوضع PURE_BARCODE ويقارن النص كاملًا. أضفت حالات الإخفاق الثماني وفحص اكتشاف مستقل بلا تلميح. بقيت قراءة الكاميرا العامة كما هي. في رفع الصور تحاول decodeUploadedCanvas الكشف العام ثم قراءة رمز QR منفرد عند إخفاق الكشف في صورة مربعة.
بعد بناء Backend، شغّلت في apps/web الأمر node test/qr-integration.mjs. تطابقت PNG المنفردة مع الصورة المضمّنة في SVG في 180/180 لكل نوع، وقرأ مسار الواجهة 180/180 QR و180/180 Code128. ظهرت رسائل ZXing داخلية عند محاولات الكشف قبل نجاح القراءة. يستخدم الفحص Canvas اختباريًا، ولا يقيس إعادة تحجيم SVG في المتصفح أو جودة الطباعة والمسح على أجهزة فعلية.

### الأمن والمحاسبة
- **Implemented and Verified** على مستوى الاختبارات المحلية شملت التغطية JWT وعضويات غير فعالة ومنتهية ونطاق الشركة والمشروع والموقع والمخزن والصلاحيات، ورفض UUID غير صالح. أضفت اختبارات HTTP لرفض استلام جهة مختلفة أو مستخدم يملك صلاحيات شراء أخرى دون procurement.receive. وجود الكود في seed لا يمنح الصلاحية.
- **Implemented but Not Database-Verified** اختبارات الرصيد والحجز والتخصيص والتسليم والشراء والطلبات والموردين تعمل مع mocks. أضفت التحقق من غياب workflow وضرورة checker مختلف، ورفض الحالات غير المعتمدة واختلاف الوحدة والأمر متعدد البنود، واستلام كامل بالحجر دون احتسابه تلبية للطلب. تدعم الاختبارات الجزئي وإعادة المحاولة بالمفتاح نفسه وتجاوز الكمية والدفعة غير المطابقة. لا تثبت الذرية أو عدم التكرار تحت التزامن.
- **Blocked** يتوفر Docker CLI لكن اتصال npipe المحلي بمحرك Docker Desktop Linux فشل. لم أجد initdb أو pg_ctl أو psql أو بيئة QA مثبتة العزل. لم أشغّل خدمة مشتركة، ولم أنفذ أي أمر DB. لا نتائج لترحيل القاعدة الفارغة أو الترقية أو FK وindexes وtriggers أو rollback أو اختبارات التزامن على PostgreSQL. لم تُعدّل migrations التاريخية.
- **Inspected Only** شملت المراجعة مسارات OSRM وAI الاختيارية وGeolocation والإشعارات وWeb Push على مستوى الكود والاختبارات المحلية المتاحة فقط. لم أرسل إشعارات خارجية ولم أنزّل نموذجًا. لا تحقق ميداني.
- **Blocked** لم يُنفذ مسار واحد دائم من إنشاء المشروع حتى التنبؤ والتعافي. اختبارات HTTP بخدمات وهمية واختبارات SSR لا تثبت هذا المسار أو سلامة جميع الأدوار أو مظهر الواجهة على الجوال. لا يتوفر Backend QA معزول وPlaywright/Puppeteer محلي للتشغيل الكامل.

## Phase 7 | الصفحات والعقود
تستخدم الصفحات /auth/workspaces وgrants وSession وAPI client المشترك. التحقق النهائي في Backend. أضفت اختيار الشركة والمشروع والموقع ومقترحات من /projects/companies و/projects و/sites و/sites/:id و/materials و/material-requests. تعرض القوائم الأولية حتى 50 مشروعًا وموقعًا مع إدخال UUID يدوي. تحتاج بعض الخطوات إدخال معرفات من نتائج سابقة. يستخدم تأكيد النقل والاستلام إجراءً صريحًا منفصلًا عن عرض النتيجة. لا يستنتج التطبيق عملة أو سعرًا غير مسجلين.

|صفحة|API|
|---|---|
|/material-demand و/assessments|GET /material-requests وPOST /surplus-shortage/locations/:locationId/assessments، مع خطأ 409 عند تعذر التوزيع|
|/optimization|POST /material-request-items/:requestItemId/optimization-runs وGET /:runId وPOST /:runId/confirm-transfer تحت المسار نفسه. التأكيد للنقل الكامل فقط|
|/what-if|POST /material-request-items/:requestItemId/what-if-simulations، سيناريو ومقارنة مع baseline دون تنفيذ|
|/procurement|تحت /projects/:projectId مسارات boqs والقائمة والتفاصيل وrevisions وapprove وmaterial-demands/:id/request-link وpurchase-requests و/:id/status و/:id/approval وpurchase-orders و/:id/status و/:id/receipts وdocuments/:target/:targetId والرفع والتنزيل عبر /:documentId/content|
|/suppliers|POST /companies/:companyId/supplier-intelligence/compare وGET /projects/:projectId/suppliers/:supplierId/scorecard|
|/analytics|GET /projects/:projectId/analytics/{overview,materials,sustainability}، رسوم للقيم ذات الوحدات المتطابقة مع عرض الأدلة والقيود|
|/predictive|GET /projects/:projectId/predictive-analytics/{forecast,anomalies}، تقديرات إحصائية وحالة نقص البيانات|

الاستلام يدعم بندًا واحدًا ودفعة موجودة ويحتاج requestKey ثابتًا لإعادة المحاولة. عند العودة للصفحة بعد انقطاع استخدمي مفتاح العملية الأصلية وتحققي من سجل الأمر قبل إنشاء مفتاح جديد. رابط إشعار المشتريات يمرر الشركة والأمر، ويتطلب اختيار المشروع. بقيت بيانات North Tower وGarden Villas معزولة داخل مثال اختياري موسوم بوضوح في Material Demand. لم أستورد بيانات جنى التجريبية إلى النتائج التشغيلية. عُرضت بعض الأدلة التفصيلية تلقائيًا حسب بنية الاستجابة، ولم يُنقل التصميم الأصلي كاملًا.

## Dependency review
شغّلت npm audit --json وnpm ls وnpm update cross-spawn --dry-run --ignore-scripts --no-audit --no-fund --fetch-retries=0 ثم التحديث المحدد دون --dry-run. تغيّرت حزمة واحدة في كل تطبيق من 7.0.6 إلى 7.1.2. سجّل audit النهائي صفر critical في التطبيقين. بقيت 9 high في Backend تخص شجرة @huggingface/transformers و@nestjs/cli و@prisma/config وeffect وminimatch وmysql2 وprisma وsharp وtar، و9 moderate في Web. لم يعرض dry-run لتحديث minimatch وtar وmysql2 وeffect تغييرًا متوافقًا. لا أدّعي أن كل تنبيه قابل للاستغلال في الإنتاج. لا audit fix --force.

## ما يمنع اعتماد الإصدار
1. **P0 / Blocked** التحقق على PostgreSQL معزولة ببيانات اصطناعية من كل migrations، وتزامن الموردين والمخزون والوصول بين الشركات وإعادة تنفيذ الاستلام وrollback وسجل الحركة.
2. **P1 / Blocked** Browser E2E لرحلة مستخدم كاملة والتحقق من الهاتف والطباعة والصلاحيات الفعلية والإشعارات وتكامل الخدمات الخارجية.
3. **P1 / Inspected Only** تقييم تنبيهات high حسب بيئة التشغيل، ومراجعة سياسة الإفراج عن الحجر والتلف المرتبط بالمشتريات.
الخطوة التالية هي توفير محرك PostgreSQL محلي معزول ومخصص للاختبار والتحقق من عنوانه وملكيته وخلوه من بيانات المستخدمين وحساباته المحدودة قبل أي كتابة.

## Git
الفرع integration/jana-sally-v2 والدمج مفتوح. HEAD هو bc5793e7fbb2e0f37c26ff8e1f032b01fed003f7 وMERGE_HEAD هو daba9f2fd66117e47e117d4a7d71d6c31d5478bc. لم أغيّر الـ index. git diff --check وgit diff --cached --check وgit diff HEAD --check ناجحة ولا unmerged entries أو علامات تعارض. توجد تغييرات unstaged وuntracked يجب حفظها مع index.

### الملفات التي غيّرتها في المرحلتين 6 و7

```text
apps/backend/package-lock.json
apps/backend/src/auth/auth.controller.ts
apps/backend/src/auth/workspace-access.ts
apps/backend/src/auth/planning-workspaces.spec.ts
apps/backend/src/material-requests/material-requests.service.ts
apps/backend/src/notifications/notifications.service.ts
apps/backend/src/project-allocations/project-allocations.service.ts
apps/backend/src/project-fulfillment/boq.service.ts
apps/backend/src/project-fulfillment/project-fulfillment.database.spec.ts
apps/backend/src/project-fulfillment/project-fulfillment.spec.ts
apps/backend/src/project-fulfillment/purchase-receipt.spec.ts
apps/backend/src/reservations/reservations.service.ts
apps/backend/src/traceability/traceability-label.ts
apps/backend/src/traceability/traceability.spec.ts
apps/backend/test/predictive-analytics.e2e-spec.ts
apps/backend/test/project-analytics.e2e-spec.ts
apps/backend/test/project-fulfillment.e2e-spec.ts
apps/web/package-lock.json
apps/web/src/pages/Projects/ProjectsPage.tsx
apps/web/src/pages/Projects/api.ts
apps/web/src/pages/Projects/workspace-routing.ts
apps/web/src/pages/Traceability/traceability-decoder.ts
apps/web/src/pages/Planning/Bars.tsx
apps/web/src/pages/Planning/Planning.tsx
apps/web/src/pages/Planning/Results.tsx
apps/web/src/pages/Planning/contracts.ts
apps/web/src/pages/Planning/planning.css
apps/web/test/planning.test.mjs
apps/web/test/qr-integration.mjs
PHASES-6-7.md
```

### حالة الدمج الكاملة بعد التقرير
```text
?? PHASES-6-7.md
 M apps/backend/package-lock.json
A  apps/backend/prisma/migrations/20261203120000_fulfillment_optimization/migration.sql
A  apps/backend/prisma/migrations/20261204120000_boq_procurement_documents/migration.sql
MM apps/backend/prisma/schema.prisma
MM apps/backend/prisma/seed.ts
M  apps/backend/src/app.module.ts
 M apps/backend/src/auth/auth.controller.ts
M  apps/backend/src/auth/guards/authorization-scope.guard.ts
MM apps/backend/src/auth/scopes/authorization-scope.service.ts
 M apps/backend/src/auth/workspace-access.ts
 M apps/backend/src/inventory/inventory-quantities.ts
 M apps/backend/src/material-matching/match-confirmation.service.spec.ts
 M apps/backend/src/material-matching/match-confirmation.service.ts
 M apps/backend/src/material-matching/matching-eligibility.ts
 M apps/backend/src/material-matching/material-matching.module.ts
 M apps/backend/src/material-matching/material-matching.service.spec.ts
 M apps/backend/src/material-requests/material-requests.service.ts
 M apps/backend/src/notifications/notifications.service.ts
A  apps/backend/src/predictive-analytics/README.md
A  apps/backend/src/predictive-analytics/predictive-analytics.controller.ts
A  apps/backend/src/predictive-analytics/predictive-analytics.database.spec.ts
A  apps/backend/src/predictive-analytics/predictive-analytics.module.ts
AM apps/backend/src/predictive-analytics/predictive-analytics.service.ts
AM apps/backend/src/predictive-analytics/predictive-analytics.spec.ts
AM apps/backend/src/predictive-analytics/predictive-statistics.ts
 M apps/backend/src/project-allocations/project-allocations.service.ts
A  apps/backend/src/project-analytics/README.md
A  apps/backend/src/project-analytics/analytics-metrics.ts
A  apps/backend/src/project-analytics/project-analytics.controller.ts
A  apps/backend/src/project-analytics/project-analytics.database.spec.ts
A  apps/backend/src/project-analytics/project-analytics.module.ts
A  apps/backend/src/project-analytics/project-analytics.service.spec.ts
AM apps/backend/src/project-analytics/project-analytics.service.ts
AM apps/backend/src/project-analytics/project-stock-evidence.ts
A  apps/backend/src/project-fulfillment/README.md
AM apps/backend/src/project-fulfillment/boq.service.ts
AM apps/backend/src/project-fulfillment/procurement.service.ts
A  apps/backend/src/project-fulfillment/project-documents.service.ts
AM apps/backend/src/project-fulfillment/project-fulfillment.controller.ts
AM apps/backend/src/project-fulfillment/project-fulfillment.database.spec.ts
AM apps/backend/src/project-fulfillment/project-fulfillment.dto.ts
AM apps/backend/src/project-fulfillment/project-fulfillment.module.ts
AM apps/backend/src/project-fulfillment/project-fulfillment.spec.ts
A  apps/backend/src/project-fulfillment/project-workflow.service.ts
 M apps/backend/src/reservations/reservations.service.spec.ts
 M apps/backend/src/reservations/reservations.service.ts
 M apps/backend/src/stock-movements/stock-movements.service.ts
A  apps/backend/src/supplier-intelligence/README.md
A  apps/backend/src/supplier-intelligence/supplier-intelligence.controller.ts
A  apps/backend/src/supplier-intelligence/supplier-intelligence.database.spec.ts
A  apps/backend/src/supplier-intelligence/supplier-intelligence.dto.ts
A  apps/backend/src/supplier-intelligence/supplier-intelligence.module.ts
AM apps/backend/src/supplier-intelligence/supplier-intelligence.service.spec.ts
AM apps/backend/src/supplier-intelligence/supplier-intelligence.service.ts
A  apps/backend/src/surplus-shortage-demand/create-assessment.dto.spec.ts
A  apps/backend/src/surplus-shortage-demand/create-assessment.dto.ts
A  apps/backend/src/surplus-shortage-demand/demand-calculator.spec.ts
A  apps/backend/src/surplus-shortage-demand/demand-calculator.ts
A  apps/backend/src/surplus-shortage-demand/surplus-shortage-calculator.spec.ts
A  apps/backend/src/surplus-shortage-demand/surplus-shortage-calculator.ts
A  apps/backend/src/surplus-shortage-demand/surplus-shortage.controller.spec.ts
A  apps/backend/src/surplus-shortage-demand/surplus-shortage.controller.ts
A  apps/backend/src/surplus-shortage-demand/surplus-shortage.module.ts
AM apps/backend/src/surplus-shortage-demand/surplus-shortage.permissions.spec.ts
A  apps/backend/src/surplus-shortage-demand/surplus-shortage.scope-resolver.spec.ts
AM apps/backend/src/surplus-shortage-demand/surplus-shortage.scope.spec.ts
AM apps/backend/src/surplus-shortage-demand/surplus-shortage.service.spec.ts
AM apps/backend/src/surplus-shortage-demand/surplus-shortage.service.ts
 M apps/backend/src/traceability/traceability-label.ts
 M apps/backend/src/traceability/traceability-passport.service.ts
 M apps/backend/src/traceability/traceability.spec.ts
A  apps/backend/src/transfer-purchase-optimization/README.md
A  apps/backend/src/transfer-purchase-optimization/deadline.spec.ts
A  apps/backend/src/transfer-purchase-optimization/deadline.ts
A  apps/backend/src/transfer-purchase-optimization/fulfillment-optimizer.spec.ts
A  apps/backend/src/transfer-purchase-optimization/fulfillment-optimizer.ts
AM apps/backend/src/transfer-purchase-optimization/location-routing.integration.spec.ts
A  apps/backend/src/transfer-purchase-optimization/routing.provider.spec.ts
A  apps/backend/src/transfer-purchase-optimization/routing.provider.ts
AM apps/backend/src/transfer-purchase-optimization/transfer-purchase-optimization.controller.ts
AM apps/backend/src/transfer-purchase-optimization/transfer-purchase-optimization.module.ts
AM apps/backend/src/transfer-purchase-optimization/transfer-purchase-optimization.service.spec.ts
AM apps/backend/src/transfer-purchase-optimization/transfer-purchase-optimization.service.ts
A  apps/backend/src/what-if-simulation/README.md
A  apps/backend/src/what-if-simulation/what-if-comparison.ts
A  apps/backend/src/what-if-simulation/what-if-simulation.controller.ts
A  apps/backend/src/what-if-simulation/what-if-simulation.dto.ts
A  apps/backend/src/what-if-simulation/what-if-simulation.module.ts
M  apps/backend/test/app.e2e-spec.ts
AM apps/backend/test/predictive-analytics.e2e-spec.ts
AM apps/backend/test/project-analytics.e2e-spec.ts
AM apps/backend/test/project-fulfillment.e2e-spec.ts
AM apps/backend/test/supplier-intelligence.e2e-spec.ts
A  apps/backend/test/surplus-shortage-jwt.e2e-spec.ts
AM apps/backend/test/surplus-shortage-permissions.e2e-spec.ts
A  apps/backend/test/surplus-shortage.e2e-spec.ts
AM apps/backend/test/transfer-purchase-optimization.e2e-spec.ts
AM apps/backend/test/what-if-simulation.e2e-spec.ts
A  apps/backend/tools/feature5-local-smoke.mjs
 M apps/web/package-lock.json
 M apps/web/src/pages/Projects/ProjectsPage.tsx
 M apps/web/src/pages/Projects/api.ts
 M apps/web/src/pages/Projects/workspace-routing.ts
 M apps/web/src/pages/Traceability/traceability-decoder.ts
?? PHASES-3-5.md
?? apps/backend/prisma/migrations/20261222160000_purchase_receipt_conditions/migration.sql
?? apps/backend/src/auth/planning-workspaces.spec.ts
?? apps/backend/src/project-fulfillment/commitment-balance.ts
?? apps/backend/src/project-fulfillment/purchase-receipt.spec.ts
?? apps/backend/src/project-fulfillment/purchase-receipt.ts
?? apps/backend/test/membership-fixture.ts
?? apps/web/src/pages/Planning/Bars.tsx
?? apps/web/src/pages/Planning/Planning.tsx
?? apps/web/src/pages/Planning/Results.tsx
?? apps/web/src/pages/Planning/contracts.ts
?? apps/web/src/pages/Planning/planning.css
?? apps/web/test/planning.test.mjs
?? apps/web/test/qr-integration.mjs
```
