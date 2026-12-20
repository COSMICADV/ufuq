-- ===========================================================================
-- 1to1OS — Test lab: companies the team uses to see the product as customers
-- do, and to switch between them without signing out.
--
-- MIGRATION IMPLICATIONS — DOCUMENT 27 RULE 31
--   What data exists:   none is changed. Companies gain a test-lab group
--                       (empty for every real company). One function and two
--                       audit actions are added.
--   In-flight records:  none.
--   Reversibility:      drop the function, the index and the column (enum
--                       values on existing types stay).
--
-- Only the platform owner (owner key) puts companies in a lab. A signed-in
-- person whose company is in a lab may switch to any active account of a
-- company in the same lab, and to nothing else: a real company has no group,
-- so it is never offered and never reachable.
-- ===========================================================================

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'test_lab.created';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'test_lab.switched';

ALTER TABLE "companies" ADD COLUMN "test_lab_group" UUID;
CREATE INDEX "companies_test_lab_group_idx" ON "companies"("test_lab_group");

-- Everyone in one lab, for the switcher: each lab company and its active
-- accounts, with the team role they hold there (restaurant, supermarket
-- or clinic). Called only after the
-- caller's own company has been read (inside its tenant) to be in this lab.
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
  staff_role TEXT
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
    COALESCE(rs.role::text, ms.clinical_role::text)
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
