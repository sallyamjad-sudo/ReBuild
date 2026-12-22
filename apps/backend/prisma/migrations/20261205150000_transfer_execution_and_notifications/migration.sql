ALTER TYPE "ReservationStatus" ADD VALUE 'IN_TRANSIT';
ALTER TYPE "TransferLogisticsEventType" ADD VALUE 'APPROVAL_REQUESTED';
ALTER TYPE "TransferLogisticsEventType" ADD VALUE 'APPROVED';
ALTER TYPE "TransferLogisticsEventType" ADD VALUE 'REJECTED';
ALTER TYPE "TransferLogisticsEventType" ADD VALUE 'DRIVER_ASSIGNED';
ALTER TYPE "TransferLogisticsEventType" ADD VALUE 'GPS_ARRIVED';
ALTER TYPE "TransferLogisticsEventType" ADD VALUE 'DEMO_ARRIVED';
ALTER TYPE "TransferLogisticsEventType" ADD VALUE 'PARTIAL_RECEIPT';

ALTER TABLE "TransferLogistics"
  ADD COLUMN "demoAllowed" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "accountingVersion" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "driverId" UUID,
  ADD COLUMN "preparedById" UUID,
  ADD COLUMN "approvalRequestId" UUID,
  ADD COLUMN "geofenceCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "arrivalSource" VARCHAR(12),
  ADD COLUMN "expectedArrivalAt" TIMESTAMP(3),
  ADD COLUMN "delayNotifiedAt" TIMESTAMP(3),
  ADD CONSTRAINT "TransferLogistics_driverId_fkey" FOREIGN KEY ("driverId")
    REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "TransferLogistics_approvalRequestId_fkey" FOREIGN KEY ("approvalRequestId")
    REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "TransferLogistics_approvalRequestId_key" ON "TransferLogistics"("approvalRequestId");
CREATE INDEX "TransferLogistics_driverId_idx" ON "TransferLogistics"("driverId");
ALTER TABLE "TransferLogisticsEvent" ADD COLUMN "accuracyMeters" DOUBLE PRECISION, ADD COLUMN "observedAt" TIMESTAMP(3);
ALTER TABLE "TransferItem"
  ADD COLUMN "receivedDamagedQuantity" DECIMAL(18,3) NOT NULL DEFAULT 0,
  ADD COLUMN "receivedQuarantinedQuantity" DECIMAL(18,3) NOT NULL DEFAULT 0;

CREATE TABLE "TransferReceipt" (
  "id" UUID PRIMARY KEY, "transferId" UUID NOT NULL, "requestKey" UUID NOT NULL,
  "actorUserId" UUID NOT NULL, "usableQuantity" DECIMAL(18,3) NOT NULL,
  "damagedQuantity" DECIMAL(18,3) NOT NULL, "quarantinedQuantity" DECIMAL(18,3) NOT NULL,
  "notes" TEXT, "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TransferReceipt_transferId_fkey" FOREIGN KEY ("transferId")
    REFERENCES "TransferLogistics"("transferId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "TransferReceipt_transferId_requestKey_key" ON "TransferReceipt"("transferId", "requestKey");

CREATE TABLE "Notification" (
  "id" UUID PRIMARY KEY, "userId" UUID NOT NULL, "companyId" UUID NOT NULL,
  "eventType" VARCHAR(80) NOT NULL, "eventKey" VARCHAR(180) NOT NULL,
  "resourceType" VARCHAR(20) NOT NULL, "resourceId" UUID NOT NULL, "requestItemId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "readAt" TIMESTAMP(3),
  "pushAttemptedAt" TIMESTAMP(3),
  CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId")
    REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Notification_userId_eventKey_key" ON "Notification"("userId", "eventKey");
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");
CREATE INDEX "Notification_pushAttemptedAt_createdAt_idx" ON "Notification"("pushAttemptedAt", "createdAt");

CREATE TABLE "WebPushSubscription" (
  "id" UUID PRIMARY KEY, "userId" UUID NOT NULL, "endpointHash" VARCHAR(64) NOT NULL,
  "encryptedSubscription" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WebPushSubscription_userId_fkey" FOREIGN KEY ("userId")
    REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "WebPushSubscription_endpointHash_key" ON "WebPushSubscription"("endpointHash");
CREATE INDEX "WebPushSubscription_userId_idx" ON "WebPushSubscription"("userId");
