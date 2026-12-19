BEGIN;
-- AlterTable
ALTER TABLE "TraceabilityCode" ADD COLUMN     "issuedById" UUID,
ADD COLUMN     "replacesId" UUID,
ADD COLUMN     "revokeReason" VARCHAR(1000),
ADD COLUMN     "revokedById" UUID;

-- AlterTable
ALTER TABLE "ScanEvent" ADD COLUMN     "fingerprint" VARCHAR(64),
ADD COLUMN     "operationId" UUID,
ADD COLUMN     "reasonCode" VARCHAR(50),
ADD COLUMN     "requestKey" UUID,
ADD COLUMN     "source" VARCHAR(16);

-- CreateTable
CREATE TABLE "TraceabilityAttempt" (
    "id" UUID NOT NULL,
    "scannedById" UUID NOT NULL,
    "companyId" UUID,
    "requestKey" UUID NOT NULL,
    "fingerprint" VARCHAR(64) NOT NULL,
    "source" VARCHAR(16) NOT NULL,
    "reasonCode" VARCHAR(50) NOT NULL,
    "scanType" "ScanEventScanType" NOT NULL,
    "scannedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TraceabilityAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TraceabilityAttempt_scannedById_scannedAt_idx" ON "TraceabilityAttempt"("scannedById", "scannedAt");

-- CreateIndex
CREATE INDEX "TraceabilityAttempt_companyId_scannedAt_id_idx" ON "TraceabilityAttempt"("companyId", "scannedAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "TraceabilityAttempt_scannedById_requestKey_key" ON "TraceabilityAttempt"("scannedById", "requestKey");

-- CreateIndex
CREATE UNIQUE INDEX "TraceabilityCode_replacesId_key" ON "TraceabilityCode"("replacesId");

-- CreateIndex
CREATE UNIQUE INDEX "TraceabilityCode_codeValue_key" ON "TraceabilityCode"("codeValue");

-- CreateIndex
CREATE INDEX "TraceabilityCode_companyId_generatedAt_id_idx" ON "TraceabilityCode"("companyId", "generatedAt", "id");

-- CreateIndex
CREATE INDEX "ScanEvent_scannedById_scannedAt_idx" ON "ScanEvent"("scannedById", "scannedAt");

-- CreateIndex
CREATE INDEX "ScanEvent_traceabilityCodeId_scannedAt_id_idx" ON "ScanEvent"("traceabilityCodeId", "scannedAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ScanEvent_scannedById_requestKey_key" ON "ScanEvent"("scannedById", "requestKey");

-- AddForeignKey
ALTER TABLE "TraceabilityCode" ADD CONSTRAINT "TraceabilityCode_issuedById_fkey" FOREIGN KEY ("issuedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TraceabilityCode" ADD CONSTRAINT "TraceabilityCode_revokedById_fkey" FOREIGN KEY ("revokedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TraceabilityCode" ADD CONSTRAINT "TraceabilityCode_replacesId_fkey" FOREIGN KEY ("replacesId") REFERENCES "TraceabilityCode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TraceabilityAttempt" ADD CONSTRAINT "TraceabilityAttempt_scannedById_fkey" FOREIGN KEY ("scannedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TraceabilityAttempt" ADD CONSTRAINT "TraceabilityAttempt_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Protect legacy rows from a rewriting migration while checking every new write.
ALTER TABLE "TraceabilityCode" ADD CONSTRAINT "TraceabilityCode_one_target"
  CHECK (num_nonnulls("materialBatchId", "inventoryStockId") = 1) NOT VALID;

CREATE UNIQUE INDEX "TraceabilityCode_active_batch_type_unique"
  ON "TraceabilityCode" ("companyId", "materialBatchId", "codeType")
  WHERE status = 'ACTIVE' AND "materialBatchId" IS NOT NULL;
CREATE UNIQUE INDEX "TraceabilityCode_active_stock_type_unique"
  ON "TraceabilityCode" ("companyId", "inventoryStockId", "codeType")
  WHERE status = 'ACTIVE' AND "inventoryStockId" IS NOT NULL;

CREATE FUNCTION rebuild_traceability_identity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  owner_id UUID;
  parent "TraceabilityCode"%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF ROW(NEW.id, NEW."companyId", NEW."inventoryStockId", NEW."materialBatchId", NEW."codeType",
           NEW."codeValue", NEW."generatedAt", NEW."issuedById", NEW."replacesId")
       IS DISTINCT FROM
       ROW(OLD.id, OLD."companyId", OLD."inventoryStockId", OLD."materialBatchId", OLD."codeType",
           OLD."codeValue", OLD."generatedAt", OLD."issuedById", OLD."replacesId")
       OR (OLD.status = 'REVOKED' AND NEW IS DISTINCT FROM OLD) THEN
      RAISE EXCEPTION 'Traceability identity and revocation are immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."issuedById" IS NOT NULL THEN
    IF NEW."codeValue" !~ '^RB1[A-F0-9]{32}$' OR
       (NEW.status = 'REVOKED' AND
         (NEW."revokedAt" IS NULL OR NEW."revokedById" IS NULL OR btrim(COALESCE(NEW."revokeReason", '')) = '')) THEN
      RAISE EXCEPTION 'Invalid traceability identifier metadata' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."materialBatchId" IS NOT NULL THEN
    SELECT b."ownerCompanyId" INTO owner_id FROM "MaterialBatch" b
      LEFT JOIN "Supplier" u ON u.id = b."supplierId"
      WHERE b.id = NEW."materialBatchId" AND (u.id IS NULL OR u."companyId" = b."ownerCompanyId");
  ELSE
    SELECT l."companyId" INTO owner_id FROM "InventoryStock" s JOIN "InventoryLocation" l ON l.id = s."locationId"
      JOIN "MaterialBatch" b ON b.id = s."batchId" LEFT JOIN "Supplier" u ON u.id = b."supplierId"
      WHERE s.id = NEW."inventoryStockId" AND (b."ownerCompanyId" IS NULL OR b."ownerCompanyId" = l."companyId")
        AND (u.id IS NULL OR u."companyId" = l."companyId");
  END IF;
  IF owner_id IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'Traceability identifier company must own the target' USING ERRCODE = '23514';
  END IF;
  IF NEW."replacesId" IS NOT NULL THEN
    SELECT * INTO parent FROM "TraceabilityCode" WHERE id = NEW."replacesId";
    IF NOT FOUND OR parent.status <> 'REVOKED' OR
       ROW(parent."companyId", parent."materialBatchId", parent."inventoryStockId", parent."codeType")
       IS DISTINCT FROM ROW(NEW."companyId", NEW."materialBatchId", NEW."inventoryStockId", NEW."codeType") THEN
      RAISE EXCEPTION 'Replacement must reference a revoked identifier for this target' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER traceability_identity_guard BEFORE INSERT OR UPDATE ON "TraceabilityCode"
  FOR EACH ROW EXECUTE FUNCTION rebuild_traceability_identity_guard();

COMMIT;
