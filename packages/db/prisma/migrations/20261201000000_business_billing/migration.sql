-- ===========================================================================
-- 1to1OS Business — subscriptions and their payments (Paymob).
--
-- MIGRATION IMPLICATIONS — DOCUMENT 27 RULE 31
--   What data exists:   none is changed. Three tables, one platform function
--                       and four audit actions.
--   In-flight records:  existing companies have no subscription row, which
--                       means "not billed yet": nothing is locked until the
--                       platform owner assigns them a plan.
--   Reversibility:      drop the tables and function (enum values stay).
--
-- Plans are platform-wide (the owner sets names and prices). A plan is priced
-- either per active user per month (like Odoo) or as one flat amount; the
-- yearly price is stated per month and paid twelve months at a time. A free
-- plan (price 0) is never billed and never locked.
-- A company's subscription holds its plan, the end of the paid period and of
-- any trial; its state (trialing / active / past_due / locked) is computed
-- from those dates and the grace days, so no job has to flip it on time.
-- A payment row is created before the customer is sent to Paymob and becomes
-- "paid" only when Paymob's signed callback confirms it.
-- ===========================================================================

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'subscription.changed';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'subscription.payment_started';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'subscription.payment_paid';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'subscription.payment_failed';

CREATE TABLE "subscription_plans" (
    "id"             UUID           NOT NULL,
    "name_ar"        VARCHAR(80)    NOT NULL,
    "name_en"        VARCHAR(80)    NOT NULL,
    "description_ar" VARCHAR(500),
    "description_en" VARCHAR(500),
    "pricing"        VARCHAR(10)    NOT NULL DEFAULT 'per_user',
    "monthly_price"  NUMERIC(12, 2) NOT NULL,
    "yearly_price"   NUMERIC(12, 2),
    "currency"       CHAR(3)        NOT NULL DEFAULT 'EGP',
    "max_users"      INTEGER,
    "trial_days"     INTEGER        NOT NULL DEFAULT 0,
    "is_default"     BOOLEAN        NOT NULL DEFAULT false,
    "active"         BOOLEAN        NOT NULL DEFAULT true,
    "sort_order"     INTEGER        NOT NULL DEFAULT 0,
    "features"       VARCHAR(20)[]  NOT NULL DEFAULT ARRAY['hr']::VARCHAR(20)[],
    "created_at"     TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"     TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "subscription_plans_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "subscription_plans_pricing_check" CHECK ("pricing" IN ('per_user', 'flat')),
    CONSTRAINT "subscription_plans_prices_check" CHECK ("monthly_price" >= 0 AND ("yearly_price" IS NULL OR "yearly_price" >= 0)),
    CONSTRAINT "subscription_plans_limits_check" CHECK ("trial_days" BETWEEN 0 AND 365 AND ("max_users" IS NULL OR "max_users" > 0)),
    CONSTRAINT "subscription_plans_features_check" CHECK ("features" <@ ARRAY['hr', 'industry']::VARCHAR(20)[])
);
-- At most one plan is given to newly approved companies.
CREATE UNIQUE INDEX "subscription_plans_one_default" ON "subscription_plans"("is_default") WHERE "is_default";

CREATE TABLE "company_subscriptions" (
    "company_id"         UUID           NOT NULL,
    "plan_id"            UUID           NOT NULL,
    "period"             VARCHAR(10)    NOT NULL DEFAULT 'monthly',
    "trial_ends_at"      TIMESTAMPTZ(3),
    "paid_until"         TIMESTAMPTZ(3),
    "grace_days"         INTEGER        NOT NULL DEFAULT 7,
    "reminded_for"       TIMESTAMPTZ(3),
    "reminded_due_for"   TIMESTAMPTZ(3),
    "created_at"         TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"         TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "company_subscriptions_pkey" PRIMARY KEY ("company_id"),
    CONSTRAINT "company_subscriptions_period_check" CHECK ("period" IN ('monthly', 'yearly')),
    CONSTRAINT "company_subscriptions_grace_check" CHECK ("grace_days" BETWEEN 0 AND 60)
);

CREATE TABLE "subscription_payments" (
    "id"                    UUID           NOT NULL,
    "company_id"            UUID           NOT NULL,
    "plan_id"               UUID           NOT NULL,
    "period"                VARCHAR(10)    NOT NULL,
    "users"                 INTEGER        NOT NULL,
    "amount"                NUMERIC(12, 2) NOT NULL,
    "currency"              CHAR(3)        NOT NULL,
    "status"                VARCHAR(10)    NOT NULL DEFAULT 'pending',
    "method"                VARCHAR(10)    NOT NULL,
    "paymob_intention_id"   VARCHAR(100),
    "paymob_order_id"       BIGINT,
    "paymob_transaction_id" BIGINT,
    "xpay_session_id"       VARCHAR(100),
    "xpay_payment_intent_id" VARCHAR(100),
    "card_brand"            VARCHAR(30),
    "card_last4"            VARCHAR(4),
    "period_start"          TIMESTAMPTZ(3),
    "period_end"            TIMESTAMPTZ(3),
    "invoice_number"        VARCHAR(20),
    "note"                  VARCHAR(300),
    "paid_at"               TIMESTAMPTZ(3),
    "created_by"            UUID,
    "created_at"            TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"            TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "subscription_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "subscription_payments_status_check" CHECK ("status" IN ('pending', 'paid', 'failed', 'canceled')),
    CONSTRAINT "subscription_payments_method_check" CHECK ("method" IN ('paymob', 'xpay', 'manual')),
    CONSTRAINT "subscription_payments_period_check" CHECK ("period" IN ('monthly', 'yearly')),
    CONSTRAINT "subscription_payments_amount_check" CHECK ("amount" >= 0 AND "users" > 0)
);
CREATE INDEX "subscription_payments_company_id_idx" ON "subscription_payments"("company_id", "created_at");
CREATE UNIQUE INDEX "subscription_payments_transaction_key" ON "subscription_payments"("paymob_transaction_id");
CREATE UNIQUE INDEX "subscription_payments_xpay_session_key" ON "subscription_payments"("xpay_session_id");
CREATE UNIQUE INDEX "subscription_payments_invoice_key" ON "subscription_payments"("invoice_number");

ALTER TABLE "company_subscriptions"
  ADD CONSTRAINT "company_subscriptions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "company_subscriptions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "subscription_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "subscription_payments"
  ADD CONSTRAINT "subscription_payments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "subscription_payments_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "subscription_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "subscription_payments_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The three starting plans (EGP, per active user per month; the owner can edit
-- every figure from the owner page). Features: "hr" is the HR suite,
-- "industry" adds the activity modules (clinics, warehouses and inventory,
-- QR Studio). New companies approved after this get the default plan's trial.
INSERT INTO "subscription_plans"
  ("id", "name_ar", "name_en", "description_ar", "description_en", "pricing", "monthly_price", "yearly_price", "max_users", "trial_days", "is_default", "sort_order", "features")
VALUES
  ('01940000-0000-7000-8000-000000000001', 'مجانية', 'Free',
   'الموارد البشرية الأساسية لحد 3 مستخدمين.', 'Core HR for up to 3 users.',
   'per_user', 0, 0, 3, 0, false, 1, ARRAY['hr']::VARCHAR(20)[]),
  ('01940000-0000-7000-8000-000000000002', 'أساسية', 'Standard',
   'الموارد البشرية كاملة: الموظفين والحضور والإجازات والمرتبات والمهام والتقارير.', 'The full HR suite: employees, attendance, leave, payroll, tasks and reports.',
   'per_user', 399, 299, NULL, 0, false, 2, ARRAY['hr']::VARCHAR(20)[]),
  ('01940000-0000-7000-8000-000000000003', 'متقدمة', 'Advanced',
   'كل الأساسية، ومعاها موديولات النشاط: العيادات والمخازن وQR Studio.', 'Everything in Standard plus the activity modules: clinics, warehouses and QR Studio.',
   'per_user', 749, 599, NULL, 14, true, 3, ARRAY['hr', 'industry']::VARCHAR(20)[]);

-- Plans are platform data read by everyone; only the owner's endpoints write them.
GRANT SELECT, INSERT, UPDATE ON "subscription_plans" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "company_subscriptions", "subscription_payments" TO "ufuq_app";

ALTER TABLE "company_subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "company_subscriptions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "company_subscriptions"
  USING ("company_id" = NULLIF(current_setting('app.company_id', true), '')::uuid)
  WITH CHECK ("company_id" = NULLIF(current_setting('app.company_id', true), '')::uuid);
ALTER TABLE "subscription_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "subscription_payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "subscription_payments"
  USING ("company_id" = NULLIF(current_setting('app.company_id', true), '')::uuid)
  WITH CHECK ("company_id" = NULLIF(current_setting('app.company_id', true), '')::uuid);

-- The owner's billing list across companies (the owner key guards its caller).
CREATE FUNCTION platform_list_subscriptions()
RETURNS TABLE (
  company_id UUID,
  company_name VARCHAR(200),
  business_activity VARCHAR(20),
  company_status TEXT,
  plan_id UUID,
  period VARCHAR(10),
  trial_ends_at TIMESTAMPTZ,
  paid_until TIMESTAMPTZ,
  grace_days INTEGER,
  active_users BIGINT,
  last_paid_at TIMESTAMPTZ,
  admin_email VARCHAR(255),
  subscribed_at TIMESTAMPTZ
)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT
    c.id,
    c.name,
    c.business_activity,
    c.status::text,
    s.plan_id,
    s.period,
    s.trial_ends_at,
    s.paid_until,
    s.grace_days,
    (SELECT count(*) FROM public.users u WHERE u.company_id = c.id AND u.status::text = 'active'),
    (SELECT max(p.paid_at) FROM public.subscription_payments p WHERE p.company_id = c.id AND p.status = 'paid'),
    (SELECT u.email FROM public.users u WHERE u.id = c.created_by),
    s.created_at
  FROM public.companies c
  LEFT JOIN public.company_subscriptions s ON s.company_id = c.id
  WHERE c.deleted_at IS NULL
    AND c.kind::text = 'business'
    AND c.status::text = 'active'
  ORDER BY c.created_at DESC
  LIMIT 1000;
$$;

REVOKE ALL ON FUNCTION platform_list_subscriptions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_list_subscriptions() TO "ufuq_app";

-- Paymob's callback carries the payment id (our special_reference) and no
-- tenant; this finds the one company it belongs to, and nothing else.
CREATE FUNCTION platform_subscription_payment_company(p_payment_id UUID)
RETURNS UUID
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT company_id FROM public.subscription_payments WHERE id = p_payment_id;
$$;

REVOKE ALL ON FUNCTION platform_subscription_payment_company(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_subscription_payment_company(UUID) TO "ufuq_app";
