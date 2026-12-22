BEGIN;

ALTER TABLE "DamageReport" ADD CONSTRAINT "DamageReport_hold_valid"
CHECK (
  ("sourceCondition" IS NULL AND "heldQuantity" IS NULL)
  OR ("sourceCondition" IS NOT NULL AND "heldQuantity" IS NOT NULL
    AND "reportedQuantity" > 0 AND "heldQuantity" BETWEEN 0 AND "reportedQuantity"
    AND (status <> 'CANCELLED' OR "heldQuantity" = 0))
);
ALTER TABLE "DamageReservationImpact" ADD CONSTRAINT "DamageReservationImpact_quantity_valid"
CHECK (quantity > 0 AND quantity <= "previousQuantity");
ALTER TABLE "DamageAlertSettings" ADD CONSTRAINT "DamageAlertSettings_limits"
CHECK ("windowDays" BETWEEN 1 AND 365 AND "repeatCount" BETWEEN 2 AND 100 AND "assessmentHours" BETWEEN 1 AND 8760);
ALTER TABLE "DamageEvidence" ADD CONSTRAINT "DamageEvidence_attachment_valid"
CHECK (
  size BETWEEN 1 AND 5242880 AND width BETWEEN 1 AND 4096 AND height BETWEEN 1 AND 4096
  AND width * height <= 12000000 AND "mediaType" = 'image/png'
  AND CASE stage
    WHEN 'INITIAL' THEN num_nonnulls("assessmentId", "recoveryId", "wasteId") = 0
    WHEN 'ASSESSMENT' THEN "assessmentId" IS NOT NULL AND num_nonnulls("assessmentId", "recoveryId", "wasteId") = 1
    WHEN 'WASTE_COMPLETION' THEN "wasteId" IS NOT NULL AND num_nonnulls("assessmentId", "recoveryId", "wasteId") = 1
    ELSE "recoveryId" IS NOT NULL AND num_nonnulls("assessmentId", "recoveryId", "wasteId") = 1
  END
);

CREATE FUNCTION rebuild_assert_damage_holds(stock_id UUID) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  quarantined NUMERIC;
  damaged NUMERIC;
  held_quarantined NUMERIC;
  held_damaged NUMERIC;
BEGIN
  SELECT "quarantinedQuantity", "damagedQuantity" INTO quarantined, damaged
    FROM "InventoryStock" WHERE id = stock_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT COALESCE(SUM("heldQuantity") FILTER (WHERE "sourceCondition" = 'QUARANTINED'), 0),
         COALESCE(SUM("heldQuantity") FILTER (WHERE "sourceCondition" = 'DAMAGED'), 0)
    INTO held_quarantined, held_damaged
    FROM "DamageReport" WHERE "inventoryStockId" = stock_id AND "sourceCondition" IS NOT NULL;

  IF quarantined < held_quarantined OR damaged < held_damaged THEN
    RAISE EXCEPTION 'Affected inventory is held by damage reports' USING ERRCODE = '23514';
  END IF;
END;
$$;

CREATE FUNCTION rebuild_check_damage_report_hold() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."sourceCondition" IS NOT NULL THEN
    PERFORM rebuild_assert_damage_holds(NEW."inventoryStockId");
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER damage_report_hold
  AFTER INSERT OR UPDATE OF "inventoryStockId", "sourceCondition", "heldQuantity" ON "DamageReport"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION rebuild_check_damage_report_hold();

CREATE FUNCTION rebuild_check_stock_damage_hold() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM rebuild_assert_damage_holds(NEW.id);
  RETURN NULL;
END;
$$;
CREATE TRIGGER inventory_damage_holds
  AFTER UPDATE OF "quarantinedQuantity", "damagedQuantity" ON "InventoryStock"
  FOR EACH ROW WHEN (
    NEW."quarantinedQuantity" < OLD."quarantinedQuantity"
    OR NEW."damagedQuantity" < OLD."damagedQuantity"
  )
  EXECUTE FUNCTION rebuild_check_stock_damage_hold();
COMMIT;

