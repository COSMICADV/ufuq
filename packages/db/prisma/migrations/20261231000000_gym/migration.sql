-- ===========================================================================
-- 1to1OS Business — fitness centers (gyms): memberships, check-ins and class
-- bookings.
--
-- MIGRATION IMPLICATIONS — DOCUMENT 27 RULE 31
--   What data exists:   none is changed. Six new tables, empty; three audit
--                       actions.
--   In-flight records:  none.
--   Reversibility:      drop the six tables (the enum values stay) and put
--                       back the test lab's people function without gym_staff.
--
--   - Members are the company's one customer list (store_customers), found
--     by phone, as in the cafe and the shops.
--   - A plan is a period ("1 month": 30 days) or a pack of visits ("12
--     visits", valid for some days). Selling one makes a membership with its
--     dates, visits and price copied, so changing the plan later changes
--     nothing already sold.
--   - A check-in uses a visit of a visits pack; a period membership counts
--     check-ins without limit. One check-in per member per day per pack.
--   - Classes repeat weekly (a weekday and a start time); a booking is for one
--     class on one date, up to its capacity, for a member whose membership
--     covers that date.
--   - The front desk (reception) and coaches are gym staff (gym_staff).
-- ===========================================================================

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'gym.membership_sold';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'gym.membership_cancelled';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'gym.settings_changed';

CREATE TABLE "gym_staff" (
  "employee_id" UUID PRIMARY KEY REFERENCES "employees"("id") ON DELETE CASCADE,
  "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "role" VARCHAR(20) NOT NULL CHECK ("role" IN ('reception', 'coach')),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX "gym_staff_company_id_idx" ON "gym_staff" ("company_id");

CREATE TABLE "gym_plans" (
  "id" UUID PRIMARY KEY,
  "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "name" VARCHAR(80) NOT NULL,
  "kind" VARCHAR(10) NOT NULL CHECK ("kind" IN ('period', 'visits')),
  "days" INTEGER NOT NULL CHECK ("days" BETWEEN 1 AND 1100),
  "visits" INTEGER CHECK ("visits" BETWEEN 1 AND 1000),
  "price" DECIMAL(15, 2) NOT NULL CHECK ("price" >= 0),
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CHECK (("kind" = 'visits') = ("visits" IS NOT NULL))
);
CREATE INDEX "gym_plans_company_id_idx" ON "gym_plans" ("company_id");

CREATE TABLE "gym_memberships" (
  "id" UUID PRIMARY KEY,
  "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "customer_id" UUID NOT NULL REFERENCES "store_customers"("id") ON DELETE RESTRICT,
  "plan_id" UUID NOT NULL REFERENCES "gym_plans"("id") ON DELETE RESTRICT,
  "plan_name" VARCHAR(80) NOT NULL,
  "kind" VARCHAR(10) NOT NULL CHECK ("kind" IN ('period', 'visits')),
  "starts_on" DATE NOT NULL,
  "ends_on" DATE NOT NULL,
  "visits" INTEGER,
  "visits_used" INTEGER NOT NULL DEFAULT 0,
  "price" DECIMAL(15, 2) NOT NULL CHECK ("price" >= 0),
  "paid_by" VARCHAR(10) NOT NULL CHECK ("paid_by" IN ('cash', 'card')),
  "status" VARCHAR(10) NOT NULL DEFAULT 'active' CHECK ("status" IN ('active', 'cancelled')),
  "cancel_reason" VARCHAR(300),
  "cancelled_at" TIMESTAMPTZ(3),
  "client_key" VARCHAR(64) NOT NULL,
  "created_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CHECK ("ends_on" >= "starts_on"),
  CHECK ("visits" IS NULL OR "visits_used" <= "visits")
);
CREATE UNIQUE INDEX "gym_memberships_client_key_key" ON "gym_memberships" ("company_id", "client_key");
CREATE INDEX "gym_memberships_customer_idx" ON "gym_memberships" ("customer_id", "ends_on");
CREATE INDEX "gym_memberships_company_created_idx" ON "gym_memberships" ("company_id", "created_at");

CREATE TABLE "gym_checkins" (
  "id" UUID PRIMARY KEY,
  "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "customer_id" UUID NOT NULL REFERENCES "store_customers"("id") ON DELETE RESTRICT,
  "membership_id" UUID NOT NULL REFERENCES "gym_memberships"("id") ON DELETE RESTRICT,
  "on_date" DATE NOT NULL,
  "checked_in_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "created_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT
);
-- One check-in per member per day per membership: a second scan is the same visit.
CREATE UNIQUE INDEX "gym_checkins_day_key" ON "gym_checkins" ("membership_id", "on_date");
CREATE INDEX "gym_checkins_company_day_idx" ON "gym_checkins" ("company_id", "on_date");
CREATE INDEX "gym_checkins_customer_idx" ON "gym_checkins" ("customer_id", "checked_in_at");

CREATE TABLE "gym_classes" (
  "id" UUID PRIMARY KEY,
  "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "name" VARCHAR(80) NOT NULL,
  "coach_id" UUID REFERENCES "employees"("id") ON DELETE SET NULL,
  "weekday" SMALLINT NOT NULL CHECK ("weekday" BETWEEN 0 AND 6),
  "starts_at" VARCHAR(5) NOT NULL CHECK ("starts_at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  "minutes" INTEGER NOT NULL CHECK ("minutes" BETWEEN 10 AND 300),
  "capacity" INTEGER NOT NULL CHECK ("capacity" BETWEEN 1 AND 500),
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX "gym_classes_company_id_idx" ON "gym_classes" ("company_id");

CREATE TABLE "gym_bookings" (
  "id" UUID PRIMARY KEY,
  "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "class_id" UUID NOT NULL REFERENCES "gym_classes"("id") ON DELETE RESTRICT,
  "on_date" DATE NOT NULL,
  "customer_id" UUID NOT NULL REFERENCES "store_customers"("id") ON DELETE RESTRICT,
  "status" VARCHAR(10) NOT NULL DEFAULT 'booked' CHECK ("status" IN ('booked', 'attended', 'cancelled')),
  "created_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX "gym_bookings_member_key" ON "gym_bookings" ("class_id", "on_date", "customer_id");
CREATE INDEX "gym_bookings_class_day_idx" ON "gym_bookings" ("class_id", "on_date");
CREATE INDEX "gym_bookings_customer_idx" ON "gym_bookings" ("customer_id", "on_date");

GRANT SELECT, INSERT, UPDATE, DELETE ON "gym_staff" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "gym_plans" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "gym_memberships" TO "ufuq_app";
GRANT SELECT, INSERT ON "gym_checkins" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "gym_classes" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "gym_bookings" TO "ufuq_app";

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['gym_staff', 'gym_plans', 'gym_memberships', 'gym_checkins', 'gym_classes', 'gym_bookings']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation" ON %I USING ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid) WITH CHECK ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END $$;

-- The test lab names a gym's front desk and coaches like any other team role
-- (same return type: the function is replaced in place, same grants).
CREATE OR REPLACE FUNCTION platform_test_lab_people(p_group UUID)
RETURNS TABLE (
  company_id UUID,
  company_name VARCHAR(200),
  company_kind TEXT,
  business_activity VARCHAR(20),
  user_id UUID,
  email VARCHAR(255),
  display_name TEXT,
  role_key TEXT,
  staff_role TEXT,
  test_lab_kind VARCHAR(20),
  company_owner BOOLEAN
)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT
    c.id,
    c.name,
    c.kind::text,
    c.business_activity,
    u.id,
    u.email,
    COALESCE(NULLIF(trim(COALESCE(e.first_name, '') || ' ' || COALESCE(e.last_name, '')), ''), u.display_name::text, u.email::text),
    r.key::text,
    COALESCE(rs.role::text, ms.clinical_role::text, gs.role::text),
    c.test_lab_kind,
    (c.created_by = u.id)
  FROM public.companies c
  JOIN public.users u ON u.company_id = c.id
  JOIN public.roles r ON r.id = u.role_id
  LEFT JOIN public.employees e ON e.user_id = u.id AND e.company_id = c.id
  LEFT JOIN public.restaurant_staff rs ON rs.employee_id = e.id AND rs.company_id = c.id AND rs.active
  LEFT JOIN public.medical_staff ms ON ms.employee_id = e.id AND ms.company_id = c.id
  LEFT JOIN public.gym_staff gs ON gs.employee_id = e.id AND gs.company_id = c.id
  WHERE p_group IS NOT NULL
    AND c.test_lab_group = p_group
    AND c.deleted_at IS NULL
    AND c.status::text = 'active'
    AND u.status::text = 'active'
    AND u.deleted_at IS NULL
  ORDER BY c.created_at, (r.key = 'admin') DESC, u.created_at
  LIMIT 500;
$$;
REVOKE ALL ON FUNCTION platform_test_lab_people(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_test_lab_people(UUID) TO "ufuq_app";
