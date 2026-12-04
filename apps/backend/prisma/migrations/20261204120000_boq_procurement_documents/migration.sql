BEGIN;

-- AlterTable
ALTER TABLE "MaterialDemand" ADD COLUMN     "boqItemId" UUID;

-- AlterTable
ALTER TABLE "PurchaseRequest" ADD COLUMN     "clientReference" VARCHAR(100);

-- AlterTable
ALTER TABLE "PurchaseRequestItem" ADD COLUMN     "optimizationOptionLineId" UUID;

-- AlterTable
ALTER TABLE "PurchaseOrderItem" ADD COLUMN     "supplierCommitmentId" UUID;

-- AlterTable
ALTER TABLE "DocumentRecord" ADD COLUMN     "boqId" UUID,
ADD COLUMN     "content" BYTEA,
ADD COLUMN     "previousDocumentId" UUID,
ADD COLUMN     "purchaseOrderId" UUID,
ADD COLUMN     "purchaseRequestId" UUID,
ADD COLUMN     "supplierQuotationId" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "MaterialDemand_boqItemId_key" ON "MaterialDemand"("boqItemId");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseRequest_projectId_clientReference_key" ON "PurchaseRequest"("projectId", "clientReference");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentRecord_previousDocumentId_key" ON "DocumentRecord"("previousDocumentId");

-- AddForeignKey
ALTER TABLE "MaterialDemand" ADD CONSTRAINT "MaterialDemand_boqItemId_fkey" FOREIGN KEY ("boqItemId") REFERENCES "BOQItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseRequestItem" ADD CONSTRAINT "PurchaseRequestItem_optimizationOptionLineId_fkey" FOREIGN KEY ("optimizationOptionLineId") REFERENCES "OptimizationOptionLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderItem" ADD CONSTRAINT "PurchaseOrderItem_supplierCommitmentId_fkey" FOREIGN KEY ("supplierCommitmentId") REFERENCES "SupplierQuantityCommitment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentRecord" ADD CONSTRAINT "DocumentRecord_boqId_fkey" FOREIGN KEY ("boqId") REFERENCES "BOQ"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentRecord" ADD CONSTRAINT "DocumentRecord_purchaseRequestId_fkey" FOREIGN KEY ("purchaseRequestId") REFERENCES "PurchaseRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentRecord" ADD CONSTRAINT "DocumentRecord_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentRecord" ADD CONSTRAINT "DocumentRecord_supplierQuotationId_fkey" FOREIGN KEY ("supplierQuotationId") REFERENCES "SupplierQuotation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentRecord" ADD CONSTRAINT "DocumentRecord_previousDocumentId_fkey" FOREIGN KEY ("previousDocumentId") REFERENCES "DocumentRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- One current approval per BOQ code within a project. Preserve historical revisions.
CREATE UNIQUE INDEX "BOQ_one_approved_revision" ON "BOQ" ("projectId", "code") WHERE "status" = 'APPROVED';

-- Preserve existing metadata-only documents while constraining new stored files.
ALTER TABLE "DocumentRecord" ADD CONSTRAINT "DocumentRecord_private_content" CHECK (
  num_nonnulls("boqId", "purchaseRequestId", "purchaseOrderId", "supplierQuotationId") <= 1
  AND ("content" IS NULL OR (
    num_nonnulls("boqId", "purchaseRequestId", "purchaseOrderId", "supplierQuotationId") = 1
    AND "projectId" IS NOT NULL
    AND "mimeType" = 'application/pdf'
    AND octet_length("content") BETWEEN 1 AND 2097152
    AND "fileSizeBytes" = octet_length("content")
  ))
  AND ("previousDocumentId" IS NULL OR "previousDocumentId" <> "id")
);

CREATE INDEX "DocumentRecord_project_boq_idx" ON "DocumentRecord" ("projectId", "boqId");
CREATE INDEX "DocumentRecord_project_purchase_request_idx" ON "DocumentRecord" ("projectId", "purchaseRequestId");
CREATE INDEX "DocumentRecord_project_purchase_order_idx" ON "DocumentRecord" ("projectId", "purchaseOrderId");
CREATE INDEX "DocumentRecord_project_quotation_idx" ON "DocumentRecord" ("projectId", "supplierQuotationId");
CREATE INDEX "PurchaseRequestItem_optimization_line_idx" ON "PurchaseRequestItem" ("optimizationOptionLineId");
CREATE INDEX "PurchaseOrderItem_supplier_commitment_idx" ON "PurchaseOrderItem" ("supplierCommitmentId");

COMMIT;
