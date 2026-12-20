-- ===========================================================================
-- 1to1OS Business — Supermarket, phase 3: customers, promotions, credit
-- accounts, e-receipts to the Egyptian Tax Authority, and the offline till.
--
-- MIGRATION IMPLICATIONS — DOCUMENT 27 RULE 31
--   What data exists:   none is changed. Payment methods gain "on account"
--                       (false for all of them); sales gain a customer, a
--                       discount total and offline markers (empty / false for
--                       all of them); sale lines gain a discount (0) and a
--                       promotion (empty). Nine tables, one enum value and
--                       eleven audit actions are added.
--   In-flight records:  none. Sales made before this migration have no
--                       e-receipt and are never sent.
--   Reversibility:      drop the nine tables and the new columns (enum
--                       values on existing types stay).
--
-- Customers are known by phone number, one per number in a company. A
-- customer with a credit limit may buy "on account": an "On account" payment
-- method (one per company, kind other) takes the amount onto the customer's
-- ledger; a payment at the till takes it off. The balance is the sum of the
-- ledger.
--
-- A promotion takes money off listed products, at chosen branches, between
-- two moments, on chosen days and hours: a percentage, an amount off each
-- unit, N for a price, or buy N get M free. The till applies the best one to
-- each line; the server works it out again.
--
-- E-receipts: when a branch's POS is registered with the tax authority, each
-- sale and return becomes a receipt document (v1.2), chained to the POS's
-- previous receipt by its UUID, and a background job submits it with
-- retries. Credentials are written once and never read back by the API.
--
-- Offline: a sale made while the till had no connection keeps the time it
-- was made and the prices the till charged; one whose prices differ from the
-- server's at that time is marked for review instead of being refused.
-- ===========================================================================

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'store_customer.created';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'store_customer.updated';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'store_customer.payment';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'store_customer.adjusted';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'store_promotion.created';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'store_promotion.updated';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'store_promotion.ended';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'eta.settings_changed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'eta.pos_changed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'eta.retried';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'supermarket.offline_sale';

-- ---------------------------------------------------------------------------
-- Customers and their account
-- ---------------------------------------------------------------------------
CREATE TABLE "store_customers" (
    "id"            UUID            NOT NULL,
    "company_id"    UUID            NOT NULL,
    -- Digits only, with the country code: 201001234567.
    "phone"         VARCHAR(20)     NOT NULL,
    "name"          VARCHAR(120)    NOT NULL,
    "notes"         VARCHAR(500),
    -- 0: no buying on account.
    "credit_limit"  DECIMAL(15,2)   NOT NULL DEFAULT 0,
    "created_by"    UUID            NOT NULL,
    "created_at"    TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"    TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archived_at"   TIMESTAMPTZ(3),
    CONSTRAINT "store_customers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "store_customers_phone_check" CHECK ("phone" ~ '^[0-9]{8,15}$'),
    CONSTRAINT "store_customers_credit_limit_check" CHECK ("credit_limit" >= 0)
);
CREATE UNIQUE INDEX "store_customers_company_id_phone_key" ON "store_customers"("company_id", "phone");
ALTER TABLE "store_customers"
  ADD CONSTRAINT "store_customers_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "store_customers_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "restaurant_payment_methods" ADD COLUMN "on_account" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX "restaurant_payment_methods_on_account_key" ON "restaurant_payment_methods"("company_id") WHERE "on_account";

ALTER TABLE "store_sales"
  ADD COLUMN "customer_id" UUID,
  ADD COLUMN "discount" DECIMAL(15,2) NOT NULL DEFAULT 0,
  ADD COLUMN "offline" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "sold_at" TIMESTAMPTZ(3),
  ADD COLUMN "price_review" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "store_sales"
  ADD CONSTRAINT "store_sales_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "store_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_sales_discount_check" CHECK ("discount" >= 0);
CREATE INDEX "store_sales_customer_id_idx" ON "store_sales"("customer_id");

-- The ledger: positive is owed by the customer, negative is paid or given back.
CREATE TABLE "store_customer_entries" (
    "id"           UUID            NOT NULL,
    "company_id"   UUID            NOT NULL,
    "customer_id"  UUID            NOT NULL,
    "kind"         VARCHAR(12)     NOT NULL,
    "amount"       DECIMAL(15,2)   NOT NULL,
    "sale_id"      UUID,
    "method_id"    UUID,
    "shift_id"     UUID,
    "note"         VARCHAR(300),
    "created_by"   UUID            NOT NULL,
    "created_at"   TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "store_customer_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "store_customer_entries_amount_check" CHECK ("amount" <> 0),
    CONSTRAINT "store_customer_entries_kind_check" CHECK ("kind" IN ('sale', 'refund', 'void', 'payment', 'adjustment'))
);
CREATE INDEX "store_customer_entries_customer_id_created_at_idx" ON "store_customer_entries"("customer_id", "created_at");
ALTER TABLE "store_customer_entries"
  ADD CONSTRAINT "store_customer_entries_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "store_customer_entries_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "store_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  -- Checked at commit: a sale writes its ledger entry before its own row.
  ADD CONSTRAINT "store_customer_entries_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "store_sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT "store_customer_entries_method_id_fkey" FOREIGN KEY ("method_id") REFERENCES "restaurant_payment_methods"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_customer_entries_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "restaurant_shifts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_customer_entries_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Promotions
-- ---------------------------------------------------------------------------
CREATE TABLE "store_promotions" (
    "id"            UUID            NOT NULL,
    "company_id"    UUID            NOT NULL,
    "name"          VARCHAR(120)    NOT NULL,
    -- percent | amount | multibuy (bundle_qty for bundle_price) | buy_get (buy_qty, get_qty free)
    "kind"          VARCHAR(10)     NOT NULL,
    "percent"       DECIMAL(5,2),
    "amount"        DECIMAL(15,2),
    "bundle_qty"    SMALLINT,
    "bundle_price"  DECIMAL(15,2),
    "buy_qty"       SMALLINT,
    "get_qty"       SMALLINT,
    "starts_at"     TIMESTAMPTZ(3)  NOT NULL,
    "ends_at"       TIMESTAMPTZ(3),
    -- ISO weekdays it runs (1 Monday … 7 Sunday); empty: every day.
    "days"          SMALLINT[]      NOT NULL DEFAULT '{}',
    -- Local hours it runs, HH:MM; both empty: all day.
    "time_from"     VARCHAR(5),
    "time_to"       VARCHAR(5),
    "created_by"    UUID            NOT NULL,
    "created_at"    TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"    TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at"      TIMESTAMPTZ(3),
    CONSTRAINT "store_promotions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "store_promotions_kind_check" CHECK (
      ("kind" = 'percent' AND "percent" > 0 AND "percent" < 100)
      OR ("kind" = 'amount' AND "amount" > 0)
      OR ("kind" = 'multibuy' AND "bundle_qty" >= 2 AND "bundle_price" >= 0)
      OR ("kind" = 'buy_get' AND "buy_qty" >= 1 AND "get_qty" >= 1)
    ),
    CONSTRAINT "store_promotions_window_check" CHECK ("ends_at" IS NULL OR "ends_at" > "starts_at"),
    CONSTRAINT "store_promotions_hours_check" CHECK (
      ("time_from" IS NULL AND "time_to" IS NULL)
      OR ("time_from" ~ '^[0-2][0-9]:[0-5][0-9]$' AND "time_to" ~ '^[0-2][0-9]:[0-5][0-9]$' AND "time_from" < "time_to")
    )
);
CREATE INDEX "store_promotions_company_id_starts_at_idx" ON "store_promotions"("company_id", "starts_at");
ALTER TABLE "store_promotions"
  ADD CONSTRAINT "store_promotions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "store_promotions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "store_promotion_products" (
    "promotion_id"  UUID  NOT NULL,
    "product_id"    UUID  NOT NULL,
    "company_id"    UUID  NOT NULL,
    CONSTRAINT "store_promotion_products_pkey" PRIMARY KEY ("promotion_id", "product_id")
);
CREATE INDEX "store_promotion_products_product_id_idx" ON "store_promotion_products"("product_id");
ALTER TABLE "store_promotion_products"
  ADD CONSTRAINT "store_promotion_products_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "store_promotions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "store_promotion_products_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_promotion_products_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- No rows: every branch.
CREATE TABLE "store_promotion_branches" (
    "promotion_id"  UUID  NOT NULL,
    "branch_id"     UUID  NOT NULL,
    "company_id"    UUID  NOT NULL,
    CONSTRAINT "store_promotion_branches_pkey" PRIMARY KEY ("promotion_id", "branch_id")
);
ALTER TABLE "store_promotion_branches"
  ADD CONSTRAINT "store_promotion_branches_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "store_promotions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "store_promotion_branches_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "restaurant_branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "store_promotion_branches_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "store_sale_lines"
  ADD COLUMN "discount" DECIMAL(15,2) NOT NULL DEFAULT 0,
  ADD COLUMN "promotion_id" UUID;
ALTER TABLE "store_sale_lines"
  ADD CONSTRAINT "store_sale_lines_discount_check" CHECK ("discount" >= 0),
  ADD CONSTRAINT "store_sale_lines_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "store_promotions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- E-receipts (Egyptian Tax Authority)
-- ---------------------------------------------------------------------------
CREATE TABLE "eta_settings" (
    "company_id"         UUID            NOT NULL,
    "enabled"            BOOLEAN         NOT NULL DEFAULT false,
    -- preprod | production
    "environment"        VARCHAR(12)     NOT NULL DEFAULT 'preprod',
    "rin"                VARCHAR(30),
    "trade_name"         VARCHAR(200),
    "activity_code"      VARCHAR(10),
    "item_type"          VARCHAR(5)      NOT NULL DEFAULT 'EGS',
    "default_item_code"  VARCHAR(100),
    "client_id"          VARCHAR(200),
    -- Written once, never returned by the API.
    "client_secret"      VARCHAR(500),
    "updated_by"         UUID,
    "updated_at"         TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "eta_settings_pkey" PRIMARY KEY ("company_id"),
    CONSTRAINT "eta_settings_environment_check" CHECK ("environment" IN ('preprod', 'production')),
    CONSTRAINT "eta_settings_item_type_check" CHECK ("item_type" IN ('EGS', 'GS1'))
);
ALTER TABLE "eta_settings"
  ADD CONSTRAINT "eta_settings_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One registered POS per branch.
CREATE TABLE "eta_pos" (
    "branch_id"           UUID            NOT NULL,
    "company_id"          UUID            NOT NULL,
    "branch_code"         VARCHAR(50)     NOT NULL,
    "governate"           VARCHAR(100)    NOT NULL,
    "region_city"         VARCHAR(100)    NOT NULL,
    "street"              VARCHAR(200)    NOT NULL,
    "building_number"     VARCHAR(100)    NOT NULL,
    "device_serial"       VARCHAR(100)    NOT NULL,
    "os_version"          VARCHAR(100)    NOT NULL DEFAULT 'web',
    "model_framework"     VARCHAR(100)    NOT NULL DEFAULT '1',
    -- Written once, never returned by the API.
    "pre_shared_key"      VARCHAR(500),
    -- The UUID of the last receipt this POS issued: the next one chains to it.
    "last_uuid"           VARCHAR(64)     NOT NULL DEFAULT '',
    "updated_at"          TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "eta_pos_pkey" PRIMARY KEY ("branch_id")
);
ALTER TABLE "eta_pos"
  ADD CONSTRAINT "eta_pos_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "restaurant_branches"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "eta_pos_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "eta_receipts" (
    "id"               UUID            NOT NULL,
    "company_id"       UUID            NOT NULL,
    "sale_id"          UUID            NOT NULL,
    "branch_id"        UUID            NOT NULL,
    -- s: sale receipt; r: return receipt.
    "receipt_type"     VARCHAR(1)      NOT NULL,
    "receipt_number"   VARCHAR(50)     NOT NULL,
    "uuid"             VARCHAR(64)     NOT NULL,
    "previous_uuid"    VARCHAR(64)     NOT NULL,
    "reference_uuid"   VARCHAR(64),
    -- The exact JSON submitted: its serialization is what the UUID hashes.
    "document"         TEXT            NOT NULL,
    -- queued | submitted | valid | invalid | failed
    "status"           VARCHAR(10)     NOT NULL DEFAULT 'queued',
    "submission_uuid"  VARCHAR(100),
    "attempts"         SMALLINT        NOT NULL DEFAULT 0,
    "next_attempt_at"  TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error"       VARCHAR(1000),
    "created_at"       TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submitted_at"     TIMESTAMPTZ(3),
    CONSTRAINT "eta_receipts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "eta_receipts_type_check" CHECK ("receipt_type" IN ('s', 'r')),
    CONSTRAINT "eta_receipts_status_check" CHECK ("status" IN ('queued', 'submitted', 'valid', 'invalid', 'failed'))
);
CREATE UNIQUE INDEX "eta_receipts_company_id_uuid_key" ON "eta_receipts"("company_id", "uuid");
-- A sale has its receipt, and a voided sale also its return receipt.
CREATE UNIQUE INDEX "eta_receipts_sale_id_receipt_type_key" ON "eta_receipts"("sale_id", "receipt_type");
CREATE INDEX "eta_receipts_status_next_attempt_at_idx" ON "eta_receipts"("status", "next_attempt_at");
ALTER TABLE "eta_receipts"
  ADD CONSTRAINT "eta_receipts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  -- Checked at commit: a sale's receipt is written with the sale.
  ADD CONSTRAINT "eta_receipts_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "store_sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT "eta_receipts_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "restaurant_branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "products" ADD COLUMN "eta_item_code" VARCHAR(100);

-- ---------------------------------------------------------------------------
-- Privileges and tenant isolation
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON "store_customers" TO "ufuq_app";
GRANT SELECT, INSERT ON "store_customer_entries" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "store_promotions" TO "ufuq_app";
-- A promotion's products and branches are replaced when it is edited.
GRANT SELECT, INSERT, DELETE ON "store_promotion_products" TO "ufuq_app";
GRANT SELECT, INSERT, DELETE ON "store_promotion_branches" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "eta_settings" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE, DELETE ON "eta_pos" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "eta_receipts" TO "ufuq_app";

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['store_customers', 'store_customer_entries', 'store_promotions', 'store_promotion_products', 'store_promotion_branches', 'eta_settings', 'eta_pos', 'eta_receipts']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation" ON %I USING ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid) WITH CHECK ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END $$;

-- The e-receipt job: companies with receipts waiting to be sent, and nothing more.
CREATE OR REPLACE FUNCTION platform_eta_due_company_ids()
RETURNS TABLE (company_id UUID)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT DISTINCT r.company_id
  FROM public.eta_receipts r
  WHERE r.status IN ('queued', 'submitted') AND r.next_attempt_at <= now()
  LIMIT 1000;
$$;
REVOKE ALL ON FUNCTION platform_eta_due_company_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_eta_due_company_ids() TO "ufuq_app";
