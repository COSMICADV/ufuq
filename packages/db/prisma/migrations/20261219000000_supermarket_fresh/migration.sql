-- ===========================================================================
-- 1to1OS Business — Supermarket, phase 2b: fresh food.
--
-- MIGRATION IMPLICATIONS — DOCUMENT 27 RULE 31
--   What data exists:   none is changed. Products gain a scale code (empty
--                       for all of them); sale lines gain "from a scale
--                       label" (false for all of them). Four tables and six
--                       audit actions are added.
--   In-flight records:  none. Stock already on hand stays outside any lot
--                       and sells before the lots (it is the oldest).
--   Reversibility:      drop the four tables and the two columns (enum
--                       values on existing types stay).
--
-- Scale labels: a weighed item's label is an EAN-13 of the company's scale
-- prefix (two digits, 20–29), the product's five-digit scale code, the price
-- in piastres (five digits) and a check digit. The till charges that price.
--
-- Lots: a delivery received with an expiry date becomes a lot in its
-- warehouse. A sale takes stock that is in no lot first, then the lots by
-- expiry date (first expiry, first out); every change to a lot is a lot
-- move, so a void or a return puts back exactly into the lots it came from.
--
-- Prices: a product's own price is its base price. A store price, for one
-- branch or for all of them, replaces it from a start time (scheduled
-- changes) until an optional end; a markdown — a lower price for a lot near
-- its expiry, at that lot's branch — comes before any other price until the
-- lot's expiry date ends or it sells out.
-- ===========================================================================

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'supermarket.settings_changed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'store_price.scheduled';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'store_price.cancelled';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'stock_lot.marked_down';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'stock_lot.written_off';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'shelf_labels.printed';

ALTER TABLE "products" ADD COLUMN "scale_code" VARCHAR(5);
ALTER TABLE "products"
  ADD CONSTRAINT "products_scale_code_check" CHECK ("scale_code" IS NULL OR "scale_code" ~ '^[0-9]{5}$');
CREATE UNIQUE INDEX "products_company_id_scale_code_key" ON "products"("company_id", "scale_code");

ALTER TABLE "store_sale_lines" ADD COLUMN "scale_label" BOOLEAN NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
CREATE TABLE "supermarket_settings" (
    "company_id"           UUID            NOT NULL,
    "scale_prefix"         VARCHAR(2)      NOT NULL DEFAULT '21',
    "expiry_warning_days"  SMALLINT        NOT NULL DEFAULT 3,
    "updated_by"           UUID,
    "updated_at"           TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "supermarket_settings_pkey" PRIMARY KEY ("company_id"),
    CONSTRAINT "supermarket_settings_scale_prefix_check" CHECK ("scale_prefix" ~ '^2[0-9]$'),
    CONSTRAINT "supermarket_settings_expiry_warning_days_check" CHECK ("expiry_warning_days" BETWEEN 0 AND 60)
);
ALTER TABLE "supermarket_settings"
  ADD CONSTRAINT "supermarket_settings_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "supermarket_settings_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Lots
-- ---------------------------------------------------------------------------
CREATE TABLE "stock_lots" (
    "id"               UUID            NOT NULL,
    "company_id"       UUID            NOT NULL,
    "product_id"       UUID            NOT NULL,
    "warehouse_id"     UUID            NOT NULL,
    "lot_code"         VARCHAR(60),
    "expiry_date"      DATE            NOT NULL,
    "received"         DECIMAL(15,3)   NOT NULL,
    "remaining"        DECIMAL(15,3)   NOT NULL,
    "unit_cost"        DECIMAL(15,2)   NOT NULL,
    "receipt_line_id"  UUID,
    "created_by"       UUID            NOT NULL,
    "created_at"       TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stock_lots_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stock_lots_amounts_check" CHECK ("received" > 0 AND "remaining" >= 0 AND "unit_cost" >= 0)
);
CREATE INDEX "stock_lots_product_id_warehouse_id_expiry_date_idx" ON "stock_lots"("product_id", "warehouse_id", "expiry_date");
CREATE INDEX "stock_lots_company_id_expiry_date_idx" ON "stock_lots"("company_id", "expiry_date");
ALTER TABLE "stock_lots"
  ADD CONSTRAINT "stock_lots_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "stock_lots_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "stock_lots_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "stock_lots_receipt_line_id_fkey" FOREIGN KEY ("receipt_line_id") REFERENCES "goods_receipt_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "stock_lots_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "stock_lot_moves" (
    "id"          UUID            NOT NULL,
    "company_id"  UUID            NOT NULL,
    "lot_id"      UUID            NOT NULL,
    "kind"        VARCHAR(20)     NOT NULL,
    "quantity"    DECIMAL(15,3)   NOT NULL,
    "sale_id"     UUID,
    "reason"      VARCHAR(200),
    "created_by"  UUID            NOT NULL,
    "created_at"  TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stock_lot_moves_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stock_lot_moves_quantity_check" CHECK ("quantity" <> 0),
    CONSTRAINT "stock_lot_moves_kind_check" CHECK ("kind" IN ('received', 'sold', 'voided', 'returned', 'written_off')),
    CONSTRAINT "stock_lot_moves_sale_check" CHECK (("sale_id" IS NOT NULL) = ("kind" IN ('sold', 'voided', 'returned')))
);
CREATE INDEX "stock_lot_moves_lot_id_idx" ON "stock_lot_moves"("lot_id");
CREATE INDEX "stock_lot_moves_sale_id_idx" ON "stock_lot_moves"("sale_id");
ALTER TABLE "stock_lot_moves"
  ADD CONSTRAINT "stock_lot_moves_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "stock_lot_moves_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "stock_lots"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  -- Checked at commit: a sale takes its stock before its own row is written.
  ADD CONSTRAINT "stock_lot_moves_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "store_sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT "stock_lot_moves_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Store prices: branch prices, scheduled changes and markdowns
-- ---------------------------------------------------------------------------
CREATE TABLE "store_prices" (
    "id"            UUID            NOT NULL,
    "company_id"    UUID            NOT NULL,
    "product_id"    UUID            NOT NULL,
    "branch_id"     UUID,
    "kind"          VARCHAR(10)     NOT NULL,
    "price"         DECIMAL(15,2)   NOT NULL,
    "starts_at"     TIMESTAMPTZ(3)  NOT NULL,
    "ends_at"       TIMESTAMPTZ(3),
    "lot_id"        UUID,
    "note"          VARCHAR(200),
    "created_by"    UUID            NOT NULL,
    "created_at"    TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_by"  UUID,
    "cancelled_at"  TIMESTAMPTZ(3),
    CONSTRAINT "store_prices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "store_prices_price_check" CHECK ("price" >= 0),
    CONSTRAINT "store_prices_kind_check" CHECK ("kind" IN ('price', 'markdown')),
    CONSTRAINT "store_prices_window_check" CHECK ("ends_at" IS NULL OR "ends_at" > "starts_at"),
    CONSTRAINT "store_prices_markdown_check" CHECK (
      ("kind" = 'markdown') = ("lot_id" IS NOT NULL) AND ("kind" = 'price' OR ("branch_id" IS NOT NULL AND "ends_at" IS NOT NULL))
    ),
    CONSTRAINT "store_prices_cancelled_check" CHECK (("cancelled_at" IS NULL) = ("cancelled_by" IS NULL))
);
CREATE INDEX "store_prices_product_id_starts_at_idx" ON "store_prices"("product_id", "starts_at");
CREATE INDEX "store_prices_company_id_starts_at_idx" ON "store_prices"("company_id", "starts_at");
CREATE INDEX "store_prices_lot_id_idx" ON "store_prices"("lot_id");
ALTER TABLE "store_prices"
  ADD CONSTRAINT "store_prices_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "store_prices_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_prices_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "restaurant_branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_prices_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "stock_lots"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_prices_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_prices_cancelled_by_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Privileges and tenant isolation
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON "supermarket_settings" TO "ufuq_app";
-- A lot's remaining quantity moves under its row lock; the moves are written once.
GRANT SELECT, INSERT, UPDATE ON "stock_lots" TO "ufuq_app";
GRANT SELECT, INSERT ON "stock_lot_moves" TO "ufuq_app";
-- A price is cancelled or ended, never deleted.
GRANT SELECT, INSERT, UPDATE ON "store_prices" TO "ufuq_app";

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['supermarket_settings', 'stock_lots', 'stock_lot_moves', 'store_prices']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation" ON %I USING ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid) WITH CHECK ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END $$;
