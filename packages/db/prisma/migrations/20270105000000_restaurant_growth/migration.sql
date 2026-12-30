-- ===========================================================================
-- 1to1OS Business — Restaurants & Cafés: delivery areas, delivery apps,
-- timed prices, combos made of menu items, and table bookings.
--
-- MIGRATION IMPLICATIONS — DOCUMENT 27 RULE 31
--   What data exists:   none is changed. Every new column is empty and every
--                       new table starts empty: a restaurant that sets none
--                       of this up sells exactly as before.
--   In-flight records:  open orders are untouched.
--   Reversibility:      drop the new tables and columns, and put the channel
--                       check back to ('pos', 'online') once no order came
--                       from an app (enum values stay).
--
--   - A delivery area has its own fee and smallest order. A branch without
--     areas keeps its one fee.
--   - A delivery app's orders (Talabat, elmenus…) are typed in at the till,
--     paid through the app's own payment method, and keep the app's number
--     and the commission as it was that day.
--   - A timed offer takes a percentage off the menu price on its days and
--     hours. The sold line keeps the offer's name and the full price.
--   - A choice may be a dish of the menu. Its recipe is used, and its own
--     station gets a line to make (combo_of points at the line sold).
--   - A booking may name a table; two bookings never hold one table at once.
-- ===========================================================================

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'delivery_setup.changed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'menu_offer.changed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'restaurant_reservation.changed';

-- ---------------------------------------------------------------------------
-- Delivery areas
-- ---------------------------------------------------------------------------
CREATE TABLE "delivery_zones" (
    "id"          UUID           NOT NULL,
    "company_id"  UUID           NOT NULL,
    "branch_id"   UUID           NOT NULL,
    "name"        VARCHAR(80)    NOT NULL,
    "fee"         DECIMAL(15, 2) NOT NULL,
    "min_order"   DECIMAL(15, 2) NOT NULL DEFAULT 0,
    "archived_at" TIMESTAMPTZ(3),
    "created_at"  TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "delivery_zones_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "delivery_zones_money_check" CHECK ("fee" >= 0 AND "min_order" >= 0)
);
CREATE INDEX "delivery_zones_branch_id_idx" ON "delivery_zones"("branch_id");
CREATE UNIQUE INDEX "delivery_zones_branch_name_key" ON "delivery_zones"("branch_id", lower("name")) WHERE "archived_at" IS NULL;
ALTER TABLE "delivery_zones"
  ADD CONSTRAINT "delivery_zones_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "delivery_zones_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "restaurant_branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Delivery apps
-- ---------------------------------------------------------------------------
CREATE TABLE "delivery_apps" (
    "id"          UUID           NOT NULL,
    "company_id"  UUID           NOT NULL,
    "name"        VARCHAR(60)    NOT NULL,
    -- What the app keeps, in percent of the order's total.
    "commission"  DECIMAL(5, 2)  NOT NULL DEFAULT 0,
    -- Where its money is counted: a payment method of its own.
    "method_id"   UUID           NOT NULL,
    "archived_at" TIMESTAMPTZ(3),
    "created_at"  TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "delivery_apps_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "delivery_apps_commission_check" CHECK ("commission" BETWEEN 0 AND 100)
);
CREATE UNIQUE INDEX "delivery_apps_company_name_key" ON "delivery_apps"("company_id", lower("name")) WHERE "archived_at" IS NULL;
ALTER TABLE "delivery_apps"
  ADD CONSTRAINT "delivery_apps_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "delivery_apps_method_id_fkey" FOREIGN KEY ("method_id") REFERENCES "restaurant_payment_methods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "restaurant_orders"
  ADD COLUMN "zone_id" UUID,
  ADD COLUMN "app_id" UUID,
  ADD COLUMN "app_reference" VARCHAR(60),
  ADD COLUMN "app_commission" DECIMAL(15, 2);
ALTER TABLE "restaurant_orders" DROP CONSTRAINT "restaurant_orders_channel_check";
ALTER TABLE "restaurant_orders"
  ADD CONSTRAINT "restaurant_orders_channel_check" CHECK ("channel" IN ('pos', 'online', 'app')),
  ADD CONSTRAINT "restaurant_orders_app_check" CHECK (("channel" = 'app') = ("app_id" IS NOT NULL)),
  ADD CONSTRAINT "restaurant_orders_zone_id_fkey" FOREIGN KEY ("zone_id") REFERENCES "delivery_zones"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "restaurant_orders_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "delivery_apps"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "restaurant_orders_app_id_idx" ON "restaurant_orders"("app_id");
CREATE INDEX "restaurant_orders_zone_id_idx" ON "restaurant_orders"("zone_id");

-- ---------------------------------------------------------------------------
-- Timed offers
-- ---------------------------------------------------------------------------
CREATE TABLE "menu_offers" (
    "id"           UUID           NOT NULL,
    "company_id"   UUID           NOT NULL,
    "name"         VARCHAR(80)    NOT NULL,
    "percent"      DECIMAL(5, 2)  NOT NULL,
    -- ISO weekdays, 1 Monday … 7 Sunday; empty means every day.
    "days"         SMALLINT[]     NOT NULL DEFAULT '{}',
    -- Local times 'HH:MM'. An end at or before the start runs past midnight.
    "start_time"   VARCHAR(5)     NOT NULL,
    "end_time"     VARCHAR(5)     NOT NULL,
    -- What it covers; both empty means the whole menu.
    "category_ids" UUID[]         NOT NULL DEFAULT '{}',
    "item_ids"     UUID[]         NOT NULL DEFAULT '{}',
    "active"       BOOLEAN        NOT NULL DEFAULT true,
    "archived_at"  TIMESTAMPTZ(3),
    "created_at"   TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "menu_offers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "menu_offers_percent_check" CHECK ("percent" > 0 AND "percent" <= 100),
    CONSTRAINT "menu_offers_times_check" CHECK ("start_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "end_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
);
CREATE INDEX "menu_offers_company_id_idx" ON "menu_offers"("company_id");
ALTER TABLE "menu_offers"
  ADD CONSTRAINT "menu_offers_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Combos
-- ---------------------------------------------------------------------------
ALTER TABLE "menu_option_choices"
  ADD COLUMN "menu_item_id" UUID,
  ADD COLUMN "size_id" UUID;
ALTER TABLE "menu_option_choices"
  ADD CONSTRAINT "menu_option_choices_menu_item_id_fkey" FOREIGN KEY ("menu_item_id") REFERENCES "menu_items"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_option_choices_size_id_fkey" FOREIGN KEY ("size_id") REFERENCES "menu_item_sizes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "menu_option_choices_menu_item_id_idx" ON "menu_option_choices"("menu_item_id");

ALTER TABLE "restaurant_order_items"
  ADD COLUMN "offer_name" VARCHAR(80),
  ADD COLUMN "full_price" DECIMAL(15, 2),
  ADD COLUMN "combo_of" UUID;
ALTER TABLE "restaurant_order_items"
  ADD CONSTRAINT "restaurant_order_items_combo_of_fkey" FOREIGN KEY ("combo_of") REFERENCES "restaurant_order_items"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  -- A combo's parts are only something to make: the line sold carries the price.
  ADD CONSTRAINT "restaurant_order_items_combo_check" CHECK ("combo_of" IS NULL OR ("line_total" = 0 AND "cost" IS NULL));
CREATE INDEX "restaurant_order_items_combo_of_idx" ON "restaurant_order_items"("combo_of");

-- ---------------------------------------------------------------------------
-- Bookings
-- ---------------------------------------------------------------------------
CREATE TABLE "restaurant_reservations" (
    "id"         UUID           NOT NULL,
    "company_id" UUID           NOT NULL,
    "branch_id"  UUID           NOT NULL,
    "table_id"   UUID,
    "name"       VARCHAR(120)   NOT NULL,
    "phone"      VARCHAR(40)    NOT NULL,
    "guests"     SMALLINT       NOT NULL,
    "starts_at"  TIMESTAMPTZ(3) NOT NULL,
    "ends_at"    TIMESTAMPTZ(3) NOT NULL,
    "note"       VARCHAR(300),
    "status"     VARCHAR(10)    NOT NULL DEFAULT 'booked',
    "created_by" UUID           NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "restaurant_reservations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "restaurant_reservations_guests_check" CHECK ("guests" BETWEEN 1 AND 500),
    CONSTRAINT "restaurant_reservations_time_check" CHECK ("ends_at" > "starts_at"),
    CONSTRAINT "restaurant_reservations_status_check" CHECK ("status" IN ('booked', 'seated', 'done', 'cancelled', 'no_show'))
);
CREATE INDEX "restaurant_reservations_branch_id_starts_at_idx" ON "restaurant_reservations"("branch_id", "starts_at");
CREATE INDEX "restaurant_reservations_table_id_starts_at_idx" ON "restaurant_reservations"("table_id", "starts_at");
ALTER TABLE "restaurant_reservations"
  ADD CONSTRAINT "restaurant_reservations_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "restaurant_reservations_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "restaurant_branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "restaurant_reservations_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "restaurant_tables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- The app's role, and one company never sees another's rows
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON "delivery_zones", "delivery_apps", "menu_offers", "restaurant_reservations" TO "ufuq_app";

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['delivery_zones', 'delivery_apps', 'menu_offers', 'restaurant_reservations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation" ON %I USING ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid) WITH CHECK ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;
