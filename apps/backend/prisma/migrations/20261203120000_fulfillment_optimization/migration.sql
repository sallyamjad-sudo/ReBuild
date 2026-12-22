-- AlterTable
ALTER TABLE "OptimizationOptionLine" ADD COLUMN     "supplierCommitmentId" UUID;

-- CreateTable
CREATE TABLE "FulfillmentLocation" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "siteId" UUID,
    "warehouseId" UUID,
    "inventoryLocationId" UUID,
    "supplierId" UUID,
    "latitude" DECIMAL(9,6) NOT NULL,
    "longitude" DECIMAL(9,6) NOT NULL,
    "timeZone" TEXT,
    "verifiedAt" TIMESTAMPTZ(3),
    "verifiedById" UUID,
    "revokedAt" TIMESTAMPTZ(3),
    "metadata" JSONB,

    CONSTRAINT "FulfillmentLocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierQuotation" (
    "id" UUID NOT NULL,
    "offerId" UUID NOT NULL,
    "dispatchLocationId" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "currencyCode" CHAR(3) NOT NULL,
    "unit" VARCHAR(30) NOT NULL,
    "unitPrice" DECIMAL(18,4) NOT NULL,
    "minimumQuantity" DECIMAL(18,3) NOT NULL,
    "handlingFee" DECIMAL(18,2),
    "deliveryFee" DECIMAL(18,2),
    "deliveryIncludesTransport" BOOLEAN NOT NULL,
    "validFrom" TIMESTAMPTZ(3) NOT NULL,
    "validUntil" TIMESTAMPTZ(3) NOT NULL,
    "approvedAt" TIMESTAMPTZ(3),
    "approvedById" UUID,
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "SupplierQuotation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierQuantityCommitment" (
    "id" UUID NOT NULL,
    "quotationId" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "confirmedQuantity" DECIMAL(18,3) NOT NULL,
    "remainingQuantity" DECIMAL(18,3) NOT NULL,
    "confirmedAt" TIMESTAMPTZ(3) NOT NULL,
    "readyAt" TIMESTAMPTZ(3) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "supplierBatchRef" TEXT,

    CONSTRAINT "SupplierQuantityCommitment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FulfillmentRate" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "materialId" UUID NOT NULL,
    "originId" UUID,
    "destinationId" UUID,
    "vehicleProfile" TEXT NOT NULL,
    "currencyCode" CHAR(3) NOT NULL,
    "capacityQuantity" DECIMAL(18,3) NOT NULL,
    "fixedChargePerTrip" DECIMAL(18,2),
    "chargePerKilometer" DECIMAL(18,4),
    "handlingPerUnit" DECIMAL(18,4),
    "deliveryChargePerTrip" DECIMAL(18,2),
    "handlingSeconds" INTEGER,
    "effectiveFrom" TIMESTAMPTZ(3) NOT NULL,
    "effectiveUntil" TIMESTAMPTZ(3),
    "approvedAt" TIMESTAMPTZ(3),
    "approvedById" UUID,
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "FulfillmentRate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FulfillmentLocation_siteId_key" ON "FulfillmentLocation"("siteId");

-- CreateIndex
CREATE UNIQUE INDEX "FulfillmentLocation_warehouseId_key" ON "FulfillmentLocation"("warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "FulfillmentLocation_inventoryLocationId_key" ON "FulfillmentLocation"("inventoryLocationId");

-- CreateIndex
CREATE INDEX "FulfillmentLocation_companyId_idx" ON "FulfillmentLocation"("companyId");

-- CreateIndex
CREATE INDEX "FulfillmentLocation_supplierId_idx" ON "FulfillmentLocation"("supplierId");

-- CreateIndex
CREATE UNIQUE INDEX "SupplierQuotation_offerId_reference_key" ON "SupplierQuotation"("offerId", "reference");

-- CreateIndex
CREATE UNIQUE INDEX "SupplierQuantityCommitment_quotationId_reference_key" ON "SupplierQuantityCommitment"("quotationId", "reference");

-- CreateIndex
CREATE INDEX "FulfillmentRate_companyId_materialId_effectiveFrom_idx" ON "FulfillmentRate"("companyId", "materialId", "effectiveFrom");

-- AddForeignKey
ALTER TABLE "OptimizationOptionLine" ADD CONSTRAINT "OptimizationOptionLine_supplierCommitmentId_fkey" FOREIGN KEY ("supplierCommitmentId") REFERENCES "SupplierQuantityCommitment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentLocation" ADD CONSTRAINT "FulfillmentLocation_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentLocation" ADD CONSTRAINT "FulfillmentLocation_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentLocation" ADD CONSTRAINT "FulfillmentLocation_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentLocation" ADD CONSTRAINT "FulfillmentLocation_inventoryLocationId_fkey" FOREIGN KEY ("inventoryLocationId") REFERENCES "InventoryLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentLocation" ADD CONSTRAINT "FulfillmentLocation_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentLocation" ADD CONSTRAINT "FulfillmentLocation_verifiedById_fkey" FOREIGN KEY ("verifiedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierQuotation" ADD CONSTRAINT "SupplierQuotation_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "SupplierMaterialOffer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierQuotation" ADD CONSTRAINT "SupplierQuotation_dispatchLocationId_fkey" FOREIGN KEY ("dispatchLocationId") REFERENCES "FulfillmentLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierQuotation" ADD CONSTRAINT "SupplierQuotation_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierQuantityCommitment" ADD CONSTRAINT "SupplierQuantityCommitment_quotationId_fkey" FOREIGN KEY ("quotationId") REFERENCES "SupplierQuotation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentRate" ADD CONSTRAINT "FulfillmentRate_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentRate" ADD CONSTRAINT "FulfillmentRate_materialId_fkey" FOREIGN KEY ("materialId") REFERENCES "Material"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentRate" ADD CONSTRAINT "FulfillmentRate_originId_fkey" FOREIGN KEY ("originId") REFERENCES "FulfillmentLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentRate" ADD CONSTRAINT "FulfillmentRate_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "FulfillmentLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentRate" ADD CONSTRAINT "FulfillmentRate_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "FulfillmentLocation" ADD CONSTRAINT "FulfillmentLocation_valid_coordinates" CHECK ("latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180);
ALTER TABLE "FulfillmentLocation" ADD CONSTRAINT "FulfillmentLocation_valid_owner" CHECK (num_nonnulls("siteId", "warehouseId", "supplierId") <= 1 AND num_nonnulls("siteId", "warehouseId", "supplierId", "inventoryLocationId") >= 1 AND ("supplierId" IS NULL OR "inventoryLocationId" IS NULL));
ALTER TABLE "FulfillmentLocation" ADD CONSTRAINT "FulfillmentLocation_verification_pair" CHECK (("verifiedAt" IS NULL) = ("verifiedById" IS NULL));
ALTER TABLE "SupplierQuotation" ADD CONSTRAINT "SupplierQuotation_valid_terms" CHECK ("validUntil" > "validFrom" AND "minimumQuantity" >= 0 AND "unitPrice" >= 0 AND "handlingFee" >= 0 AND "deliveryFee" >= 0 AND (NOT "deliveryIncludesTransport" OR "deliveryFee" IS NOT NULL) AND (("approvedAt" IS NULL) = ("approvedById" IS NULL)));
ALTER TABLE "SupplierQuantityCommitment" ADD CONSTRAINT "SupplierQuantityCommitment_valid_terms" CHECK ("confirmedQuantity" > 0 AND "remainingQuantity" BETWEEN 0 AND "confirmedQuantity" AND "expiresAt" > "confirmedAt");
ALTER TABLE "FulfillmentRate" ADD CONSTRAINT "FulfillmentRate_valid_terms" CHECK ("capacityQuantity" > 0 AND "fixedChargePerTrip" >= 0 AND "chargePerKilometer" >= 0 AND "handlingPerUnit" >= 0 AND "deliveryChargePerTrip" >= 0 AND "handlingSeconds" >= 0 AND ("effectiveUntil" IS NULL OR "effectiveUntil" > "effectiveFrom") AND (("approvedAt" IS NULL) = ("approvedById" IS NULL)));
