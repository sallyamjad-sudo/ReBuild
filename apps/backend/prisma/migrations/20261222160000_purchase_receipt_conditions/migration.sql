ALTER TABLE "PurchaseReceiptLine"
  ADD COLUMN "destinationId" UUID REFERENCES "InventoryLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD COLUMN "usableQuantity" DECIMAL(18,3),
  ADD COLUMN "damagedQuantity" DECIMAL(18,3),
  ADD COLUMN "quarantinedQuantity" DECIMAL(18,3),
  ADD CONSTRAINT "PurchaseReceiptLine_condition_balance" CHECK (
    num_nonnulls("destinationId","usableQuantity","damagedQuantity","quarantinedQuantity") = 0 OR
    (num_nonnulls("destinationId","usableQuantity","damagedQuantity","quarantinedQuantity") = 4
     AND "usableQuantity" >= 0 AND "damagedQuantity" >= 0 AND "quarantinedQuantity" >= 0
     AND "receivedQuantity" > 0
     AND "receivedQuantity" = "usableQuantity" + "damagedQuantity" + "quarantinedQuantity")
  );
