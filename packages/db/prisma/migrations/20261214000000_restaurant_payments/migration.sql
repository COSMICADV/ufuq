-- ===========================================================================
-- 1to1OS Business — Restaurants & Cafés, phase R3: payment methods, taking
-- payment, cashier shifts, and the reasons for cancelling and refunding.
--
-- MIGRATION IMPLICATIONS — DOCUMENT 27 RULE 31
--   What data exists:   none is changed. Four tables, one column and six
--                       audit actions are added. Orders made before this
--                       migration have no payments: they read as unpaid.
--   In-flight records:  none.
--   Reversibility:      drop the tables and the column (enum values stay).
--
-- A cashier opens a shift at a branch with the cash in the drawer, takes
-- payments into it and closes it by counting the drawer. Every payment and
-- refund belongs to the shift of whoever took it, so a shift's expected
-- cash is its opening cash plus its cash payments less its cash refunds.
-- Payments are written once and never changed: a refund is its own row with
-- a negative amount. The company keeps its own list of payment methods
-- (each is cash, card or other) and of reasons for cancelling and refunding.
-- ===========================================================================

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'restaurant_shift.opened';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'restaurant_shift.closed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'restaurant_order.paid';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'restaurant_order.refunded';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'restaurant_payment_method.changed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'restaurant_reason.changed';

CREATE TYPE "restaurant_payment_kind" AS ENUM ('cash', 'card', 'other');
CREATE TYPE "restaurant_reason_kind" AS ENUM ('cancel', 'refund');
CREATE TYPE "restaurant_payment_type" AS ENUM ('payment', 'refund');

-- ---------------------------------------------------------------------------
-- Payment methods
-- ---------------------------------------------------------------------------
CREATE TABLE "restaurant_payment_methods" (
    "id"          UUID                       NOT NULL,
    "company_id"  UUID                       NOT NULL,
    "name"        VARCHAR(60)                NOT NULL,
    "kind"        "restaurant_payment_kind"  NOT NULL,
    "active"      BOOLEAN                    NOT NULL DEFAULT true,
    "sort_order"  SMALLINT                   NOT NULL DEFAULT 0,
    "created_at"  TIMESTAMPTZ(3)             NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "restaurant_payment_methods_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "restaurant_payment_methods_company_name_key"
  ON "restaurant_payment_methods"("company_id", lower("name"));
ALTER TABLE "restaurant_payment_methods"
  ADD CONSTRAINT "restaurant_payment_methods_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Reasons for cancelling and refunding
-- ---------------------------------------------------------------------------
CREATE TABLE "restaurant_reasons" (
    "id"          UUID                      NOT NULL,
    "company_id"  UUID                      NOT NULL,
    "kind"        "restaurant_reason_kind"  NOT NULL,
    "name"        VARCHAR(100)              NOT NULL,
    "active"      BOOLEAN                   NOT NULL DEFAULT true,
    "sort_order"  SMALLINT                  NOT NULL DEFAULT 0,
    "created_at"  TIMESTAMPTZ(3)            NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "restaurant_reasons_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "restaurant_reasons_company_kind_name_key"
  ON "restaurant_reasons"("company_id", "kind", lower("name"));
ALTER TABLE "restaurant_reasons"
  ADD CONSTRAINT "restaurant_reasons_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Cashier shifts
-- ---------------------------------------------------------------------------
CREATE TABLE "restaurant_shifts" (
    "id"             UUID            NOT NULL,
    "company_id"     UUID            NOT NULL,
    "branch_id"      UUID            NOT NULL,
    -- The user whose drawer this is.
    "user_id"        UUID            NOT NULL,
    "opened_at"      TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "opening_cash"   DECIMAL(15,2)   NOT NULL,
    "closed_at"      TIMESTAMPTZ(3),
    "closed_by"      UUID,
    -- At close: what the drawer should hold, and what was counted in it.
    "expected_cash"  DECIMAL(15,2),
    "counted_cash"   DECIMAL(15,2),
    "close_note"     VARCHAR(300),
    CONSTRAINT "restaurant_shifts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "restaurant_shifts_opening_cash_check" CHECK ("opening_cash" >= 0),
    CONSTRAINT "restaurant_shifts_counted_cash_check" CHECK ("counted_cash" IS NULL OR "counted_cash" >= 0),
    CONSTRAINT "restaurant_shifts_close_check" CHECK (
      ("closed_at" IS NULL AND "closed_by" IS NULL AND "expected_cash" IS NULL AND "counted_cash" IS NULL)
      OR ("closed_at" IS NOT NULL AND "closed_by" IS NOT NULL AND "expected_cash" IS NOT NULL AND "counted_cash" IS NOT NULL)
    )
);
-- One open shift per person.
CREATE UNIQUE INDEX "restaurant_shifts_one_open_key"
  ON "restaurant_shifts"("company_id", "user_id") WHERE "closed_at" IS NULL;
CREATE INDEX "restaurant_shifts_branch_id_opened_at_idx" ON "restaurant_shifts"("branch_id", "opened_at");
ALTER TABLE "restaurant_shifts"
  ADD CONSTRAINT "restaurant_shifts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "restaurant_shifts_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "restaurant_branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "restaurant_shifts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Payments and refunds
-- ---------------------------------------------------------------------------
CREATE TABLE "restaurant_order_payments" (
    "id"           UUID                       NOT NULL,
    "company_id"   UUID                       NOT NULL,
    "order_id"     UUID                       NOT NULL,
    "shift_id"     UUID                       NOT NULL,
    "method_id"    UUID                       NOT NULL,
    -- The method's kind when taken: a renamed method does not move cash.
    "method_kind"  "restaurant_payment_kind"  NOT NULL,
    "type"         "restaurant_payment_type"  NOT NULL,
    -- Positive for a payment, negative for a refund.
    "amount"       DECIMAL(15,2)              NOT NULL,
    "reason_id"    UUID,
    "reason"       VARCHAR(300),
    "client_key"   VARCHAR(64)                NOT NULL,
    "created_by"   UUID                       NOT NULL,
    "created_at"   TIMESTAMPTZ(3)             NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "restaurant_order_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "restaurant_order_payments_amount_check" CHECK (
      ("type" = 'payment' AND "amount" > 0) OR ("type" = 'refund' AND "amount" < 0)
    ),
    CONSTRAINT "restaurant_order_payments_reason_check" CHECK ("type" = 'payment' OR "reason" IS NOT NULL)
);
CREATE UNIQUE INDEX "restaurant_order_payments_company_client_key_key"
  ON "restaurant_order_payments"("company_id", "client_key");
CREATE INDEX "restaurant_order_payments_order_id_idx" ON "restaurant_order_payments"("order_id");
CREATE INDEX "restaurant_order_payments_shift_id_idx" ON "restaurant_order_payments"("shift_id");
ALTER TABLE "restaurant_order_payments"
  ADD CONSTRAINT "restaurant_order_payments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "restaurant_order_payments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "restaurant_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "restaurant_order_payments_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "restaurant_shifts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "restaurant_order_payments_method_id_fkey" FOREIGN KEY ("method_id") REFERENCES "restaurant_payment_methods"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "restaurant_order_payments_reason_id_fkey" FOREIGN KEY ("reason_id") REFERENCES "restaurant_reasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "restaurant_order_payments_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- When the payments first covered the total. A later refund does not clear it.
ALTER TABLE "restaurant_orders" ADD COLUMN "paid_at" TIMESTAMPTZ(3);

-- ---------------------------------------------------------------------------
-- Privileges and tenant isolation
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON "restaurant_payment_methods" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "restaurant_reasons" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "restaurant_shifts" TO "ufuq_app";
-- Money taken is never edited or deleted.
GRANT SELECT, INSERT ON "restaurant_order_payments" TO "ufuq_app";

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['restaurant_payment_methods', 'restaurant_reasons', 'restaurant_shifts', 'restaurant_order_payments']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation" ON %I USING ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid) WITH CHECK ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END $$;
