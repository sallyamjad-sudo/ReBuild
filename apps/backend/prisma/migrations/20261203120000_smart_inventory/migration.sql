ALTER TABLE "MaterialBatch"
    ADD COLUMN "ownerCompanyId" UUID REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true;
CREATE INDEX "MaterialBatch_ownerCompanyId_materialId_idx" ON "MaterialBatch"("ownerCompanyId", "materialId");
CREATE UNIQUE INDEX "MaterialBatch_owner_material_normalized_code_key"
    ON "MaterialBatch"("ownerCompanyId", "materialId", lower(btrim("batchCode")))
    WHERE "ownerCompanyId" IS NOT NULL;

CREATE TABLE "InventoryStockThreshold" (
    "locationId" UUID NOT NULL REFERENCES "InventoryLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "materialId" UUID NOT NULL REFERENCES "Material"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "minimumQuantity" DECIMAL(18,3) NOT NULL CHECK ("minimumQuantity" > 0),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    PRIMARY KEY ("locationId", "materialId")
);
CREATE INDEX "InventoryStockThreshold_materialId_idx" ON "InventoryStockThreshold"("materialId");

ALTER TABLE "InventoryStock" ADD COLUMN "balanceRevision" BIGINT NOT NULL DEFAULT 0;
CREATE FUNCTION rebuild_inventory_balance_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF ROW(NEW."usableQuantity", NEW."quarantinedQuantity", NEW."damagedQuantity")
       IS DISTINCT FROM ROW(OLD."usableQuantity", OLD."quarantinedQuantity", OLD."damagedQuantity") THEN
        NEW."balanceRevision" := OLD."balanceRevision" + 1;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER inventory_balance_revision BEFORE UPDATE ON "InventoryStock"
    FOR EACH ROW EXECUTE FUNCTION rebuild_inventory_balance_revision();

ALTER TABLE "StockMovement"
    ADD COLUMN "requestKey" UUID,
    ADD COLUMN "requestFingerprint" VARCHAR(64),
    ADD COLUMN "reason" TEXT,
    ADD COLUMN "condition" VARCHAR(16);
CREATE UNIQUE INDEX "StockMovement_performedById_requestKey_key" ON "StockMovement"("performedById", "requestKey");
CREATE INDEX "StockMovement_createdAt_id_idx" ON "StockMovement"("createdAt", "id");

ALTER TABLE "InventoryInspection"
    ADD COLUMN "stockRevision" BIGINT,
    ADD COLUMN "recordedConditions" JSONB,
    ADD COLUMN "observedConditions" JSONB,
    ADD COLUMN "reviewedById" UUID REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD COLUMN "reviewedAt" TIMESTAMP(3),
    ADD COLUMN "resolution" VARCHAR(16);
CREATE INDEX "InventoryInspection_reviewedById_idx" ON "InventoryInspection"("reviewedById");
