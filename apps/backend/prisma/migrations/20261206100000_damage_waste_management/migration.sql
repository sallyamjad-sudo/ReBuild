-- CreateEnum
CREATE TYPE "DamageStockCondition" AS ENUM ('QUARANTINED', 'DAMAGED');

-- CreateEnum
CREATE TYPE "DamageEvidenceStage" AS ENUM ('INITIAL', 'ASSESSMENT', 'BEFORE_RECOVERY', 'AFTER_RECOVERY', 'VERIFICATION', 'WASTE_COMPLETION');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "MaterialRecoveryStatus" ADD VALUE 'PROCESSING';
ALTER TYPE "MaterialRecoveryStatus" ADD VALUE 'VERIFIED';

-- AlterTable
ALTER TABLE "DamageReport" ADD COLUMN     "heldQuantity" DECIMAL(18,3),
ADD COLUMN     "inspectionId" UUID,
ADD COLUMN     "receiptId" UUID,
ADD COLUMN     "requestFingerprint" VARCHAR(64),
ADD COLUMN     "requestKey" UUID,
ADD COLUMN     "sourceCondition" "DamageStockCondition";

-- AlterTable
ALTER TABLE "DamageAssessment" ADD COLUMN     "alternativeApplication" TEXT,
ADD COLUMN     "permittedOperations" TEXT[],
ADD COLUMN     "restrictions" TEXT,
ADD COLUMN     "reuseCleared" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "MaterialRecovery" ADD COLUMN     "actualCost" DECIMAL(18,2),
ADD COLUMN     "completedById" UUID,
ADD COLUMN     "currency" CHAR(3),
ADD COLUMN     "decisionRunId" UUID,
ADD COLUMN     "estimatedCost" DECIMAL(18,2),
ADD COLUMN     "intendedApplication" TEXT,
ADD COLUMN     "proposedById" UUID,
ADD COLUMN     "selectionReason" TEXT,
ADD COLUMN     "verificationNotes" TEXT,
ADD COLUMN     "verifiedAt" TIMESTAMP(3),
ADD COLUMN     "verifiedById" UUID,
ADD COLUMN     "verifiedQuantity" DECIMAL(18,3);

-- AlterTable
ALTER TABLE "WasteRecord" ADD COLUMN     "actualCost" DECIMAL(18,2),
ADD COLUMN     "actualProceeds" DECIMAL(18,2),
ADD COLUMN     "approvalRequestId" UUID,
ADD COLUMN     "completedById" UUID,
ADD COLUMN     "currency" CHAR(3),
ADD COLUMN     "decisionRunId" UUID,
ADD COLUMN     "estimatedCost" DECIMAL(18,2),
ADD COLUMN     "estimatedProceeds" DECIMAL(18,2),
ADD COLUMN     "handlingDetails" TEXT,
ADD COLUMN     "selectionReason" TEXT;

-- CreateTable
CREATE TABLE "DamageEvent" (
    "id" UUID NOT NULL,
    "reportId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "type" VARCHAR(60) NOT NULL,
    "quantity" DECIMAL(18,3),
    "operationId" UUID,
    "details" JSONB,
    "requestKey" UUID,
    "fingerprint" VARCHAR(64),
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DamageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DamageReservationImpact" (
    "id" UUID NOT NULL,
    "reportId" UUID NOT NULL,
    "reservationId" UUID NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "previousQuantity" DECIMAL(18,3) NOT NULL,

    CONSTRAINT "DamageReservationImpact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DamageEvidence" (
    "id" UUID NOT NULL,
    "reportId" UUID NOT NULL,
    "assessmentId" UUID,
    "recoveryId" UUID,
    "wasteId" UUID,
    "uploadedById" UUID NOT NULL,
    "stage" "DamageEvidenceStage" NOT NULL,
    "filename" VARCHAR(180) NOT NULL,
    "mediaType" VARCHAR(30) NOT NULL,
    "size" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "description" TEXT,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DamageEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DamageEvidenceImage" (
    "evidenceId" UUID NOT NULL,
    "content" BYTEA NOT NULL,

    CONSTRAINT "DamageEvidenceImage_pkey" PRIMARY KEY ("evidenceId")
);

-- CreateTable
CREATE TABLE "DamageDecisionRun" (
    "id" UUID NOT NULL,
    "assessmentId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "inputs" JSONB NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DamageDecisionRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DamageAlertSettings" (
    "companyId" UUID NOT NULL,
    "windowDays" INTEGER NOT NULL DEFAULT 30,
    "repeatCount" INTEGER NOT NULL DEFAULT 3,
    "assessmentHours" INTEGER NOT NULL DEFAULT 48,

    CONSTRAINT "DamageAlertSettings_pkey" PRIMARY KEY ("companyId")
);

-- CreateIndex
CREATE INDEX "DamageEvent_reportId_occurredAt_id_idx" ON "DamageEvent"("reportId", "occurredAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "DamageEvent_reportId_requestKey_key" ON "DamageEvent"("reportId", "requestKey");

-- CreateIndex
CREATE UNIQUE INDEX "DamageReservationImpact_reportId_reservationId_key" ON "DamageReservationImpact"("reportId", "reservationId");

-- CreateIndex
CREATE INDEX "DamageEvidence_reportId_stage_idx" ON "DamageEvidence"("reportId", "stage");

-- CreateIndex
CREATE INDEX "DamageDecisionRun_assessmentId_createdAt_idx" ON "DamageDecisionRun"("assessmentId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DamageReport_receiptId_key" ON "DamageReport"("receiptId");

-- CreateIndex
CREATE INDEX "DamageReport_inventoryStockId_sourceCondition_idx" ON "DamageReport"("inventoryStockId", "sourceCondition");

-- CreateIndex
CREATE INDEX "DamageReport_companyId_reportedAt_idx" ON "DamageReport"("companyId", "reportedAt");

-- CreateIndex
CREATE UNIQUE INDEX "DamageReport_reportedById_requestKey_key" ON "DamageReport"("reportedById", "requestKey");

-- CreateIndex
CREATE UNIQUE INDEX "WasteRecord_approvalRequestId_key" ON "WasteRecord"("approvalRequestId");

-- AddForeignKey
ALTER TABLE "DamageReport" ADD CONSTRAINT "DamageReport_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "TransferReceipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DamageReport" ADD CONSTRAINT "DamageReport_inspectionId_fkey" FOREIGN KEY ("inspectionId") REFERENCES "InventoryInspection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MaterialRecovery" ADD CONSTRAINT "MaterialRecovery_proposedById_fkey" FOREIGN KEY ("proposedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MaterialRecovery" ADD CONSTRAINT "MaterialRecovery_verifiedById_fkey" FOREIGN KEY ("verifiedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MaterialRecovery" ADD CONSTRAINT "MaterialRecovery_completedById_fkey" FOREIGN KEY ("completedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MaterialRecovery" ADD CONSTRAINT "MaterialRecovery_decisionRunId_fkey" FOREIGN KEY ("decisionRunId") REFERENCES "DamageDecisionRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WasteRecord" ADD CONSTRAINT "WasteRecord_approvalRequestId_fkey" FOREIGN KEY ("approvalRequestId") REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WasteRecord" ADD CONSTRAINT "WasteRecord_completedById_fkey" FOREIGN KEY ("completedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WasteRecord" ADD CONSTRAINT "WasteRecord_decisionRunId_fkey" FOREIGN KEY ("decisionRunId") REFERENCES "DamageDecisionRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DamageEvent" ADD CONSTRAINT "DamageEvent_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "DamageReport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DamageEvent" ADD CONSTRAINT "DamageEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DamageReservationImpact" ADD CONSTRAINT "DamageReservationImpact_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "DamageReport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DamageReservationImpact" ADD CONSTRAINT "DamageReservationImpact_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "Reservation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DamageEvidence" ADD CONSTRAINT "DamageEvidence_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "DamageReport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DamageEvidence" ADD CONSTRAINT "DamageEvidence_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "DamageAssessment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DamageEvidence" ADD CONSTRAINT "DamageEvidence_recoveryId_fkey" FOREIGN KEY ("recoveryId") REFERENCES "MaterialRecovery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DamageEvidence" ADD CONSTRAINT "DamageEvidence_wasteId_fkey" FOREIGN KEY ("wasteId") REFERENCES "WasteRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DamageEvidence" ADD CONSTRAINT "DamageEvidence_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DamageEvidenceImage" ADD CONSTRAINT "DamageEvidenceImage_evidenceId_fkey" FOREIGN KEY ("evidenceId") REFERENCES "DamageEvidence"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DamageDecisionRun" ADD CONSTRAINT "DamageDecisionRun_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "DamageAssessment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DamageDecisionRun" ADD CONSTRAINT "DamageDecisionRun_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DamageAlertSettings" ADD CONSTRAINT "DamageAlertSettings_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
