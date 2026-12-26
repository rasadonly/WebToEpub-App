-- Visitors could write any row in site_health and mark working sites as down
-- for everyone. Browsers now only read it; service_role keeps full access.
DROP POLICY IF EXISTS "Anyone can insert site health" ON public.site_health;
DROP POLICY IF EXISTS "Anyone can update site health" ON public.site_health;
REVOKE INSERT, UPDATE ON public.site_health FROM anon, authenticated;
