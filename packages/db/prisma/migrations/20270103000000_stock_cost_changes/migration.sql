-- Cost changes: the owner corrects what an item costs, with a reason, and
-- the change is kept (Foodics guide topic 34). Additive only.
--
-- A change at a branch that holds the item moves the average cost of that
-- stock (product_stock.average_cost: what recipes and the cost report use);
-- where the branch holds none, it moves the product's own cost price, which
-- is what is used until stock arrives. Rows are never updated or deleted.

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'stock.cost_changed';

CREATE TABLE "stock_cost_changes" (
  "id"           UUID          NOT NULL,
  "company_id"   UUID          NOT NULL REFERENCES "companies" ("id") ON DELETE RESTRICT,
  "product_id"   UUID          NOT NULL REFERENCES "products" ("id") ON DELETE RESTRICT,
  "warehouse_id" UUID          NOT NULL REFERENCES "warehouses" ("id") ON DELETE RESTRICT,
  -- 'stock': the branch's average cost; 'product': the product's own cost price.
  "scope"        VARCHAR(10)   NOT NULL CHECK ("scope" IN ('stock', 'product')),
  "old_cost"     DECIMAL(15,2) NOT NULL CHECK ("old_cost" >= 0),
  "new_cost"     DECIMAL(15,2) NOT NULL CHECK ("new_cost" >= 0),
  -- How much the branch held when the cost changed.
  "quantity"     DECIMAL(15,3) NOT NULL,
  "reason"       TEXT          NOT NULL CHECK (length(btrim("reason")) BETWEEN 1 AND 500),
  "created_by"   UUID          NOT NULL REFERENCES "users" ("id") ON DELETE RESTRICT,
  "created_at"   TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "stock_cost_changes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "stock_cost_changes_company_created_idx" ON "stock_cost_changes" ("company_id", "created_at");
CREATE INDEX "stock_cost_changes_product_idx" ON "stock_cost_changes" ("product_id", "warehouse_id", "created_at");

GRANT SELECT, INSERT ON "stock_cost_changes" TO "ufuq_app";

ALTER TABLE "stock_cost_changes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_cost_changes" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "stock_cost_changes"
  USING ("company_id" = NULLIF(current_setting('app.company_id', true), '')::uuid)
  WITH CHECK ("company_id" = NULLIF(current_setting('app.company_id', true), '')::uuid);
