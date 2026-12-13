-- ===========================================================================
-- 1to1OS Business — Restaurants & Cafés, phase R2: recipes, costing and
-- automatic stock deduction.
--
-- MIGRATION IMPLICATIONS — DOCUMENT 27 RULE 31
--   What data exists:   none is changed. One table, four nullable columns,
--                       one column with a default and one audit action are
--                       added. Existing orders keep no cost (NULL = unknown).
--   In-flight records:  none. Orders confirmed before this migration were
--                       never deducted, so cancelling one restores nothing.
--   Reversibility:      drop the table and the columns (enum values stay).
--
-- A recipe line says how much of one inventory product one unit of a menu
-- item uses. Lines with size_id NULL are the item's recipe; an item with
-- sizes may give a size its own lines, which then replace the item's lines
-- for that size. A branch names the warehouse its kitchen draws from: when
-- an order is confirmed, its ingredients leave that warehouse through the
-- stock ledger as 'sale' movements referencing the order, at the location's
-- average cost, and each order line keeps the cost it was sold at. A branch
-- without a warehouse still records cost (the company-wide average) but
-- moves no stock.
-- ===========================================================================

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'menu_item.recipe_changed';

ALTER TABLE "restaurant_branches" ADD COLUMN "warehouse_id" UUID;
ALTER TABLE "restaurant_branches"
  ADD CONSTRAINT "restaurant_branches_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "restaurant_branches_warehouse_id_idx" ON "restaurant_branches"("warehouse_id");

-- Ingredient cost of one line (all units), at the time of the order.
ALTER TABLE "restaurant_order_items" ADD COLUMN "cost" DECIMAL(15,2);
ALTER TABLE "restaurant_order_items"
  ADD CONSTRAINT "restaurant_order_items_cost_check" CHECK ("cost" IS NULL OR "cost" >= 0);

-- Ingredient cost of the whole order; NULL when no line had a recipe.
ALTER TABLE "restaurant_orders" ADD COLUMN "cost" DECIMAL(15,2);
-- Set when the order's ingredients left stock, and when they were returned
-- (a cancel before the kitchen started). Each happens at most once.
ALTER TABLE "restaurant_orders" ADD COLUMN "stock_deducted_at" TIMESTAMPTZ(3);
ALTER TABLE "restaurant_orders" ADD COLUMN "stock_restored_at" TIMESTAMPTZ(3);
ALTER TABLE "restaurant_orders"
  ADD CONSTRAINT "restaurant_orders_cost_check" CHECK ("cost" IS NULL OR "cost" >= 0),
  ADD CONSTRAINT "restaurant_orders_stock_restore_check" CHECK ("stock_restored_at" IS NULL OR "stock_deducted_at" IS NOT NULL);

CREATE TABLE "menu_recipe_lines" (
    "id"          UUID           NOT NULL,
    "company_id"  UUID           NOT NULL,
    "item_id"     UUID           NOT NULL,
    "size_id"     UUID,
    "product_id"  UUID           NOT NULL,
    -- In the product's own unit, per one unit of the menu item.
    "quantity"    DECIMAL(15,3)  NOT NULL,
    "sort_order"  SMALLINT       NOT NULL DEFAULT 0,
    CONSTRAINT "menu_recipe_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "menu_recipe_lines_quantity_check" CHECK ("quantity" > 0)
);
CREATE INDEX "menu_recipe_lines_item_id_idx" ON "menu_recipe_lines"("item_id");
CREATE INDEX "menu_recipe_lines_product_id_idx" ON "menu_recipe_lines"("product_id");
-- One line per product per recipe (the item's own, or one size's).
CREATE UNIQUE INDEX "menu_recipe_lines_item_size_product_key"
  ON "menu_recipe_lines"("item_id", COALESCE("size_id", '00000000-0000-0000-0000-000000000000'::uuid), "product_id");

ALTER TABLE "menu_recipe_lines"
  ADD CONSTRAINT "menu_recipe_lines_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_recipe_lines_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "menu_items"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_recipe_lines_size_id_fkey" FOREIGN KEY ("size_id") REFERENCES "menu_item_sizes"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_recipe_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A recipe is replaced as a whole, like sizes and options.
GRANT SELECT, INSERT, UPDATE, DELETE ON "menu_recipe_lines" TO "ufuq_app";

ALTER TABLE "menu_recipe_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "menu_recipe_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "menu_recipe_lines"
  USING ("company_id" = NULLIF(current_setting('app.company_id', true), '')::uuid)
  WITH CHECK ("company_id" = NULLIF(current_setting('app.company_id', true), '')::uuid);
