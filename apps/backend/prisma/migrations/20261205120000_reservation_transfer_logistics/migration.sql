ALTER TYPE "TransferStatus" ADD VALUE 'READY_TO_DISPATCH';
ALTER TYPE "TransferStatus" ADD VALUE 'ARRIVED';

CREATE TYPE "TransferLogisticsEventType" AS ENUM (
  'PLANNED', 'READY', 'DISPATCHED', 'DEMO_STARTED', 'DEMO_STOPPED',
  'LIVE_LOCATION', 'MANUAL_LOCATION', 'ARRIVED', 'COMPLETED', 'CANCELLED'
);

CREATE TABLE "TransferLogistics" (
  "transferId" UUID NOT NULL PRIMARY KEY,
  "route" JSONB NOT NULL,
  "demoStartedAt" TIMESTAMP(3),
  "demoElapsedMs" INTEGER,
  CONSTRAINT "TransferLogistics_transferId_fkey" FOREIGN KEY ("transferId")
    REFERENCES "Transfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "TransferLogisticsEvent" (
  "id" UUID NOT NULL PRIMARY KEY,
  "transferId" UUID NOT NULL,
  "actorUserId" UUID NOT NULL,
  "type" "TransferLogisticsEventType" NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "latitude" DOUBLE PRECISION,
  "longitude" DOUBLE PRECISION,
  CONSTRAINT "TransferLogisticsEvent_transferId_fkey" FOREIGN KEY ("transferId")
    REFERENCES "TransferLogistics"("transferId") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "TransferLogisticsEvent_transferId_occurredAt_id_idx"
  ON "TransferLogisticsEvent"("transferId", "occurredAt", "id");
