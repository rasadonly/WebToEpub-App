-- Royal Road temp-account session cookie, encrypted at rest.
-- Prepared 1 Jan 2027, NOT applied without explicit approval.
-- Security: RLS enabled with NO policies and NO anon/authenticated
-- grants, so only service_role (server env only) can touch the row.
-- The cookie itself is AES-256-GCM ciphertext; the encryption key
-- lives only in server env (RR_COOKIE_ENCRYPTION_KEY), never in DB.
create table if not exists public.royalroad_cookie_store (
  id text primary key,
  cookie_ciphertext text,
  cookie_iv text,
  cookie_auth_tag text,
  expires_at timestamptz,
  updated_at timestamptz not null default now(),
  refresh_lock_until timestamptz,
  refresh_lock_owner text
);

alter table public.royalroad_cookie_store enable row level security;

revoke all on public.royalroad_cookie_store from anon, authenticated;
grant all on public.royalroad_cookie_store to service_role;
-- Deliberately no RLS policies: anon/authenticated get nothing even
-- if a grant is added later by mistake.
