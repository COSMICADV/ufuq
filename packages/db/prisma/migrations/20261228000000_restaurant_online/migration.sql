-- ===========================================================================
-- 1to1OS Business — restaurants and cafes: online ordering and the delivery
-- screen (cafe phase 4, restaurant delivery dashboard).
--
-- MIGRATION IMPLICATIONS — DOCUMENT 27 RULE 31
--   What data exists:   none is changed. Order pages gain whether they take
--                       delivery and pickup (both on). Restaurant orders gain
--                       a channel ('pos'), a delivery fee (0), and empty
--                       rider fields. One audit action is added.
--   In-flight records:  none. Existing orders are 'pos' orders with no rider.
--   Reversibility:      drop the new columns (the enum value stays).
--
--   - A restaurant or cafe branch uses the same order page as a shop
--     (store_online_settings): customers choose from the menu, with sizes
--     and choices, for delivery by the restaurant's riders or for pickup.
--   - An online order is an ordinary restaurant order (kitchen, pickup
--     screen, payments) with channel 'online', how the customer will pay,
--     and the delivery fee inside its total.
--   - The delivery screen gives a ready delivery order to a rider, who takes
--     it out (out_at) and marks it delivered (paid_by). The rider hands in
--     the cash at a till: the payments go into that till's shift, recorded
--     as a rider settlement (store_rider_settlements, shared with shops).
-- ===========================================================================

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'restaurant.delivery_changed';

ALTER TABLE "store_online_settings"
  ADD COLUMN "pickup" BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN "delivery" BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE "restaurant_orders"
  ADD COLUMN "channel" VARCHAR(8) NOT NULL DEFAULT 'pos' CHECK ("channel" IN ('pos', 'online')),
  ADD COLUMN "delivery_fee" DECIMAL(15, 2) NOT NULL DEFAULT 0 CHECK ("delivery_fee" >= 0),
  ADD COLUMN "pay_on" VARCHAR(8) CHECK ("pay_on" IS NULL OR "pay_on" IN ('cash', 'card')),
  ADD COLUMN "rider_id" UUID,
  ADD COLUMN "out_at" TIMESTAMPTZ(3),
  ADD COLUMN "paid_by" VARCHAR(8) CHECK ("paid_by" IS NULL OR "paid_by" IN ('cash', 'card')),
  ADD COLUMN "settlement_id" UUID;
ALTER TABLE "restaurant_orders"
  ADD CONSTRAINT "restaurant_orders_rider_id_fkey" FOREIGN KEY ("rider_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "restaurant_orders_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "store_rider_settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "restaurant_orders_rider_id_status_idx" ON "restaurant_orders"("rider_id", "status");
