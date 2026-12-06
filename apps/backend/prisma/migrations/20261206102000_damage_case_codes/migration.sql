ALTER TABLE "DamageReport" ADD COLUMN "reportCode" VARCHAR(24);
CREATE UNIQUE INDEX "DamageReport_reportCode_key" ON "DamageReport"("reportCode");
ALTER TABLE "DamageAssessment" ALTER COLUMN "permittedOperations" SET DEFAULT ARRAY[]::TEXT[];

