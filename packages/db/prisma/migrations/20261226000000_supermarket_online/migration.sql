-- ===========================================================================
-- 1to1OS Business — supermarket (and shops), phase 4: online orders and
-- delivery, and more than one branch.
--
-- MIGRATION IMPLICATIONS — DOCUMENT 27 RULE 31
--   What data exists:   none is changed. Store sales gain a delivery fee (0).
--                       Five tables, one role ('picker'), one lookup
--                       function and five audit actions are added. A branch
--                       without online settings takes no online orders.
--   In-flight records:  none.
--   Reversibility:      drop the five tables, the function and the column
--                       (enum values stay).
--
--   - store_online_settings: a branch's order page (its public link),
--     delivery fee and smallest order.
--   - store_online_orders / _lines: an order from the page, through six
--     statuses: placed, picking, ready, out_for_delivery, delivered,
--     settled (or cancelled). The picker marks each line picked, swapped
--     (after calling the customer) or missing.
--   - store_rider_settlements: a rider hands in the cash for delivered
--     orders at a till. Each order becomes a store sale in that till then:
--     stock out, receipt number, e-receipt, and the money in the drawer.
--   - staff_branch_covers: a team member who belongs to one branch and can
--     cover another.
--   - online_shop_lookup(slug): the public page finds its company without a
--     session (SECURITY DEFINER, as the QR studio's lookup).
-- ===========================================================================

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'online.settings_changed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'online.order_placed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'online.order_changed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'online.order_cancelled';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'online.rider_settled';
ALTER TYPE "restaurant_role" ADD VALUE IF NOT EXISTS 'picker';

ALTER TABLE "store_sales"
  ADD COLUMN "delivery_fee" DECIMAL(15, 2) NOT NULL DEFAULT 0 CHECK ("delivery_fee" >= 0);

-- ---------------------------------------------------------------------------
CREATE TABLE "store_online_settings" (
    "branch_id"     UUID           NOT NULL,
    "company_id"    UUID           NOT NULL,
    "enabled"       BOOLEAN        NOT NULL DEFAULT FALSE,
    "slug"          VARCHAR(40)    NOT NULL,
    "delivery_fee"  DECIMAL(15, 2) NOT NULL DEFAULT 0 CHECK ("delivery_fee" >= 0),
    "min_order"     DECIMAL(15, 2) NOT NULL DEFAULT 0 CHECK ("min_order" >= 0),
    "note"          VARCHAR(300),
    "next_number"   INTEGER        NOT NULL DEFAULT 1,
    "updated_at"    TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "store_online_settings_pkey" PRIMARY KEY ("branch_id")
);
CREATE UNIQUE INDEX "store_online_settings_slug_key" ON "store_online_settings"("slug");
ALTER TABLE "store_online_settings"
  ADD CONSTRAINT "store_online_settings_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "store_online_settings_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "restaurant_branches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "store_rider_settlements" (
    "id"             UUID           NOT NULL,
    "company_id"     UUID           NOT NULL,
    "branch_id"      UUID           NOT NULL,
    "rider_id"       UUID           NOT NULL,
    "shift_id"       UUID           NOT NULL,
    "orders"         SMALLINT       NOT NULL,
    "expected_cash"  DECIMAL(15, 2) NOT NULL,
    "counted_cash"   DECIMAL(15, 2) NOT NULL CHECK ("counted_cash" >= 0),
    "card_total"     DECIMAL(15, 2) NOT NULL DEFAULT 0,
    "note"           VARCHAR(300),
    "client_key"     VARCHAR(64)    NOT NULL,
    "created_by"     UUID           NOT NULL,
    "created_at"     TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "store_rider_settlements_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "store_rider_settlements_company_id_client_key_key" ON "store_rider_settlements"("company_id", "client_key");
CREATE INDEX "store_rider_settlements_branch_id_created_at_idx" ON "store_rider_settlements"("branch_id", "created_at");
ALTER TABLE "store_rider_settlements"
  ADD CONSTRAINT "store_rider_settlements_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "store_rider_settlements_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "restaurant_branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_rider_settlements_rider_id_fkey" FOREIGN KEY ("rider_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_rider_settlements_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "restaurant_shifts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "store_online_orders" (
    "id"              UUID           NOT NULL,
    "company_id"      UUID           NOT NULL,
    "branch_id"       UUID           NOT NULL,
    "number"          INTEGER        NOT NULL,
    "status"          VARCHAR(20)    NOT NULL DEFAULT 'placed'
                      CHECK ("status" IN ('placed', 'picking', 'ready', 'out_for_delivery', 'delivered', 'settled', 'cancelled')),
    "customer_id"     UUID           NOT NULL,
    "customer_name"   VARCHAR(120)   NOT NULL,
    "phone"           VARCHAR(20)    NOT NULL,
    "address"         VARCHAR(400)   NOT NULL,
    "note"            VARCHAR(500),
    "payment"         VARCHAR(8)     NOT NULL CHECK ("payment" IN ('cash', 'card')),
    "subtotal"        DECIMAL(15, 2) NOT NULL,
    "delivery_fee"    DECIMAL(15, 2) NOT NULL DEFAULT 0,
    "total"           DECIMAL(15, 2) NOT NULL,
    "picker_id"       UUID,
    "rider_id"        UUID,
    "paid_by"         VARCHAR(8)     CHECK ("paid_by" IS NULL OR "paid_by" IN ('cash', 'card')),
    "sale_id"         UUID,
    "settlement_id"   UUID,
    "cancel_reason"   VARCHAR(300),
    "client_key"      VARCHAR(64)    NOT NULL,
    "placed_at"       TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "picking_at"      TIMESTAMPTZ(3),
    "ready_at"        TIMESTAMPTZ(3),
    "out_at"          TIMESTAMPTZ(3),
    "delivered_at"    TIMESTAMPTZ(3),
    "settled_at"      TIMESTAMPTZ(3),
    "cancelled_at"    TIMESTAMPTZ(3),
    "updated_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "store_online_orders_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "store_online_orders_branch_id_number_key" ON "store_online_orders"("branch_id", "number");
CREATE UNIQUE INDEX "store_online_orders_company_id_client_key_key" ON "store_online_orders"("company_id", "client_key");
CREATE UNIQUE INDEX "store_online_orders_sale_id_key" ON "store_online_orders"("sale_id");
CREATE INDEX "store_online_orders_branch_id_status_idx" ON "store_online_orders"("branch_id", "status");
CREATE INDEX "store_online_orders_rider_id_status_idx" ON "store_online_orders"("rider_id", "status");
CREATE INDEX "store_online_orders_customer_id_idx" ON "store_online_orders"("customer_id");
ALTER TABLE "store_online_orders"
  ADD CONSTRAINT "store_online_orders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "store_online_orders_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "restaurant_branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_online_orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "store_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_online_orders_picker_id_fkey" FOREIGN KEY ("picker_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "store_online_orders_rider_id_fkey" FOREIGN KEY ("rider_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_online_orders_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "store_sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_online_orders_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "store_rider_settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "store_online_order_lines" (
    "id"               UUID           NOT NULL,
    "company_id"       UUID           NOT NULL,
    "order_id"         UUID           NOT NULL,
    "product_id"       UUID           NOT NULL,
    "name_ar"          VARCHAR(200)   NOT NULL,
    "name_en"          VARCHAR(200)   NOT NULL,
    "unit"             VARCHAR(20)    NOT NULL,
    "quantity"         DECIMAL(15, 3) NOT NULL CHECK ("quantity" > 0),
    "unit_price"       DECIMAL(15, 2) NOT NULL,
    -- waiting | picked | swapped | missing
    "state"            VARCHAR(8)     NOT NULL DEFAULT 'waiting'
                       CHECK ("state" IN ('waiting', 'picked', 'swapped', 'missing')),
    "picked_quantity"  DECIMAL(15, 3),
    "swap_product_id"  UUID,
    "swap_name_ar"     VARCHAR(200),
    "swap_name_en"     VARCHAR(200),
    "swap_unit_price"  DECIMAL(15, 2),
    "sort_order"       SMALLINT       NOT NULL DEFAULT 0,
    CONSTRAINT "store_online_order_lines_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "store_online_order_lines_order_id_idx" ON "store_online_order_lines"("order_id");
ALTER TABLE "store_online_order_lines"
  ADD CONSTRAINT "store_online_order_lines_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "store_online_order_lines_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "store_online_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "store_online_order_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_online_order_lines_swap_product_id_fkey" FOREIGN KEY ("swap_product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "staff_branch_covers" (
    "employee_id"  UUID           NOT NULL,
    "branch_id"    UUID           NOT NULL,
    "company_id"   UUID           NOT NULL,
    "created_at"   TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "staff_branch_covers_pkey" PRIMARY KEY ("employee_id", "branch_id")
);
ALTER TABLE "staff_branch_covers"
  ADD CONSTRAINT "staff_branch_covers_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "staff_branch_covers_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "staff_branch_covers_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "restaurant_branches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

GRANT SELECT, INSERT, UPDATE ON "store_online_settings" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "store_online_orders" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "store_online_order_lines" TO "ufuq_app";
GRANT SELECT, INSERT ON "store_rider_settlements" TO "ufuq_app";
GRANT SELECT, INSERT, DELETE ON "staff_branch_covers" TO "ufuq_app";

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['store_online_settings', 'store_online_orders', 'store_online_order_lines', 'store_rider_settlements', 'staff_branch_covers']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation" ON %I USING ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid) WITH CHECK ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END $$;

-- The public order page: which company and branch a link belongs to. Only
-- an active company's enabled page is found.
CREATE OR REPLACE FUNCTION online_shop_lookup(p_slug TEXT)
RETURNS TABLE (company_id UUID, branch_id UUID)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT s.company_id, s.branch_id
  FROM public.store_online_settings s
  JOIN public.companies c ON c.id = s.company_id
  JOIN public.restaurant_branches b ON b.id = s.branch_id
  WHERE s.slug = p_slug AND s.enabled AND c.status::text = 'active' AND c.deleted_at IS NULL
    AND b.archived_at IS NULL;
$$;
REVOKE ALL ON FUNCTION online_shop_lookup(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION online_shop_lookup(TEXT) TO "ufuq_app";
