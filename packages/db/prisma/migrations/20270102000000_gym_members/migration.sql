-- ===========================================================================
-- 1to1OS Business — gyms, phase 2: members with their own accounts, and one
-- QR to scan at the door for members and staff.
--
-- MIGRATION IMPLICATIONS — DOCUMENT 27 RULE 31
--   What data exists:   none is changed. Three new tables, empty; two lookup
--                       functions; two audit actions.
--   In-flight records:  none.
--   Reversibility:      drop the three tables and the two functions (the enum
--                       values stay).
--
--   - A member's account is any 1to1OS login (usually a free Personal one).
--     The front desk sends an invite link; the member opens it signed in, and
--     the gym's member record is linked to that login (gym_member_links).
--   - The invite's token is stored only as its SHA-256; it works once, for
--     seven days.
--   - A badge (gym_badges) is what the door scans: a member's (through their
--     link) or a staff member's. Its secret signs a code of digits that changes
--     every 30 seconds, so a screenshot shared with someone else soon stops working.
--   - gym_links_for_user / gym_invite_lookup let a member's own login find
--     their gyms and an invite without the gym's session (SECURITY DEFINER,
--     as online_shop_lookup).
-- ===========================================================================

ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'gym.member_linked';
ALTER TYPE "audit_action" ADD VALUE IF NOT EXISTS 'gym.member_invited';

CREATE TABLE "gym_member_invites" (
  "id" UUID PRIMARY KEY,
  "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "customer_id" UUID NOT NULL REFERENCES "store_customers"("id") ON DELETE CASCADE,
  "token_hash" CHAR(64) NOT NULL UNIQUE,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "used_at" TIMESTAMPTZ(3),
  "created_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX "gym_member_invites_customer_idx" ON "gym_member_invites" ("customer_id");

CREATE TABLE "gym_member_links" (
  "id" UUID PRIMARY KEY,
  "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "customer_id" UUID NOT NULL UNIQUE REFERENCES "store_customers"("id") ON DELETE CASCADE,
  "user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "linked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  -- One login is one member of a gym.
  CONSTRAINT "gym_member_links_company_user_key" UNIQUE ("company_id", "user_id")
);
CREATE INDEX "gym_member_links_user_idx" ON "gym_member_links" ("user_id");

CREATE TABLE "gym_badges" (
  "id" UUID PRIMARY KEY,
  "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "kind" VARCHAR(10) NOT NULL CHECK ("kind" IN ('member', 'staff')),
  -- The badge's number in the code: digits only, because a scanner types
  -- what it reads as keystrokes, and on an Arabic keyboard letters change.
  "number" INTEGER NOT NULL CHECK ("number" BETWEEN 1 AND 999999),
  "customer_id" UUID UNIQUE REFERENCES "store_customers"("id") ON DELETE CASCADE,
  "employee_id" UUID UNIQUE REFERENCES "employees"("id") ON DELETE CASCADE,
  "secret" CHAR(64) NOT NULL,
  "last_scan_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CHECK (("kind" = 'member') = ("customer_id" IS NOT NULL)),
  CHECK (("kind" = 'staff') = ("employee_id" IS NOT NULL))
);
CREATE UNIQUE INDEX "gym_badges_company_number_key" ON "gym_badges" ("company_id", "number");

GRANT SELECT, INSERT, UPDATE ON "gym_member_invites" TO "ufuq_app";
GRANT SELECT, INSERT, DELETE ON "gym_member_links" TO "ufuq_app";
GRANT SELECT, INSERT, UPDATE ON "gym_badges" TO "ufuq_app";

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['gym_member_invites', 'gym_member_links', 'gym_badges']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation" ON %I USING ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid) WITH CHECK ("company_id" = NULLIF(current_setting(''app.company_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END $$;

-- The gyms a login is a member of (active gym companies only).
CREATE OR REPLACE FUNCTION gym_links_for_user(p_user UUID)
RETURNS TABLE (company_id UUID, customer_id UUID, gym_name TEXT)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT l.company_id, l.customer_id, c.name::text
  FROM public.gym_member_links l
  JOIN public.companies c ON c.id = l.company_id
  WHERE l.user_id = p_user AND c.status::text = 'active' AND c.deleted_at IS NULL
    AND c.business_activity = 'fitness'
  ORDER BY c.name;
$$;
REVOKE ALL ON FUNCTION gym_links_for_user(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION gym_links_for_user(UUID) TO "ufuq_app";

-- Which gym an invite token (its SHA-256) belongs to.
CREATE OR REPLACE FUNCTION gym_invite_lookup(p_hash TEXT)
RETURNS TABLE (company_id UUID, gym_name TEXT)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT i.company_id, c.name::text
  FROM public.gym_member_invites i
  JOIN public.companies c ON c.id = i.company_id
  WHERE i.token_hash = p_hash AND c.status::text = 'active' AND c.deleted_at IS NULL;
$$;
REVOKE ALL ON FUNCTION gym_invite_lookup(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION gym_invite_lookup(TEXT) TO "ufuq_app";
