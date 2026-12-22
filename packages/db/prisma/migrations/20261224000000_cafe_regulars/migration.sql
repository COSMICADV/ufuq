-- ===========================================================================
-- 1to1OS Business — the cafe, phase 3: regulars.
--
-- MIGRATION IMPLICATIONS — DOCUMENT 27 RULE 31
--   What data exists:   none is changed. Restaurant orders gain a customer
--                       (empty) and a reward (0). Four tables and three audit
--                       actions are added. A company without a stamp card
--                       works exactly as before.
--   In-flight records:  none. Orders made before this migration have no
--                       customer and earn no stamps.
--   Reversibility:      drop the four tables and the two columns (enum values
--                       stay).
--
--   - One customer list per company: the supermarket's customers
--     (store_customers, known by phone) are used by restaurants and cafes
--     too. A restaurant order may name one.
--   - The stamp card: one per company. A qualifying menu item earns a stamp
--     for each unit on a paid order with a customer; a full card gives one
--     qualifying item free (the order's reward, part of its discount).
--     Every stamp earned, used, given back on a cancelled order, or corrected
--     by the owner is an entry; the card keeps the running count.
-- ===========================================================================

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'loyalty.program_changed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'loyalty.stamps_adjusted';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'loyalty.reward_given';

ALTER TABLE "restaurant_orders"
  ADD COLUMN "customer_id" UUID REFERENCES "store_customers"("id") ON DELETE RESTRICT,
  ADD COLUMN "reward" DECIMAL(15, 2) NOT NULL DEFAULT 0 CHECK ("reward" >= 0);
CREATE INDEX "restaurant_orders_customer_id_idx" ON "restaurant_orders"("customer_id");

CREATE TABLE "loyalty_programs" (
  "id" UUID PRIMARY KEY,
  "company_id" UUID NOT NULL UNIQUE REFERENCES "companies"("id") ON DELETE CASCADE,
  "name" VARCHAR(80) NOT NULL,
  "stamps_needed" SMALLINT NOT NULL CHECK ("stamps_needed" BETWEEN 2 AND 50),
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

CREATE TABLE "loyalty_program_items" (
  "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "program_id" UUID NOT NULL REFERENCES "loyalty_programs"("id") ON DELETE CASCADE,
  "menu_item_id" UUID NOT NULL REFERENCES "menu_items"("id") ON DELETE CASCADE,
  PRIMARY KEY ("program_id", "menu_item_id")
);

CREATE TABLE "loyalty_cards" (
  "id" UUID PRIMARY KEY,
  "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "program_id" UUID NOT NULL REFERENCES "loyalty_programs"("id") ON DELETE CASCADE,
  "customer_id" UUID NOT NULL REFERENCES "store_customers"("id") ON DELETE CASCADE,
  "stamps" INTEGER NOT NULL DEFAULT 0 CHECK ("stamps" >= 0),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  UNIQUE ("program_id", "customer_id")
);

CREATE TABLE "loyalty_entries" (
  "id" UUID PRIMARY KEY,
  "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "card_id" UUID NOT NULL REFERENCES "loyalty_cards"("id") ON DELETE CASCADE,
  "order_id" UUID REFERENCES "restaurant_orders"("id") ON DELETE RESTRICT,
  "kind" VARCHAR(8) NOT NULL CHECK ("kind" IN ('earn', 'redeem', 'cancel', 'adjust')),
  "stamps" INTEGER NOT NULL CHECK ("stamps" <> 0),
  "note" VARCHAR(300),
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX "loyalty_entries_card_id_idx" ON "loyalty_entries"("card_id", "created_at");
-- An order earns, uses and gives back at most once each.
CREATE UNIQUE INDEX "loyalty_entries_order_kind_key"
  ON "loyalty_entries"("order_id", "kind") WHERE "order_id" IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON "loyalty_programs" TO "ufuq_app";
GRANT SELECT, INSERT, DELETE ON "loyalty_program_items" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "loyalty_cards" TO "ufuq_app";
GRANT SELECT, INSERT ON "loyalty_entries" TO "ufuq_app";

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['loyalty_programs', 'loyalty_program_items', 'loyalty_cards', 'loyalty_entries']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation" ON %I USING ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid) WITH CHECK ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END $$;
