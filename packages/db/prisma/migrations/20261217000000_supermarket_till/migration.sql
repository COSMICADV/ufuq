-- ===========================================================================
-- 1to1OS Business — Supermarket, phase 1: the till.
--
-- MIGRATION IMPLICATIONS — DOCUMENT 27 RULE 31
--   What data exists:   none is changed. "supermarket" joins the activities a
--                       company may choose; existing companies keep theirs.
--                       Products gain "sold by weight" (false for all of
--                       them, so every product still sells in whole pieces).
--                       Branches gain a receipt counter starting at 1, and
--                       shifts an optional sign-off; both stay empty for
--                       restaurants. Five tables and six audit actions are added.
--   In-flight records:  none. Open restaurant shifts are untouched: a shift's
--                       totals now also read till sales and cash in and out,
--                       of which a restaurant has none.
--   Reversibility:      drop the five tables and the three columns, and put the
--                       old activity CHECK back (enum values stay).
--
-- A supermarket shares the restaurant's sales base — branches, the team,
-- payment methods, reasons and cashier shifts — so one drawer, one shift and
-- one list of payment methods serve both. What it adds is its own document:
-- a till sale (or a return against one), with its lines and the money on
-- it, which takes its products out of the branch's warehouse through the
-- stock ledger. Sales and money are written once: a void marks the sale and
-- gives the money back as negative rows; a return is its own document.
-- ===========================================================================

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'supermarket_sale.completed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'supermarket_sale.voided';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'supermarket_sale.returned';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'supermarket_product.changed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'pos_cash.moved';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'pos_pin.changed';

-- A supermarket's team: cashiers, and supervisors who approve at the till.
ALTER TYPE "restaurant_role" ADD VALUE IF NOT EXISTS 'supervisor';

CREATE TYPE "store_sale_kind" AS ENUM ('sale', 'return');
CREATE TYPE "store_sale_status" AS ENUM ('completed', 'voided');

-- ---------------------------------------------------------------------------
-- The activity
-- ---------------------------------------------------------------------------
ALTER TABLE "companies" DROP CONSTRAINT "companies_business_activity_check";
ALTER TABLE "companies" ADD CONSTRAINT "companies_business_activity_check" CHECK (
  "business_activity" IS NULL
  OR "business_activity" IN ('medical', 'food', 'supermarket', 'clothing', 'perfume', 'fitness', 'beauty', 'retail', 'other')
);

-- ---------------------------------------------------------------------------
-- Products, branches and shifts
-- ---------------------------------------------------------------------------
ALTER TABLE "products" ADD COLUMN "sold_by_weight" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "restaurant_branches" ADD COLUMN "next_sale_number" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "restaurant_shifts" ADD COLUMN "close_approved_by" UUID;
ALTER TABLE "restaurant_shifts"
  ADD CONSTRAINT "restaurant_shifts_close_approved_by_fkey" FOREIGN KEY ("close_approved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "restaurant_shifts_close_approved_check" CHECK ("close_approved_by" IS NULL OR "closed_at" IS NOT NULL);

-- ---------------------------------------------------------------------------
-- Barcodes: a piece, a pack or a carton of a product
-- ---------------------------------------------------------------------------
CREATE TABLE "product_barcodes" (
    "id"             UUID            NOT NULL,
    "company_id"     UUID            NOT NULL,
    "product_id"     UUID            NOT NULL,
    "code"           VARCHAR(64)     NOT NULL,
    "pack_quantity"  DECIMAL(15,3)   NOT NULL DEFAULT 1,
    "created_at"     TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "product_barcodes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "product_barcodes_pack_quantity_check" CHECK ("pack_quantity" > 0),
    CONSTRAINT "product_barcodes_code_check" CHECK ("code" ~ '^[0-9A-Za-z-]{3,64}$')
);
-- One code means one product in a company.
CREATE UNIQUE INDEX "product_barcodes_company_id_code_key" ON "product_barcodes"("company_id", "code");
CREATE INDEX "product_barcodes_product_id_idx" ON "product_barcodes"("product_id");
ALTER TABLE "product_barcodes"
  ADD CONSTRAINT "product_barcodes_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "product_barcodes_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Approval PINs (supervisors and the owner)
-- ---------------------------------------------------------------------------
CREATE TABLE "pos_pins" (
    "user_id"     UUID            NOT NULL,
    "company_id"  UUID            NOT NULL,
    "pin_hash"    VARCHAR(255)    NOT NULL,
    "updated_at"  TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "pos_pins_pkey" PRIMARY KEY ("user_id")
);
ALTER TABLE "pos_pins"
  ADD CONSTRAINT "pos_pins_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "pos_pins_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Till sales and returns
-- ---------------------------------------------------------------------------
CREATE TABLE "store_sales" (
    "id"                UUID                 NOT NULL,
    "company_id"        UUID                 NOT NULL,
    "branch_id"         UUID                 NOT NULL,
    "shift_id"          UUID                 NOT NULL,
    "number"            INTEGER              NOT NULL,
    "kind"              "store_sale_kind"    NOT NULL,
    "original_sale_id"  UUID,
    "status"            "store_sale_status"  NOT NULL DEFAULT 'completed',
    "subtotal"          DECIMAL(15,2)        NOT NULL,
    "total"             DECIMAL(15,2)        NOT NULL,
    "tax_rate"          DECIMAL(5,2)         NOT NULL,
    "tax_included"      DECIMAL(15,2)        NOT NULL,
    "approved_by"       UUID,
    "reason"            VARCHAR(300),
    "voided_at"         TIMESTAMPTZ(3),
    "voided_by"         UUID,
    "void_reason"       VARCHAR(300),
    "void_approved_by"  UUID,
    "client_key"        VARCHAR(64)          NOT NULL,
    "created_by"        UUID                 NOT NULL,
    "created_at"        TIMESTAMPTZ(3)       NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "store_sales_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "store_sales_amounts_check" CHECK ("subtotal" >= 0 AND "total" >= 0 AND "tax_included" >= 0 AND "tax_included" <= "total"),
    CONSTRAINT "store_sales_kind_check" CHECK (
      ("kind" = 'sale' AND "original_sale_id" IS NULL)
      OR ("kind" = 'return' AND "original_sale_id" IS NOT NULL AND "reason" IS NOT NULL AND "status" = 'completed')
    ),
    CONSTRAINT "store_sales_void_check" CHECK (
      ("status" = 'completed' AND "voided_at" IS NULL AND "voided_by" IS NULL AND "void_reason" IS NULL)
      OR ("status" = 'voided' AND "voided_at" IS NOT NULL AND "voided_by" IS NOT NULL AND "void_reason" IS NOT NULL)
    )
);
CREATE UNIQUE INDEX "store_sales_company_id_client_key_key" ON "store_sales"("company_id", "client_key");
CREATE UNIQUE INDEX "store_sales_branch_id_number_key" ON "store_sales"("branch_id", "number");
CREATE INDEX "store_sales_shift_id_idx" ON "store_sales"("shift_id");
CREATE INDEX "store_sales_original_sale_id_idx" ON "store_sales"("original_sale_id");
CREATE INDEX "store_sales_company_id_created_at_idx" ON "store_sales"("company_id", "created_at");
ALTER TABLE "store_sales"
  ADD CONSTRAINT "store_sales_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "store_sales_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "restaurant_branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_sales_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "restaurant_shifts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_sales_original_sale_id_fkey" FOREIGN KEY ("original_sale_id") REFERENCES "store_sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_sales_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_sales_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_sales_voided_by_fkey" FOREIGN KEY ("voided_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_sales_void_approved_by_fkey" FOREIGN KEY ("void_approved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "store_sale_lines" (
    "id"                UUID            NOT NULL,
    "company_id"        UUID            NOT NULL,
    "sale_id"           UUID            NOT NULL,
    "product_id"        UUID            NOT NULL,
    "original_line_id"  UUID,
    "name_ar"           VARCHAR(200)    NOT NULL,
    "name_en"           VARCHAR(200)    NOT NULL,
    "unit"              VARCHAR(20)     NOT NULL,
    "barcode"           VARCHAR(64),
    "quantity"          DECIMAL(15,3)   NOT NULL,
    "list_price"        DECIMAL(15,2)   NOT NULL,
    "unit_price"        DECIMAL(15,2)   NOT NULL,
    "line_total"        DECIMAL(15,2)   NOT NULL,
    "unit_cost"         DECIMAL(15,2),
    "restock"           BOOLEAN,
    "sort_order"        SMALLINT        NOT NULL DEFAULT 0,
    CONSTRAINT "store_sale_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "store_sale_lines_amounts_check" CHECK (
      "quantity" > 0 AND "list_price" >= 0 AND "unit_price" >= 0 AND "line_total" >= 0
    )
);
CREATE INDEX "store_sale_lines_sale_id_idx" ON "store_sale_lines"("sale_id");
CREATE INDEX "store_sale_lines_original_line_id_idx" ON "store_sale_lines"("original_line_id");
ALTER TABLE "store_sale_lines"
  ADD CONSTRAINT "store_sale_lines_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "store_sale_lines_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "store_sales"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "store_sale_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_sale_lines_original_line_id_fkey" FOREIGN KEY ("original_line_id") REFERENCES "store_sale_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "store_sale_payments" (
    "id"           UUID                       NOT NULL,
    "company_id"   UUID                       NOT NULL,
    "sale_id"      UUID                       NOT NULL,
    "shift_id"     UUID                       NOT NULL,
    "method_id"    UUID                       NOT NULL,
    -- The method's kind when the money moved: a renamed method does not move cash.
    "method_kind"  "restaurant_payment_kind"  NOT NULL,
    -- Positive taken, negative given back.
    "amount"       DECIMAL(15,2)              NOT NULL,
    "tendered"     DECIMAL(15,2),
    "created_by"   UUID                       NOT NULL,
    "created_at"   TIMESTAMPTZ(3)             NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "store_sale_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "store_sale_payments_amount_check" CHECK ("amount" <> 0),
    CONSTRAINT "store_sale_payments_tendered_check" CHECK (
      "tendered" IS NULL OR ("method_kind" = 'cash' AND "amount" > 0 AND "tendered" >= "amount")
    )
);
CREATE INDEX "store_sale_payments_sale_id_idx" ON "store_sale_payments"("sale_id");
CREATE INDEX "store_sale_payments_shift_id_idx" ON "store_sale_payments"("shift_id");
ALTER TABLE "store_sale_payments"
  ADD CONSTRAINT "store_sale_payments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "store_sale_payments_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "store_sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_sale_payments_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "restaurant_shifts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_sale_payments_method_id_fkey" FOREIGN KEY ("method_id") REFERENCES "restaurant_payment_methods"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_sale_payments_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Cash in and out of a drawer
-- ---------------------------------------------------------------------------
CREATE TABLE "pos_cash_movements" (
    "id"          UUID            NOT NULL,
    "company_id"  UUID            NOT NULL,
    "shift_id"    UUID            NOT NULL,
    "amount"      DECIMAL(15,2)   NOT NULL,
    "reason"      VARCHAR(300)    NOT NULL,
    "created_by"  UUID            NOT NULL,
    "created_at"  TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "pos_cash_movements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pos_cash_movements_amount_check" CHECK ("amount" <> 0),
    CONSTRAINT "pos_cash_movements_reason_check" CHECK (length(trim("reason")) >= 2)
);
CREATE INDEX "pos_cash_movements_shift_id_idx" ON "pos_cash_movements"("shift_id");
ALTER TABLE "pos_cash_movements"
  ADD CONSTRAINT "pos_cash_movements_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "pos_cash_movements_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "restaurant_shifts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "pos_cash_movements_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Privileges and tenant isolation
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON "product_barcodes" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "pos_pins" TO "ufuq_app";
-- A sale is only ever marked voided; its lines and money are never edited.
GRANT SELECT, INSERT, UPDATE ON "store_sales" TO "ufuq_app";
GRANT SELECT, INSERT ON "store_sale_lines" TO "ufuq_app";
GRANT SELECT, INSERT ON "store_sale_payments" TO "ufuq_app";
GRANT SELECT, INSERT ON "pos_cash_movements" TO "ufuq_app";

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['product_barcodes', 'pos_pins', 'store_sales', 'store_sale_lines', 'store_sale_payments', 'pos_cash_movements']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation" ON %I USING ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid) WITH CHECK ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END $$;
