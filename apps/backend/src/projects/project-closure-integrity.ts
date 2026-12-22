import type { Prisma } from '../generated/prisma/client.js';

export async function projectInventoryInconsistencies(
  db: Prisma.TransactionClient,
  projectId: string,
  companyId: string,
) {
  const [row] = await db.$queryRaw<{ count: number }[]>`
    SELECT COUNT(*)::int AS count
    FROM "InventoryLocation" l
    LEFT JOIN "Site" s ON s.id = l."siteId"
    LEFT JOIN "Project" sp ON sp.id = s."projectId"
    LEFT JOIN "Warehouse" w ON w.id = l."warehouseId"
    LEFT JOIN "Project" wp ON wp.id = w."projectId"
    WHERE (
      s."projectId" = ${projectId}::uuid OR w."projectId" = ${projectId}::uuid
      OR EXISTS (
        SELECT 1 FROM "InventoryStock" stock
        LEFT JOIN "ProjectAllocation" a ON a."inventoryStockId" = stock.id AND a.quantity > 0
        LEFT JOIN "Reservation" r ON r."inventoryStockId" = stock.id AND r.status = 'ACTIVE'
        LEFT JOIN "MaterialRequestItem" i ON i.id = r."requestItemId"
        LEFT JOIN "MaterialRequest" req ON req.id = i."requestId"
        WHERE stock."locationId" = l.id AND (a."projectId" = ${projectId}::uuid OR req."projectId" = ${projectId}::uuid)
      )
    ) AND (
      (l."siteId" IS NULL) = (l."warehouseId" IS NULL)
      OR l."companyId" <> ${companyId}::uuid
      OR (l."siteId" IS NOT NULL AND (
        sp."companyId" IS DISTINCT FROM l."companyId" OR (l."isActive" AND s.status <> 'ACTIVE')
      ))
      OR (l."warehouseId" IS NOT NULL AND (
        w."companyId" IS DISTINCT FROM l."companyId"
        OR (w."warehouseType" = 'PROJECT' AND wp."companyId" IS DISTINCT FROM l."companyId")
        OR (w."warehouseType" = 'CENTRAL' AND w."projectId" IS NOT NULL)
        OR (l."isActive" AND NOT w."isActive")
      ))
      OR EXISTS (
        SELECT 1 FROM "InventoryStock" stock
        JOIN "MaterialBatch" batch ON batch.id = stock."batchId"
        JOIN "Supplier" supplier ON supplier.id = batch."supplierId"
        WHERE stock."locationId" = l.id AND supplier."companyId" <> l."companyId"
      )
    )
  `;
  return row.count;
}

export async function projectPendingApprovals(
  db: Prisma.TransactionClient,
  projectId: string,
  companyId: string,
) {
  const [row] = await db.$queryRaw<{ count: number }[]>`
    WITH owned_locations AS (
      SELECT l.id FROM "InventoryLocation" l
      LEFT JOIN "Site" s ON s.id = l."siteId"
      LEFT JOIN "Warehouse" w ON w.id = l."warehouseId"
      WHERE l."companyId" = ${companyId}::uuid AND (
        (l."warehouseId" IS NULL AND s."projectId" = ${projectId}::uuid)
        OR (l."siteId" IS NULL AND w."projectId" = ${projectId}::uuid
          AND w."companyId" = ${companyId}::uuid AND w."warehouseType" = 'PROJECT')
      )
    ), operations AS (
      SELECT t.id, 'TRANSFER' AS type FROM "Transfer" t
      WHERE t."companyId" = ${companyId}::uuid AND (
        t."sourceLocationId" IN (SELECT id FROM owned_locations)
        OR t."destinationLocationId" IN (SELECT id FROM owned_locations)
        OR EXISTS (
          SELECT 1 FROM "TransferItem" ti
          JOIN "Reservation" r ON r.id = ti."reservationId"
          JOIN "MaterialRequestItem" i ON i.id = r."requestItemId"
          JOIN "MaterialRequest" req ON req.id = i."requestId"
          LEFT JOIN "ProjectAllocation" a ON a.id = r."projectAllocationId"
          WHERE ti."transferId" = t.id AND (req."projectId" = ${projectId}::uuid OR a."projectId" = ${projectId}::uuid)
        )
      )
      UNION ALL SELECT id, 'PROCUREMENT' FROM "PurchaseRequest"
        WHERE "companyId" = ${companyId}::uuid AND "projectId" = ${projectId}::uuid
      UNION ALL SELECT id, 'PROCUREMENT' FROM "PurchaseOrder"
        WHERE "companyId" = ${companyId}::uuid AND "projectId" = ${projectId}::uuid
      UNION ALL SELECT a.id, 'PROJECT_REALLOCATION' FROM "ProjectAllocation" a
        JOIN "InventoryStock" stock ON stock.id = a."inventoryStockId"
        WHERE a."projectId" = ${projectId}::uuid OR stock."locationId" IN (SELECT id FROM owned_locations)
      UNION ALL SELECT w.id, 'DAMAGE_DISPOSAL' FROM "WasteRecord" w
        JOIN "InventoryStock" stock ON stock.id = w."inventoryStockId"
        WHERE stock."locationId" IN (SELECT id FROM owned_locations)
      UNION ALL SELECT r.id, 'DAMAGE_DISPOSAL' FROM "DamageReport" r
        JOIN "InventoryStock" stock ON stock.id = r."inventoryStockId"
        WHERE r."companyId" = ${companyId}::uuid AND stock."locationId" IN (SELECT id FROM owned_locations)
      UNION ALL SELECT m.id, 'STOCK_ADJUSTMENT' FROM "StockMovement" m
        WHERE m."sourceLocationId" IN (SELECT id FROM owned_locations)
          OR m."destinationLocationId" IN (SELECT id FROM owned_locations)
      UNION ALL SELECT adjustment.id, 'STOCK_ADJUSTMENT' FROM "StockAdjustmentRequest" adjustment
        WHERE adjustment."companyId" = ${companyId}::uuid
          AND adjustment."locationId" IN (SELECT id FROM owned_locations)
    )
    SELECT COUNT(*)::int AS count FROM "ApprovalRequest" a
    JOIN "ApprovalWorkflow" w ON w.id = a."workflowId"
    WHERE w."companyId" = ${companyId}::uuid AND (
      a.status IN ('PENDING', 'IN_PROGRESS') OR
      (a.status = 'APPROVED' AND a."executionStatus" = 'PENDING')
    )
      AND EXISTS (SELECT 1 FROM operations o WHERE o.id = a."operationId" AND o.type = a."operationType"::text
        AND o.type = w."operationType"::text)
  `;
  return row.count;
}
