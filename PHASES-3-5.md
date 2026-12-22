# ReBuild | تقرير المراحل 3–5
## Phase 3 — Implemented and Verified
بدأ V2 نظيفًا على integration/jana-sally-v2 عند bc5793e7fbb2e0f37c26ff8e1f032b01fed003f7 بلا merge. فرع audit/features-4-10 عند daba9f2fd66117e47e117d4a7d71d6c31d5478bc والجد المشترك b9023d6. تحققت من وجود النسخة ReBuild-Safety-20261222-153227-719228 وملف SHA256SUMS. بقي الدمج القديم خارج نطاق الكتابة.
نفّذت git merge --no-ff --no-commit audit/features-4-10 مع تعطيل rerere لهذه العملية. HEAD الأصلي ثابت وMERGE_HEAD هو commit جنى. لم أنشئ commit أو push. جميع المسارات التالية نسبية إلى apps/backend ما لم يُذكر غير ذلك.

|ملف التعارض|الحل|
|---|---|
|prisma/seed.ts|جمع أكواد الصلاحيات وإضافة procurement.receive دون تشغيل seed|
|src/app.module.ts|تسجيل وحدات جنى السبع مع وحدات سالي|
|src/auth/authorization.service.ts|الإبقاء على تنفيذ سالي وفحص العضويات عبر findMany ودعم transaction|
|src/auth/guards/authorization-scope.guard.ts|دمج locationId مع التحقق من UUID قبل الاستعلام|
|src/auth/scopes/authorization-scope.service.ts|دمج نطاقَي requestItem وinventory مع التحقق من الشركة|

اندُمج prisma/schema.prisma آليًا. لم يُفقَد أي اسم من مجموعتي model وenum، أو أسماء Module أو أكواد الصلاحيات النصية المستخرجة من seed في الفرعين. هذا الفحص لا يثبت منح كل دور صلاحياته في قاعدة حية. اجتاز Git فحوص diff --check لطبقات HEAD وindex وworking tree، ولم تظهر conflict markers أو unmerged entries.

## Phase 4
- **Implemented and Verified** نجح prisma validate وprisma generate باستخدام --config prisma7.config.ts وPrisma Client 7.10.1. نجح npm run build.
- **Inspected Only** فحص ترتيب 16 migration حسب الاسم الكامل، بينها fulfillment_optimization وsmart_inventory بنفس البادئة الزمنية. الفحص النصي غطّى 83 جدولًا و229 index ولم يجد مرجع جدول سابقًا لتعريفه ضمن الأنماط المفحوصة. لا يثبت ذلك تنفيذ triggers أو توافق upgrades.
- **Implemented but Not Database-Verified** أضيفت 20261222160000_purchase_receipt_conditions فقط فوق تاريخ الفرعين. destinationId مع FK وRESTRICT وثلاث كميات DECIMAL(18,3) غير سالبة بمجموع يساوي الاستلام. يسمح CHECK بسجلات تاريخية تفتقر للحقول الأربعة ولا يفترض صلاحية كامل كمياتها.
- **Blocked** لم تتوفر أدلة كافية على اسم وبيئة ومضيف وصلاحيات قاعدة QA فارغة ومعزولة. لم أشغّل SQL أو migrations أو seeds أو اختبارات PostgreSQL. يلزم اختبار قاعدة فارغة ونسخة ترقية مستقلة ببيانات اصطناعية تشمل العزل، القيود، التزامن، rollback وإعادة إرسال الطلبات.

## Phase 5 — Implemented but Not Database-Verified
|المشكلة أو الفجوة|الملف والدالة والتغيير|دليل التحقق أو حدوده|
|---|---|---|
|اختلاف mocks والعضويات وUUID|test/membership-fixture.ts وsrc/auth/guards/authorization-scope.guard.ts، تحديث fixtures بدل تجاوز AuthorizationService|اختبارات scope وpermissions وHTTP، لا تثبت عزل صفوف PostgreSQL|
|اختلاف حساب المخزون والحجوزات|src/inventory/inventory-quantities.ts، availability وfreeBalance وplanningBatch وactivePlanningLocation. خصم allocations ثم الحجوزات المستقلة فقط. يبقى ACTIVE محجوزًا حتى انتقال الحالة ولو انقضى الوقت|inventory وsurplus وoptimization، يلزم اختبار السباقات|
|إخفاء الطلب غير الموزع|src/surplus-shortage-demand/surplus-shortage.service.ts، getProjectedDemand وcreateAssessment. منع تقييم موقع مضلل برمز 409 عند بقاء طلب غير موزع. ربط صريح عبر ProcurementService.linkRequestItem|اختبارات surplus، لا توزيع تلقائي|
|تداخل الشراء والحجز وسعة المورد|src/project-fulfillment/commitment-balance.ts، uncommitted وpurchasedCoverage. خصم الطلبات غير الملغاة بما فيها المسودات، وإزالة الكمية المستلمة من الالتزام المعلّق. استُخدم في التخطيط والمطابقة والحجز ومقارنة المورد|purchase-receipt.spec.ts وsupplier-intelligence.e2e-spec.ts، لم يختبر التزامن الفعلي|
|توصية متقادمة أو طلب مغلق|src/transfer-purchase-optimization/transfer-purchase-optimization.service.ts، prepare وtransferProposal، إعادة تقييم الأهلية الفنية والوحدات والمهلة والتكلفة والمصادر. POST /material-request-items/:requestItemId/optimization-runs/:runId/confirm-transfer يمرر النقل الكامل فقط إلى MatchConfirmationService.confirm للحجز|اختبار قبول ثم رفض بعد تغيير المخزون. النقل المختلط والتشغيل الآلي غير مدعومين. لا خصم بمجرد التوصية|
|تجاوز الموافقات|src/project-fulfillment/procurement.service.ts، transitionRequest وcheckConfiguredApproval. ربط submitApproval وtransitionApproval والتحقق عند إصدار PO. عند غياب workflow يتطلب القرار مستخدمًا مخولًا مختلفًا عن الطالب|project-fulfillment.spec.ts يشمل منع التجاوز. استعلام الخطوة عبر GET /projects/:projectId/purchase-requests/:id/approval، لا يُفترض ظهورها في inbox العام|
|غياب الاستلام وخطر تكرار القيد|src/project-fulfillment/purchase-receipt.ts، receivePurchase وStockMovementsService.postPurchaseReceipt. POST /projects/:projectId/purchase-orders/:id/receipts داخل Serializable، requestKey ثابت وإعادة مطابقة المدخلات. الكل يحسب للاستلام وusable وحده يلبّي الطلب. تسجيل audit وإشعار PURCHASE_RECEIVED|purchase-receipt.spec.ts يختبر الجزئي والكامل والتكرار والرفض مع mocks. يقتصر على PO أحادي البند وbatch موجود مطابق. لا تحويل تلقائي للحجر أو إنشاء Damage Case خاص بالنقل|
|كشف بيانات المورد|src/traceability/traceability-passport.service.ts، read يقيّد المورد بصلاحية supplier-intelligence.read على الشركة|فحص الكود واختبارات Traceability العامة. لا يوجد مسار جديد يغيّر المخزون عند scan|
|خلط دليل الاستلام والتنبؤ|src/project-analytics/project-analytics.service.ts وsrc/supplier-intelligence/supplier-intelligence.service.ts لفصل حالات الاستلام. src/predictive-analytics/predictive-statistics.ts، backtest يحجز الأسبوع الأخير عند كفاية البيانات|اختبارات الإحصاء. خطأ مطلق لنقطة واحدة، لا يثبت دقة عامة أو تدريب ML|

**Inspected Only** بقيت عمليات GPS وdispatch وreceipt للنقل وإدارة QR والأضرار ضمن خدمات سالي. تستخدم What-If تقييم التخطيط في RepeatableRead دون تنفيذ التوصيات. لا يُعد scan أو simulation حركة مخزون أو دليل وفورات بيئية. لم تُقَس نتائج الاستدامة على بيانات تشغيلية.
**Not Started** لا تغييرات على Frontend ولا نقل لملفات جنى. لم يُعد تشغيل build أو lint للواجهة. لم تبدأ Phase 6 أو 7.

## نتائج التحقق
- **Implemented and Verified** npm run test:e2e -- --reporter=json --maxWorkers=4 أعطى 75 ناجحًا و0 فشل و57 متخطى بعد تحديث mock لعلاقة procurementLines. نجحت مجموعة transfer-purchase-optimization.service.spec.ts وعددها 23. أظهر oxlint --type-aware src/ test/ عدد 13 تحذيرًا دون أخطاء.
- **Blocked** آخر npm run test -- --reporter=json --maxWorkers=5 أعطى 396 ناجحًا و1 فاشلًا و17 متخطى من 414. قبل إضافة اختبار التوصية نجح 396 وتخطّى 17 من 413. لم تُجمع الإعادات في الإجمالي.
- **P1** src/traceability/traceability.spec.ts في اختبار decodes both symbols. نجحت الإعادة المنفردة 4/4. في تجربة منفصلة بمدخلات ثابتة من RB1 وأول 32 خانة hex كبيرة من SHA256 للنص fixture متبوعًا بالأعداد 0 إلى 179، أخفق ZXing في قراءة 8 من 180 QR مقابل صفر من 180 Code128 بإعدادات encodeLabel. تعديل scale وحده لم يُثبت حلًا موثوقًا يحافظ على دقة الطباعة. لم أغير الملصق أو أخفف الاختبار. لا تثبت التجربة فساد QR أو فشله على كل الأجهزة.
- **P0 — Blocked** لا ضمان محاسبي أو أمني نهائي قبل إثبات عزل المستأجرين وتزامن الحجز والشراء وعدم ازدواج الاستلام وذرية الحركات والموافقات مع PostgreSQL. يجب التحقق من منح procurement.receive والأدوار قبل التشغيل دون منح تلقائي. يلزم قرار بخصوص معالجة الحجر لاحقًا وربط حالات التلف بالمشتريات.
- **الخطوة المقترحة** التحقق من بيئة PostgreSQL QA معزولة محدودة الصلاحيات قبل أي كتابة أو انتقال إلى Phase 6.

## الملفات الفعلية في V2
المسارات من جذر V2، وفق git status --short --untracked-files=all. العمود الأول index والثاني working tree. يشمل السجل هذا التقرير. لا تكفي نسخة index وحدها لحفظ الإصلاحات.

```text
?? PHASES-3-5.md
A  apps/backend/prisma/migrations/20261203120000_fulfillment_optimization/migration.sql
A  apps/backend/prisma/migrations/20261204120000_boq_procurement_documents/migration.sql
MM apps/backend/prisma/schema.prisma
MM apps/backend/prisma/seed.ts
M  apps/backend/src/app.module.ts
M  apps/backend/src/auth/guards/authorization-scope.guard.ts
MM apps/backend/src/auth/scopes/authorization-scope.service.ts
 M apps/backend/src/inventory/inventory-quantities.ts
 M apps/backend/src/material-matching/match-confirmation.service.spec.ts
 M apps/backend/src/material-matching/match-confirmation.service.ts
 M apps/backend/src/material-matching/matching-eligibility.ts
 M apps/backend/src/material-matching/material-matching.module.ts
 M apps/backend/src/material-matching/material-matching.service.spec.ts
 M apps/backend/src/notifications/notifications.service.ts
A  apps/backend/src/predictive-analytics/README.md
A  apps/backend/src/predictive-analytics/predictive-analytics.controller.ts
A  apps/backend/src/predictive-analytics/predictive-analytics.database.spec.ts
A  apps/backend/src/predictive-analytics/predictive-analytics.module.ts
AM apps/backend/src/predictive-analytics/predictive-analytics.service.ts
AM apps/backend/src/predictive-analytics/predictive-analytics.spec.ts
AM apps/backend/src/predictive-analytics/predictive-statistics.ts
A  apps/backend/src/project-analytics/README.md
A  apps/backend/src/project-analytics/analytics-metrics.ts
A  apps/backend/src/project-analytics/project-analytics.controller.ts
A  apps/backend/src/project-analytics/project-analytics.database.spec.ts
A  apps/backend/src/project-analytics/project-analytics.module.ts
A  apps/backend/src/project-analytics/project-analytics.service.spec.ts
AM apps/backend/src/project-analytics/project-analytics.service.ts
AM apps/backend/src/project-analytics/project-stock-evidence.ts
A  apps/backend/src/project-fulfillment/README.md
A  apps/backend/src/project-fulfillment/boq.service.ts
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
 M apps/backend/src/traceability/traceability-passport.service.ts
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
?? apps/backend/prisma/migrations/20261222160000_purchase_receipt_conditions/migration.sql
?? apps/backend/src/project-fulfillment/commitment-balance.ts
?? apps/backend/src/project-fulfillment/purchase-receipt.spec.ts
?? apps/backend/src/project-fulfillment/purchase-receipt.ts
?? apps/backend/test/membership-fixture.ts
```
