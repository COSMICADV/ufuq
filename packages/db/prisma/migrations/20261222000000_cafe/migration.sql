-- ===========================================================================
-- 1to1OS Business — the cafe, phases 1 and 2: a counter-first way of running
-- the Restaurants & Cafés workspace.
--
-- MIGRATION IMPLICATIONS — DOCUMENT 27 RULE 31
--   What data exists:   none is changed. Categories and team members gain a
--                       station (empty), order lines a station and a "made"
--                       time (empty), payments a tip (0). Twelve tables, one
--                       role and eight audit actions are added. A company
--                       without a settings row works exactly as before.
--   In-flight records:  none. Orders made before this migration have no
--                       station on their lines and are shown on every screen.
--   Reversibility:      drop the twelve tables and the new columns (enum
--                       values on existing types stay).
--
-- Phase 1, the counter and the bar:
--   - restaurant_settings: the cafe setting (counter first), whether menu
--     prices include VAT, and whether tips are taken.
--   - prep_stations: where items are made (Bar, Kitchen). A category is sent
--     to one station; a barista or cook may be tied to one.
--   - Choice groups: a named group of choices with rules (at least, at most),
--     shared by many items (Milk: full fat, skimmed, oat +15).
--   - Each order line keeps its station and when it was made; the order is
--     ready when every line is.
--   - A payment may carry a tip, outside the order total and its VAT.
--
-- Phase 2, recipes and stock:
--   - A choice may use stock: it adds a product, or puts it in place of one of
--     the recipe's products (oat milk in place of milk).
--   - Waste is logged with a reason and leaves stock as damage.
--   - Batch prep (cold brew, syrups) turns products into another product by
--     a prep recipe.
--   - A stock count records what was found, sets the books to it, and keeps
--     the gap and its cost.
-- ===========================================================================

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'cafe.settings_changed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'cafe.station_changed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'cafe.choice_group_changed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'cafe.choice_recipe_changed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'cafe.waste_logged';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'cafe.prep_recipe_changed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'cafe.batch_made';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'cafe.stock_counted';

ALTER TYPE "restaurant_role" ADD VALUE IF NOT EXISTS 'barista';

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
CREATE TABLE "restaurant_settings" (
    "company_id"          UUID            NOT NULL,
    -- The cafe: orders are taken and paid at the counter, then made.
    "counter_first"       BOOLEAN         NOT NULL DEFAULT false,
    -- Menu prices are what the customer pays, VAT included.
    "prices_include_tax"  BOOLEAN         NOT NULL DEFAULT false,
    "tips"                BOOLEAN         NOT NULL DEFAULT false,
    "updated_at"          TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "restaurant_settings_pkey" PRIMARY KEY ("company_id")
);
ALTER TABLE "restaurant_settings"
  ADD CONSTRAINT "restaurant_settings_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Stations
-- ---------------------------------------------------------------------------
CREATE TABLE "prep_stations" (
    "id"           UUID            NOT NULL,
    "company_id"   UUID            NOT NULL,
    "name"         VARCHAR(60)     NOT NULL,
    "sort_order"   SMALLINT        NOT NULL DEFAULT 0,
    "archived_at"  TIMESTAMPTZ(3),
    "created_at"   TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"   TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "prep_stations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "prep_stations_company_id_name_key" ON "prep_stations"("company_id", lower("name")) WHERE "archived_at" IS NULL;
ALTER TABLE "prep_stations"
  ADD CONSTRAINT "prep_stations_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "menu_categories" ADD COLUMN "station_id" UUID;
ALTER TABLE "menu_categories"
  ADD CONSTRAINT "menu_categories_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "prep_stations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "restaurant_staff" ADD COLUMN "station_id" UUID;
ALTER TABLE "restaurant_staff"
  ADD CONSTRAINT "restaurant_staff_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "prep_stations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "restaurant_order_items"
  ADD COLUMN "station_id" UUID,
  ADD COLUMN "made_at" TIMESTAMPTZ(3),
  ADD COLUMN "made_by" UUID;
ALTER TABLE "restaurant_order_items"
  ADD CONSTRAINT "restaurant_order_items_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "prep_stations"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "restaurant_order_items_made_by_fkey" FOREIGN KEY ("made_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "restaurant_order_items_station_id_idx" ON "restaurant_order_items"("station_id");

ALTER TABLE "restaurant_order_payments" ADD COLUMN "tip" DECIMAL(15,2) NOT NULL DEFAULT 0;
ALTER TABLE "restaurant_order_payments"
  ADD CONSTRAINT "restaurant_order_payments_tip_check" CHECK ("tip" >= 0);

-- ---------------------------------------------------------------------------
-- Choice groups
-- ---------------------------------------------------------------------------
CREATE TABLE "menu_option_groups" (
    "id"           UUID            NOT NULL,
    "company_id"   UUID            NOT NULL,
    "name"         VARCHAR(80)     NOT NULL,
    -- At least this many choices (0: optional; 1 or more: required).
    "min_choices"  SMALLINT        NOT NULL DEFAULT 0,
    "max_choices"  SMALLINT        NOT NULL DEFAULT 1,
    "sort_order"   SMALLINT        NOT NULL DEFAULT 0,
    "archived_at"  TIMESTAMPTZ(3),
    "created_at"   TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"   TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "menu_option_groups_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "menu_option_groups_choices_check" CHECK ("min_choices" >= 0 AND "max_choices" >= 1 AND "min_choices" <= "max_choices" AND "max_choices" <= 20)
);
CREATE UNIQUE INDEX "menu_option_groups_company_id_name_key" ON "menu_option_groups"("company_id", lower("name")) WHERE "archived_at" IS NULL;
ALTER TABLE "menu_option_groups"
  ADD CONSTRAINT "menu_option_groups_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "menu_option_choices" (
    "id"           UUID            NOT NULL,
    "company_id"   UUID            NOT NULL,
    "group_id"     UUID            NOT NULL,
    "name"         VARCHAR(80)     NOT NULL,
    "price"        DECIMAL(15,2)   NOT NULL DEFAULT 0,
    "available"    BOOLEAN         NOT NULL DEFAULT true,
    "sort_order"   SMALLINT        NOT NULL DEFAULT 0,
    "archived_at"  TIMESTAMPTZ(3),
    "created_at"   TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"   TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "menu_option_choices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "menu_option_choices_price_check" CHECK ("price" >= 0)
);
CREATE INDEX "menu_option_choices_group_id_idx" ON "menu_option_choices"("group_id");
ALTER TABLE "menu_option_choices"
  ADD CONSTRAINT "menu_option_choices_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_option_choices_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "menu_option_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "menu_item_option_groups" (
    "company_id"  UUID      NOT NULL,
    "item_id"     UUID      NOT NULL,
    "group_id"    UUID      NOT NULL,
    "sort_order"  SMALLINT  NOT NULL DEFAULT 0,
    CONSTRAINT "menu_item_option_groups_pkey" PRIMARY KEY ("item_id", "group_id")
);
CREATE INDEX "menu_item_option_groups_group_id_idx" ON "menu_item_option_groups"("group_id");
ALTER TABLE "menu_item_option_groups"
  ADD CONSTRAINT "menu_item_option_groups_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_item_option_groups_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "menu_items"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_item_option_groups_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "menu_option_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- What one choice does to the recipe of one unit: adds `quantity` of a
-- product; with `replaces_product_id`, that product's recipe line is left out.
CREATE TABLE "menu_choice_recipe_lines" (
    "id"                   UUID           NOT NULL,
    "company_id"           UUID           NOT NULL,
    "choice_id"            UUID           NOT NULL,
    "product_id"           UUID           NOT NULL,
    "quantity"             DECIMAL(15,3)  NOT NULL,
    "replaces_product_id"  UUID,
    "sort_order"           SMALLINT       NOT NULL DEFAULT 0,
    CONSTRAINT "menu_choice_recipe_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "menu_choice_recipe_lines_quantity_check" CHECK ("quantity" > 0)
);
CREATE INDEX "menu_choice_recipe_lines_choice_id_idx" ON "menu_choice_recipe_lines"("choice_id");
ALTER TABLE "menu_choice_recipe_lines"
  ADD CONSTRAINT "menu_choice_recipe_lines_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_choice_recipe_lines_choice_id_fkey" FOREIGN KEY ("choice_id") REFERENCES "menu_option_choices"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_choice_recipe_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "menu_choice_recipe_lines_replaces_product_id_fkey" FOREIGN KEY ("replaces_product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Waste
-- ---------------------------------------------------------------------------
CREATE TABLE "stock_waste_entries" (
    "id"            UUID            NOT NULL,
    "company_id"    UUID            NOT NULL,
    "branch_id"     UUID            NOT NULL,
    "warehouse_id"  UUID            NOT NULL,
    "product_id"    UUID            NOT NULL,
    "quantity"      DECIMAL(15,3)   NOT NULL,
    "reason"        VARCHAR(12)     NOT NULL,
    "note"          VARCHAR(300),
    "unit_cost"     DECIMAL(15,2)   NOT NULL,
    "client_key"    VARCHAR(64)     NOT NULL,
    "created_by"    UUID            NOT NULL,
    "created_at"    TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stock_waste_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stock_waste_entries_quantity_check" CHECK ("quantity" > 0),
    CONSTRAINT "stock_waste_entries_reason_check" CHECK ("reason" IN ('spilled', 'remade', 'expired', 'tasting', 'other'))
);
CREATE UNIQUE INDEX "stock_waste_entries_company_id_client_key_key" ON "stock_waste_entries"("company_id", "client_key");
CREATE INDEX "stock_waste_entries_branch_id_created_at_idx" ON "stock_waste_entries"("branch_id", "created_at");
ALTER TABLE "stock_waste_entries"
  ADD CONSTRAINT "stock_waste_entries_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "stock_waste_entries_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "restaurant_branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "stock_waste_entries_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "stock_waste_entries_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "stock_waste_entries_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Batch prep
-- ---------------------------------------------------------------------------
CREATE TABLE "prep_recipes" (
    "id"           UUID            NOT NULL,
    "company_id"   UUID            NOT NULL,
    -- What a batch makes, and how much of it one batch makes.
    "product_id"   UUID            NOT NULL,
    "yield"        DECIMAL(15,3)   NOT NULL,
    "note"         VARCHAR(500),
    "archived_at"  TIMESTAMPTZ(3),
    "created_at"   TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"   TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "prep_recipes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "prep_recipes_yield_check" CHECK ("yield" > 0)
);
CREATE UNIQUE INDEX "prep_recipes_company_id_product_id_key" ON "prep_recipes"("company_id", "product_id") WHERE "archived_at" IS NULL;
ALTER TABLE "prep_recipes"
  ADD CONSTRAINT "prep_recipes_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "prep_recipes_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "prep_recipe_lines" (
    "id"          UUID           NOT NULL,
    "company_id"  UUID           NOT NULL,
    "recipe_id"   UUID           NOT NULL,
    "product_id"  UUID           NOT NULL,
    -- Per one batch.
    "quantity"    DECIMAL(15,3)  NOT NULL,
    "sort_order"  SMALLINT       NOT NULL DEFAULT 0,
    CONSTRAINT "prep_recipe_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "prep_recipe_lines_quantity_check" CHECK ("quantity" > 0)
);
CREATE INDEX "prep_recipe_lines_recipe_id_idx" ON "prep_recipe_lines"("recipe_id");
ALTER TABLE "prep_recipe_lines"
  ADD CONSTRAINT "prep_recipe_lines_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "prep_recipe_lines_recipe_id_fkey" FOREIGN KEY ("recipe_id") REFERENCES "prep_recipes"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "prep_recipe_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "prep_batches" (
    "id"            UUID            NOT NULL,
    "company_id"    UUID            NOT NULL,
    "branch_id"     UUID            NOT NULL,
    "warehouse_id"  UUID            NOT NULL,
    "recipe_id"     UUID            NOT NULL,
    "product_id"    UUID            NOT NULL,
    -- Batches made (1, 2, 0.5 …) and what they made.
    "batches"       DECIMAL(15,3)   NOT NULL,
    "made"          DECIMAL(15,3)   NOT NULL,
    "cost"          DECIMAL(15,2)   NOT NULL,
    "client_key"    VARCHAR(64)     NOT NULL,
    "created_by"    UUID            NOT NULL,
    "created_at"    TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "prep_batches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "prep_batches_batches_check" CHECK ("batches" > 0 AND "made" > 0 AND "cost" >= 0)
);
CREATE UNIQUE INDEX "prep_batches_company_id_client_key_key" ON "prep_batches"("company_id", "client_key");
CREATE INDEX "prep_batches_branch_id_created_at_idx" ON "prep_batches"("branch_id", "created_at");
ALTER TABLE "prep_batches"
  ADD CONSTRAINT "prep_batches_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "prep_batches_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "restaurant_branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "prep_batches_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "prep_batches_recipe_id_fkey" FOREIGN KEY ("recipe_id") REFERENCES "prep_recipes"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "prep_batches_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "prep_batches_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Stock counts
-- ---------------------------------------------------------------------------
CREATE TABLE "stock_counts" (
    "id"            UUID            NOT NULL,
    "company_id"    UUID            NOT NULL,
    "branch_id"     UUID            NOT NULL,
    "warehouse_id"  UUID            NOT NULL,
    "note"          VARCHAR(300),
    "client_key"    VARCHAR(64)     NOT NULL,
    "created_by"    UUID            NOT NULL,
    "created_at"    TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stock_counts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "stock_counts_company_id_client_key_key" ON "stock_counts"("company_id", "client_key");
CREATE INDEX "stock_counts_branch_id_created_at_idx" ON "stock_counts"("branch_id", "created_at");
ALTER TABLE "stock_counts"
  ADD CONSTRAINT "stock_counts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "stock_counts_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "restaurant_branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "stock_counts_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "stock_counts_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "stock_count_lines" (
    "id"          UUID           NOT NULL,
    "company_id"  UUID           NOT NULL,
    "count_id"    UUID           NOT NULL,
    "product_id"  UUID           NOT NULL,
    -- What the books said, what was found, and the cost of one unit then.
    "expected"    DECIMAL(15,3)  NOT NULL,
    "counted"     DECIMAL(15,3)  NOT NULL,
    "unit_cost"   DECIMAL(15,2)  NOT NULL,
    CONSTRAINT "stock_count_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stock_count_lines_counted_check" CHECK ("counted" >= 0)
);
CREATE UNIQUE INDEX "stock_count_lines_count_id_product_id_key" ON "stock_count_lines"("count_id", "product_id");
ALTER TABLE "stock_count_lines"
  ADD CONSTRAINT "stock_count_lines_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "stock_count_lines_count_id_fkey" FOREIGN KEY ("count_id") REFERENCES "stock_counts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "stock_count_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Privileges and tenant isolation
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON "restaurant_settings" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "prep_stations" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "menu_option_groups" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "menu_option_choices" TO "ufuq_app";
-- An item's groups, and a choice's recipe, are replaced when edited.
GRANT SELECT, INSERT, DELETE ON "menu_item_option_groups" TO "ufuq_app";
GRANT SELECT, INSERT, DELETE ON "menu_choice_recipe_lines" TO "ufuq_app";
GRANT SELECT, INSERT ON "stock_waste_entries" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "prep_recipes" TO "ufuq_app";
GRANT SELECT, INSERT, DELETE ON "prep_recipe_lines" TO "ufuq_app";
GRANT SELECT, INSERT ON "prep_batches" TO "ufuq_app";
GRANT SELECT, INSERT ON "stock_counts" TO "ufuq_app";
GRANT SELECT, INSERT ON "stock_count_lines" TO "ufuq_app";
-- A line is marked made (and unmarked) on the bar and kitchen screens.
GRANT UPDATE ("made_at", "made_by") ON "restaurant_order_items" TO "ufuq_app";

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['restaurant_settings', 'prep_stations', 'menu_option_groups', 'menu_option_choices', 'menu_item_option_groups', 'menu_choice_recipe_lines', 'stock_waste_entries', 'prep_recipes', 'prep_recipe_lines', 'prep_batches', 'stock_counts', 'stock_count_lines']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation" ON %I USING ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid) WITH CHECK ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END $$;
