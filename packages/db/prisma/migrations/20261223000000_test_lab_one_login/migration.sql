-- ===========================================================================
-- Test lab: one login, and every kind of business kept in the lab.
--
-- 1. companies.test_lab_kind: which kind of business a lab company stands
--    for ('supermarket', 'food', 'cafe', ..., 'personal'). Null for every
--    real company. Back-filled from the lab names. One company per kind per
--    lab (partial unique index), so two requests that add a missing kind at
--    the same time cannot both succeed.
-- 2. platform_test_lab_people also returns test_lab_kind (return type
--    changes, so the function is dropped and created again, same grants).
-- 3. auth_lookup_login lists candidates oldest first. An email is unique per
--    company, not across companies: the lab's owner accounts share one
--    email and one password, and sign-in now lands on the oldest of them
--    (the supermarket) every time instead of an unspecified one. Real
--    accounts with one email in one company see no difference.
--
-- Additive; no data is removed. Rolling back the code leaves an unused
-- column and an ordered lookup, both harmless.
-- ===========================================================================

ALTER TABLE "companies" ADD COLUMN "test_lab_kind" VARCHAR(20);

UPDATE "companies" SET "test_lab_kind" = CASE "name"
    WHEN 'Test lab · Supermarket' THEN 'supermarket'
    WHEN 'Test lab · Restaurant' THEN 'food'
    WHEN 'Test lab · Cafe' THEN 'cafe'
    WHEN 'Test lab · Clinic' THEN 'medical'
    WHEN 'Test lab · Retail shop' THEN 'retail'
    WHEN 'Test lab · Clothing store' THEN 'clothing'
    WHEN 'Test lab · Perfume store' THEN 'perfume'
    WHEN 'Test lab · Gym' THEN 'fitness'
    WHEN 'Test lab · Beauty salon' THEN 'beauty'
    WHEN 'Test lab · Other business' THEN 'other'
    WHEN 'Test lab · Personal' THEN 'personal'
  END
WHERE "test_lab_group" IS NOT NULL;

CREATE UNIQUE INDEX "companies_test_lab_kind_key"
  ON "companies" ("test_lab_group", "test_lab_kind")
  WHERE "test_lab_group" IS NOT NULL AND "test_lab_kind" IS NOT NULL AND "deleted_at" IS NULL;

DROP FUNCTION IF EXISTS platform_test_lab_people(UUID);
CREATE FUNCTION platform_test_lab_people(p_group UUID)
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
    COALESCE(rs.role::text, ms.clinical_role::text),
    c.test_lab_kind,
    (c.created_by = u.id)
  FROM public.companies c
  JOIN public.users u ON u.company_id = c.id
  JOIN public.roles r ON r.id = u.role_id
  LEFT JOIN public.employees e ON e.user_id = u.id AND e.company_id = c.id
  LEFT JOIN public.restaurant_staff rs ON rs.employee_id = e.id AND rs.company_id = c.id AND rs.active
  LEFT JOIN public.medical_staff ms ON ms.employee_id = e.id AND ms.company_id = c.id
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

CREATE OR REPLACE FUNCTION auth_lookup_login(p_email TEXT)
RETURNS TABLE (
  id UUID,
  company_id UUID,
  email VARCHAR(255),
  password_hash VARCHAR(255),
  role_id UUID,
  status public.user_status,
  failed_login_count SMALLINT,
  last_failed_login_at TIMESTAMPTZ,
  locked_until TIMESTAMPTZ,
  company_status public.company_status
)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT u.id, u.company_id, u.email, u.password_hash, u.role_id, u.status,
         u.failed_login_count, u.last_failed_login_at, u.locked_until, c.status AS company_status
  FROM public.users u
  JOIN public.companies c ON c.id = u.company_id
  WHERE u.email = p_email AND u.deleted_at IS NULL AND NOT u.is_system
  ORDER BY u.created_at, u.id;
$$;
