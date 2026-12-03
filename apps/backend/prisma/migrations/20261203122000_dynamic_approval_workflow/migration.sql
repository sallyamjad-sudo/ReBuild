BEGIN;

-- CreateEnum
CREATE TYPE "ApprovalExecutionStatus" AS ENUM ('PENDING', 'EXECUTED', 'BLOCKED', 'ABANDONED');

-- CreateEnum
CREATE TYPE "StockAdjustmentKind" AS ENUM ('DIRECT', 'RECONCILIATION');

-- AlterEnum
ALTER TYPE "ApprovalStepInstanceStatus" ADD VALUE 'CANCELLED';

-- AlterTable
ALTER TABLE "StockMovement" ADD COLUMN     "stockAdjustmentRequestId" UUID;

-- AlterTable
ALTER TABLE "ApprovalWorkflow" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "versionGroupId" UUID,
ALTER COLUMN "isActive" SET DEFAULT false;

-- AlterTable
ALTER TABLE "ApprovalRequest" ADD COLUMN     "engineManaged" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "executedAt" TIMESTAMP(3),
ADD COLUMN     "executionStatus" "ApprovalExecutionStatus",
ADD COLUMN     "failureReason" VARCHAR(1000),
ADD COLUMN     "resolutionReason" TEXT,
ADD COLUMN     "resolvedById" UUID;

-- AlterTable
ALTER TABLE "ApprovalStepInstance" ADD COLUMN     "permissionCode" VARCHAR(150),
ADD COLUMN     "resolutionReason" TEXT,
ADD COLUMN     "resolvedById" UUID;

-- AlterTable
ALTER TABLE "InventoryInspection" ADD COLUMN     "reviewFingerprint" VARCHAR(64),
ADD COLUMN     "reviewRequestKey" UUID;

-- CreateTable
CREATE TABLE "StockAdjustmentRequest" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "inventoryStockId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "requestedById" UUID NOT NULL,
    "kind" "StockAdjustmentKind" NOT NULL,
    "inspectionId" UUID,
    "approvalRequestId" UUID NOT NULL,
    "quantity" DECIMAL(18,3),
    "condition" VARCHAR(16),
    "subtract" BOOLEAN,
    "reason" TEXT NOT NULL,
    "expectedRevision" BIGINT NOT NULL,
    "originalBalances" JSONB NOT NULL,
    "targetBalances" JSONB NOT NULL,
    "requestKey" UUID NOT NULL,
    "requestFingerprint" VARCHAR(64) NOT NULL,
    "isOpen" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "StockAdjustmentRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StockAdjustmentRequest_approvalRequestId_key" ON "StockAdjustmentRequest"("approvalRequestId");

-- CreateIndex
CREATE INDEX "StockAdjustmentRequest_companyId_locationId_isOpen_idx" ON "StockAdjustmentRequest"("companyId", "locationId", "isOpen");

-- CreateIndex
CREATE INDEX "StockAdjustmentRequest_inventoryStockId_idx" ON "StockAdjustmentRequest"("inventoryStockId");

-- CreateIndex
CREATE INDEX "StockAdjustmentRequest_inspectionId_idx" ON "StockAdjustmentRequest"("inspectionId");

-- CreateIndex
CREATE UNIQUE INDEX "StockAdjustmentRequest_requestedById_requestKey_key" ON "StockAdjustmentRequest"("requestedById", "requestKey");

-- CreateIndex
CREATE INDEX "StockMovement_stockAdjustmentRequestId_idx" ON "StockMovement"("stockAdjustmentRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "ApprovalWorkflow_versionGroupId_version_key" ON "ApprovalWorkflow"("versionGroupId", "version");

-- CreateIndex
CREATE INDEX "ApprovalRequest_operationType_operationId_idx" ON "ApprovalRequest"("operationType", "operationId");

-- CreateIndex
CREATE INDEX "ApprovalRequest_status_requestedAt_id_idx" ON "ApprovalRequest"("status", "requestedAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryInspection_reviewedById_reviewRequestKey_key" ON "InventoryInspection"("reviewedById", "reviewRequestKey");

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_stockAdjustmentRequestId_fkey" FOREIGN KEY ("stockAdjustmentRequestId") REFERENCES "StockAdjustmentRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockAdjustmentRequest" ADD CONSTRAINT "StockAdjustmentRequest_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockAdjustmentRequest" ADD CONSTRAINT "StockAdjustmentRequest_inventoryStockId_fkey" FOREIGN KEY ("inventoryStockId") REFERENCES "InventoryStock"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockAdjustmentRequest" ADD CONSTRAINT "StockAdjustmentRequest_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "InventoryLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockAdjustmentRequest" ADD CONSTRAINT "StockAdjustmentRequest_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockAdjustmentRequest" ADD CONSTRAINT "StockAdjustmentRequest_approvalRequestId_fkey" FOREIGN KEY ("approvalRequestId") REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockAdjustmentRequest" ADD CONSTRAINT "StockAdjustmentRequest_inspectionId_fkey" FOREIGN KEY ("inspectionId") REFERENCES "InventoryInspection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Existing ambiguous active definitions need an explicit administrative choice.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "ApprovalWorkflow" WHERE "isActive"
    GROUP BY "companyId", "operationType" HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Resolve duplicate active approval workflows before applying this migration';
  END IF;
END $$;

CREATE UNIQUE INDEX "ApprovalWorkflow_one_active_per_operation"
  ON "ApprovalWorkflow" ("companyId", "operationType") WHERE "isActive";
CREATE UNIQUE INDEX "ApprovalRequest_managed_operation_key"
  ON "ApprovalRequest" ("operationType", "operationId") WHERE "engineManaged";
CREATE UNIQUE INDEX "StockAdjustmentRequest_one_open_inspection"
  ON "StockAdjustmentRequest" ("inspectionId") WHERE "isOpen" AND "inspectionId" IS NOT NULL;
CREATE UNIQUE INDEX "StockMovement_adjustment_condition_key"
  ON "StockMovement" ("stockAdjustmentRequestId", "condition") WHERE "stockAdjustmentRequestId" IS NOT NULL;

ALTER TABLE "StockAdjustmentRequest" ADD CONSTRAINT "StockAdjustmentRequest_valid_payload" CHECK (
  "expectedRevision" >= 0 AND length(trim("reason")) > 0 AND
  (
    ("kind" = 'DIRECT' AND "inspectionId" IS NULL AND "quantity" IS NOT NULL AND "quantity" > 0
      AND "condition" IS NOT NULL AND "condition" IN ('usable', 'quarantined', 'damaged') AND "subtract" IS NOT NULL)
    OR ("kind" = 'RECONCILIATION' AND "inspectionId" IS NOT NULL AND "quantity" IS NULL
      AND "condition" IS NULL AND "subtract" IS NULL)
  )
);

COMMIT;
