# حالة عرض ReBuild ومراجعة التسليم

آخر تحديث: 23 ديسمبر 2026. هذا الملخص يوافق الحالة الحالية في [دليل العرض](GRADUATION-DEMO-GUIDE.md) و[توثيق التحقق](DEMO-DATA-VERIFICATION.md).

## حالة العمل والبيانات

- الفرع `feature/final-graduation-readiness` وHEAD محلياً `e5ce1d5`. استعلام read-only إلى `origin/main` أعاد SHA نفسه. لا توجد ملفات staged.
- هدف قاعدة العرض المثبت سابقاً: الحاوية `rebuild-demo`، PostgreSQL 17.12، `127.0.0.1:55432`, قاعدة `rebuild_demo`, مستخدم التطبيق `rebuild`, و16 migration.
- يوجد 8 مستخدمين و9 أدوار و3 مشاريع و5 مواقع و3 مستودعات و15 مادة و5 موردين و5 BOQs و20 طلب مواد و20 MaterialDemand و17 مخزون و15 عرض مورد و5 التزامات مورد.
- أمر الشراء `SYN-PROJECT-PO-20261223-01` مستلم بالفعل: 120 `BLOCK-200`، منها 118 usable و1 damaged و1 quarantined؛ الطلب المرتبط 118/120. لا تعِد تشغيل العملية.
- التحويل `6deb3305-2a78-46b9-b5a4-23e3ed14ecd8` مكتمل بالفعل، 300 كغ أرسلت و290 usable و10 damaged استلمت. لا يرتبط MaterialDemand.

## Forecasting وFlutter

- fixture التاريخ يستخدم `MaterialRequestsService` لإنشاء 8 طلبات اصطناعية مقدمة أسبوعياً لـTower steel. التشغيل الأول أضاف 8، وإعادة التشغيل أعادت استخدام 8 دون سجلات جديدة أو stock movements.
- واجهة Predictive Analytics الفعلية أعادت Tower requested demand `ESTIMATED`، 8 عينات على 8/8 أسابيع، median 2 kg/week و8.571 kg/30 days. Commercial ما زال `INSUFFICIENT_DATA` (0/8). واجهة Tower anomalies أعادت `EVALUATED` و0 anomaly من سلسلتين؛ وصول PM إلى Renovation رُفض 404.
- دور fixture PostgreSQL محدود بقاعدة العرض وجداول/أعمدة محددة، دون superuser أو إنشاء قواعد/أدوار أو schema objects أو sequences. يرث حق PUBLIC TEMP المسبق فقط؛ لم نعدّل PUBLIC.
- تطبيق Flutter companion مطبق: مصادقة، تخزين جلسة Android مشفر عبر Keystore، مشاريع ومواقع ومخزون ومواد، شاشة سائق، إشعارات، وإدخال QR يدوي. باستخدام Flutter 3.47.1 المعزول، نجح `pub get --enforce-lockfile` دون تغيير lockfile، ونجح analyze دون مشاكل، ونجحت الاختبارات 8/8، وبُني APK debug. لم يصل AVD المستنسخ إلى حالة ADB جاهزة؛ لذلك لا يوجد قبول تسجيل دخول أو شاشات على محاكي. لا يوجد camera scanner أو GPS حقيقي.

## نتائج اختبار هذه الجلسة

- Backend unit: 435 passed، 20 skipped.
- Backend E2E: 79 passed، 57 skipped.
- Backend build وlint: ناجحان.
- Web: 55/55 tests؛ build وlint ناجحان.
- Prisma validate وgenerate: ناجحان.
- بعد إصلاح الموانع: Prisma validate وbackend build/lint ناجحة؛ مجموعة الاختبارات المركزة 93 passed و1 skipped من 8 ملفات، ومجموعات PostgreSQL المستهدفة نجحت: supplier intelligence 2/2، project fulfillment 5/5، surplus/shortage transfer-demand 2/2. جرت الاختبارات المتصلة في QA المعزولة ضمن rollback transactions؛ لم تُشغّل seed على `rebuild_demo`.
- أبلغ المستخدم عن تشغيل أحدث في Windows PowerShell نجح في مجموعات PostgreSQL QA الخمس عشرة، بما فيها browser workflow المتصل. لم يتوفر سجل الخرج الخام في مساحة العمل ولم أعد تشغيل المجموعة في هذه الجلسة. محاولة أقدم لهذه الجلسة توقفت عند `docker inspect` قبل الاختبارات، ثم استُبدلت بنتيجة PowerShell الأحدث التي أبلغ عنها المستخدم.
- فحصا backend وweb عبر `npm audit --audit-level=high` نجحا مع 0 ثغرات. فحص web استخدم `https://registry.npmjs.org/` وملفي إعداد مؤقتين فارغين، دون بيانات اعتماد أو registry خاص.
- `origin/main` أعيد التحقق منه؛ انظر [تقرير QA](FINAL-QA-DELIVERY.md) لحالة pull requests والملفات المرشحة.

## Git

لم يتم stage أو commit أو push أو فتح PR أو دمج أو نشر. لا تُغلق أي PR مفتوح تلقائياً. PR #7 و#9 لا يملكان commits فريدة مقارنةً بـmain؛ أما PRs الأخرى فتحتوي commits متقدمة أو backup، ولم يثبت أنها مستبدلة بالكامل.
