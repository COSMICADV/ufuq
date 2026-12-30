-- ===========================================================================
-- 1to1OS Business — Restaurants & Cafés: discount control, moving and merging
-- tables, paying a bill by its items, and e-receipts for restaurant orders.
--
-- MIGRATION IMPLICATIONS — DOCUMENT 27 RULE 31
--   What data exists:   none is changed. New columns are empty or keep today's
--                       behaviour (no discount limit); e-receipts already
--                       issued stay a store sale's.
--   In-flight records:  open orders keep working; their earlier discounts
--                       simply have no recorded reason.
--   Reversibility:      drop the new table and columns, and make
--                       eta_receipts.sale_id required again once no
--                       restaurant receipt exists (enum values stay).
--
--   - A discount typed at the till carries its reason, and above the
--     company's limit (a percentage of the subtotal) who approved it.
--   - Two tables' orders become one bill: the lines move to the order that
--     stays, and the other is closed pointing at it (merged_into_id).
--   - A payment may name the items it pays for, so nobody pays twice for one.
--   - An e-receipt belongs to a store sale or to a restaurant order.
-- ===========================================================================

ALTER TYPE "restaurant_reason_kind" ADD VALUE IF NOT EXISTS 'discount';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'restaurant_order.table_changed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'restaurant_order.merged';

ALTER TABLE "restaurant_settings"
  -- Null: no limit. Otherwise the largest discount, in percent of the
  -- subtotal, a cashier gives without a supervisor.
  ADD COLUMN "discount_limit" DECIMAL(5, 2)
    CONSTRAINT "restaurant_settings_discount_limit_check" CHECK ("discount_limit" IS NULL OR "discount_limit" BETWEEN 0 AND 100);

ALTER TABLE "restaurant_orders"
  ADD COLUMN "discount_reason_id" UUID,
  ADD COLUMN "discount_reason" VARCHAR(300),
  ADD COLUMN "discount_approved_by" UUID,
  ADD COLUMN "merged_into_id" UUID;
ALTER TABLE "restaurant_orders"
  ADD CONSTRAINT "restaurant_orders_discount_reason_id_fkey" FOREIGN KEY ("discount_reason_id") REFERENCES "restaurant_reasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "restaurant_orders_merged_into_id_fkey" FOREIGN KEY ("merged_into_id") REFERENCES "restaurant_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  -- A merged order is closed, never left open beside the bill it joined.
  ADD CONSTRAINT "restaurant_orders_merged_check" CHECK ("merged_into_id" IS NULL OR ("status" = 'cancelled' AND "merged_into_id" <> "id"));
CREATE INDEX "restaurant_orders_merged_into_id_idx" ON "restaurant_orders"("merged_into_id");

-- Merging moves lines to the order that stays; nothing else about them changes.
GRANT UPDATE ("order_id", "sort_order") ON "restaurant_order_items" TO "ufuq_app";

-- ---------------------------------------------------------------------------
-- The items a payment covers
-- ---------------------------------------------------------------------------
CREATE TABLE "restaurant_payment_items" (
    "payment_id"  UUID      NOT NULL,
    "item_id"     UUID      NOT NULL,
    "company_id"  UUID      NOT NULL,
    "quantity"    SMALLINT  NOT NULL,
    CONSTRAINT "restaurant_payment_items_pkey" PRIMARY KEY ("payment_id", "item_id"),
    CONSTRAINT "restaurant_payment_items_quantity_check" CHECK ("quantity" > 0)
);
CREATE INDEX "restaurant_payment_items_item_id_idx" ON "restaurant_payment_items"("item_id");
ALTER TABLE "restaurant_payment_items"
  ADD CONSTRAINT "restaurant_payment_items_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "restaurant_order_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "restaurant_payment_items_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "restaurant_order_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "restaurant_payment_items_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Like the payments themselves: written once, never edited or deleted.
GRANT SELECT, INSERT ON "restaurant_payment_items" TO "ufuq_app";
ALTER TABLE "restaurant_payment_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "restaurant_payment_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "restaurant_payment_items"
  USING ("company_id" = NULLIF(current_setting('app.company_id', true), '')::uuid)
  WITH CHECK ("company_id" = NULLIF(current_setting('app.company_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- E-receipts: a store sale's, or a restaurant order's
-- ---------------------------------------------------------------------------
ALTER TABLE "menu_items" ADD COLUMN "eta_item_code" VARCHAR(100);

ALTER TABLE "eta_receipts"
  ALTER COLUMN "sale_id" DROP NOT NULL,
  ADD COLUMN "order_id" UUID;
ALTER TABLE "eta_receipts"
  ADD CONSTRAINT "eta_receipts_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "restaurant_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT "eta_receipts_source_check" CHECK (num_nonnulls("sale_id", "order_id") = 1);
CREATE UNIQUE INDEX "eta_receipts_order_id_receipt_type_key" ON "eta_receipts"("order_id", "receipt_type");
