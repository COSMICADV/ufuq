-- ===========================================================================
-- 1to1OS Business — Supermarket, phase 2a: buying.
--
-- MIGRATION IMPLICATIONS — DOCUMENT 27 RULE 31
--   What data exists:   none is changed. Products gain "order direct" (false
--                       for all of them). Two team roles, two enums, six
--                       tables and eight audit actions are added.
--   In-flight records:  none.
--   Reversibility:      drop the six tables, the two enums and the column
--                       (enum values on existing types stay).
--
-- A purchase order goes to one supplier for one warehouse. It is drafted,
-- submitted, approved (by the owner or a buyer; a branch manager's order of
-- direct-order goods only is approved on submit), then received — perhaps
-- in several deliveries — into its warehouse through the stock ledger, with
-- each line's lot and expiry date. A supplier's bill against the order is
-- checked line by line against what was ordered and what arrived (the
-- three-way match); one that does not match waits for approval before it
-- can be paid. Receipts and bill lines are written once; an order's running
-- received and billed quantities are kept on its lines under its row lock.
-- ===========================================================================

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'purchase_order.created';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'purchase_order.submitted';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'purchase_order.approved';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'purchase_order.ended';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'goods.received';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'supplier_bill.recorded';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'supplier_bill.approved';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'supplier_bill.paid';

ALTER TYPE "restaurant_role" ADD VALUE IF NOT EXISTS 'buyer';
ALTER TYPE "restaurant_role" ADD VALUE IF NOT EXISTS 'branch_manager';

CREATE TYPE "purchase_order_status" AS ENUM ('draft', 'submitted', 'approved', 'partially_received', 'received', 'closed', 'cancelled');
CREATE TYPE "supplier_bill_status" AS ENUM ('matched', 'needs_review', 'approved', 'paid', 'cancelled');

ALTER TABLE "products" ADD COLUMN "order_direct" BOOLEAN NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------
-- Purchase orders
-- ---------------------------------------------------------------------------
CREATE TABLE "purchase_orders" (
    "id"             UUID                     NOT NULL,
    "company_id"     UUID                     NOT NULL,
    "number"         INTEGER                  NOT NULL,
    "supplier_id"    UUID                     NOT NULL,
    "warehouse_id"   UUID                     NOT NULL,
    "status"         "purchase_order_status"  NOT NULL DEFAULT 'draft',
    "note"           VARCHAR(500),
    "expected_on"    DATE,
    "total"          DECIMAL(15,2)            NOT NULL,
    "submitted_at"   TIMESTAMPTZ(3),
    "approved_by"    UUID,
    "approved_at"    TIMESTAMPTZ(3),
    "auto_approved"  BOOLEAN                  NOT NULL DEFAULT false,
    "ended_at"       TIMESTAMPTZ(3),
    "ended_by"       UUID,
    "end_reason"     VARCHAR(300),
    "created_by"     UUID                     NOT NULL,
    "created_at"     TIMESTAMPTZ(3)           NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"     TIMESTAMPTZ(3)           NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "purchase_orders_total_check" CHECK ("total" >= 0),
    CONSTRAINT "purchase_orders_number_check" CHECK ("number" > 0),
    CONSTRAINT "purchase_orders_approved_check" CHECK (
      "status" IN ('draft', 'submitted', 'cancelled') OR ("approved_at" IS NOT NULL)
    ),
    CONSTRAINT "purchase_orders_ended_check" CHECK (
      "status" NOT IN ('closed', 'cancelled') OR ("ended_at" IS NOT NULL AND "ended_by" IS NOT NULL)
    )
);
CREATE UNIQUE INDEX "purchase_orders_company_id_number_key" ON "purchase_orders"("company_id", "number");
CREATE INDEX "purchase_orders_company_id_status_idx" ON "purchase_orders"("company_id", "status");
CREATE INDEX "purchase_orders_warehouse_id_idx" ON "purchase_orders"("warehouse_id");
CREATE INDEX "purchase_orders_supplier_id_idx" ON "purchase_orders"("supplier_id");
ALTER TABLE "purchase_orders"
  ADD CONSTRAINT "purchase_orders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "purchase_orders_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "purchase_orders_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "purchase_orders_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "purchase_orders_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "purchase_orders_ended_by_fkey" FOREIGN KEY ("ended_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "purchase_order_lines" (
    "id"                 UUID           NOT NULL,
    "company_id"         UUID           NOT NULL,
    "order_id"           UUID           NOT NULL,
    "product_id"         UUID           NOT NULL,
    "quantity"           DECIMAL(15,3)  NOT NULL,
    "unit_cost"          DECIMAL(15,2)  NOT NULL,
    "received_quantity"  DECIMAL(15,3)  NOT NULL DEFAULT 0,
    "damaged_quantity"   DECIMAL(15,3)  NOT NULL DEFAULT 0,
    "billed_quantity"    DECIMAL(15,3)  NOT NULL DEFAULT 0,
    "sort_order"         SMALLINT       NOT NULL DEFAULT 0,
    CONSTRAINT "purchase_order_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "purchase_order_lines_amounts_check" CHECK (
      "quantity" > 0 AND "unit_cost" >= 0
      AND "received_quantity" >= 0 AND "damaged_quantity" >= 0 AND "billed_quantity" >= 0
      AND "received_quantity" + "damaged_quantity" <= "quantity"
    )
);
CREATE UNIQUE INDEX "purchase_order_lines_order_id_product_id_key" ON "purchase_order_lines"("order_id", "product_id");
ALTER TABLE "purchase_order_lines"
  ADD CONSTRAINT "purchase_order_lines_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "purchase_order_lines_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "purchase_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "purchase_order_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Receiving
-- ---------------------------------------------------------------------------
CREATE TABLE "goods_receipts" (
    "id"            UUID            NOT NULL,
    "company_id"    UUID            NOT NULL,
    "order_id"      UUID            NOT NULL,
    "warehouse_id"  UUID            NOT NULL,
    "note"          VARCHAR(500),
    "client_key"    VARCHAR(64)     NOT NULL,
    "received_by"   UUID            NOT NULL,
    "received_at"   TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "goods_receipts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "goods_receipts_company_id_client_key_key" ON "goods_receipts"("company_id", "client_key");
CREATE INDEX "goods_receipts_order_id_idx" ON "goods_receipts"("order_id");
ALTER TABLE "goods_receipts"
  ADD CONSTRAINT "goods_receipts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "goods_receipts_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "goods_receipts_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "goods_receipts_received_by_fkey" FOREIGN KEY ("received_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "goods_receipt_lines" (
    "id"             UUID           NOT NULL,
    "company_id"     UUID           NOT NULL,
    "receipt_id"     UUID           NOT NULL,
    "order_line_id"  UUID           NOT NULL,
    "product_id"     UUID           NOT NULL,
    "quantity"       DECIMAL(15,3)  NOT NULL,
    "damaged"        DECIMAL(15,3)  NOT NULL DEFAULT 0,
    "unit_cost"      DECIMAL(15,2)  NOT NULL,
    "lot_code"       VARCHAR(60),
    "expiry_date"    DATE,
    CONSTRAINT "goods_receipt_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "goods_receipt_lines_amounts_check" CHECK (
      "quantity" >= 0 AND "damaged" >= 0 AND "quantity" + "damaged" > 0 AND "unit_cost" >= 0
    )
);
CREATE INDEX "goods_receipt_lines_receipt_id_idx" ON "goods_receipt_lines"("receipt_id");
CREATE INDEX "goods_receipt_lines_order_line_id_idx" ON "goods_receipt_lines"("order_line_id");
CREATE INDEX "goods_receipt_lines_product_id_expiry_date_idx" ON "goods_receipt_lines"("product_id", "expiry_date");
ALTER TABLE "goods_receipt_lines"
  ADD CONSTRAINT "goods_receipt_lines_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "goods_receipt_lines_receipt_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "goods_receipts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "goods_receipt_lines_order_line_id_fkey" FOREIGN KEY ("order_line_id") REFERENCES "purchase_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "goods_receipt_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Supplier bills
-- ---------------------------------------------------------------------------
CREATE TABLE "supplier_bills" (
    "id"                 UUID                    NOT NULL,
    "company_id"         UUID                    NOT NULL,
    "order_id"           UUID                    NOT NULL,
    "supplier_id"        UUID                    NOT NULL,
    "reference"          VARCHAR(60)             NOT NULL,
    "bill_date"          DATE                    NOT NULL,
    "total"              DECIMAL(15,2)           NOT NULL,
    "status"             "supplier_bill_status"  NOT NULL,
    "mismatches"         JSONB                   NOT NULL DEFAULT '[]',
    "approved_by"        UUID,
    "approved_at"        TIMESTAMPTZ(3),
    "approve_note"       VARCHAR(300),
    "paid_at"            TIMESTAMPTZ(3),
    "paid_by"            UUID,
    "payment_method"     VARCHAR(60),
    "payment_reference"  VARCHAR(100),
    "created_by"         UUID                    NOT NULL,
    "created_at"         TIMESTAMPTZ(3)          NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "supplier_bills_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "supplier_bills_total_check" CHECK ("total" >= 0),
    CONSTRAINT "supplier_bills_paid_check" CHECK (
      ("status" = 'paid') = ("paid_at" IS NOT NULL AND "paid_by" IS NOT NULL AND "payment_method" IS NOT NULL)
    )
);
-- A supplier's invoice number is entered once.
CREATE UNIQUE INDEX "supplier_bills_company_supplier_reference_key" ON "supplier_bills"("company_id", "supplier_id", "reference");
CREATE INDEX "supplier_bills_order_id_idx" ON "supplier_bills"("order_id");
CREATE INDEX "supplier_bills_company_id_status_idx" ON "supplier_bills"("company_id", "status");
ALTER TABLE "supplier_bills"
  ADD CONSTRAINT "supplier_bills_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "supplier_bills_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "supplier_bills_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "supplier_bills_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "supplier_bills_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "supplier_bills_paid_by_fkey" FOREIGN KEY ("paid_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "supplier_bill_lines" (
    "id"             UUID           NOT NULL,
    "company_id"     UUID           NOT NULL,
    "bill_id"        UUID           NOT NULL,
    "order_line_id"  UUID           NOT NULL,
    "quantity"       DECIMAL(15,3)  NOT NULL,
    "unit_price"     DECIMAL(15,2)  NOT NULL,
    "line_total"     DECIMAL(15,2)  NOT NULL,
    CONSTRAINT "supplier_bill_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "supplier_bill_lines_amounts_check" CHECK ("quantity" > 0 AND "unit_price" >= 0 AND "line_total" >= 0)
);
CREATE INDEX "supplier_bill_lines_bill_id_idx" ON "supplier_bill_lines"("bill_id");
CREATE INDEX "supplier_bill_lines_order_line_id_idx" ON "supplier_bill_lines"("order_line_id");
ALTER TABLE "supplier_bill_lines"
  ADD CONSTRAINT "supplier_bill_lines_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "supplier_bill_lines_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "supplier_bills"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "supplier_bill_lines_order_line_id_fkey" FOREIGN KEY ("order_line_id") REFERENCES "purchase_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Privileges and tenant isolation
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON "purchase_orders" TO "ufuq_app";
-- A draft's lines are replaced while it is a draft; afterwards only their running totals move.
GRANT SELECT, INSERT, UPDATE, DELETE ON "purchase_order_lines" TO "ufuq_app";
GRANT SELECT, INSERT ON "goods_receipts" TO "ufuq_app";
GRANT SELECT, INSERT ON "goods_receipt_lines" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "supplier_bills" TO "ufuq_app";
GRANT SELECT, INSERT ON "supplier_bill_lines" TO "ufuq_app";

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['purchase_orders', 'purchase_order_lines', 'goods_receipts', 'goods_receipt_lines', 'supplier_bills', 'supplier_bill_lines']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation" ON %I USING ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid) WITH CHECK ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END $$;
