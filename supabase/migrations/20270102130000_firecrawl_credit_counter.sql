-- Shared Firecrawl monthly credit counter (2 Jan 2027).
-- Prepared locally, NOT applied without explicit approval.
--
-- Why: the cap counter lived only in a JSON file on each backend, so
-- restarts/deploy wiped it and Heroku + Northflank each spent against
-- their own copy of the cap. One row per month here makes the cap
-- global and restart-proof; the server still keeps its local file as
-- a fallback when Supabase is unconfigured/unreachable.
--
-- Security: RLS enabled with NO policies and NO anon/authenticated
-- grants, so only service_role (server env only) can touch the rows.
-- The increment function is SECURITY DEFINER with a pinned
-- search_path, and EXECUTE is revoked from public/anon/authenticated
-- and granted only to service_role, so the RPC cannot be called with
-- the anon key to inflate (or probe) the counter.
create table if not exists public.firecrawl_credit_counter (
  month text primary key,
  credits integer not null default 0,
  by_host jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.firecrawl_credit_counter enable row level security;

revoke all on public.firecrawl_credit_counter from anon, authenticated;
grant all on public.firecrawl_credit_counter to service_role;
-- Deliberately no RLS policies: anon/authenticated get nothing even
-- if a grant is added later by mistake.

-- Atomic increment: concurrent charges from both backends serialise
-- on the month row instead of racing a read-modify-write. Returns
-- the new shared total so the caller can adopt it when it is higher
-- than its local count. by_host tracks credits per host only
-- ({ "host": { "credits": n } }); session/fetch counts stay in the
-- server's local metering file.
create or replace function public.firecrawl_charge(p_month text, p_credits integer, p_host text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_host text := coalesce(nullif(regexp_replace(lower(trim(p_host)), '^www\.', ''), ''), 'unknown');
  v_total integer;
begin
  if p_month !~ '^\d{4}-\d{2}$' or p_credits is null or p_credits <= 0 then
    raise exception 'invalid firecrawl charge';
  end if;
  insert into public.firecrawl_credit_counter as c (month, credits, by_host, updated_at)
  values (
    p_month,
    p_credits,
    jsonb_build_object(v_host, jsonb_build_object('credits', p_credits)),
    now()
  )
  on conflict (month) do update set
    credits = c.credits + excluded.credits,
    -- Merge the host entry wholesale (jsonb_set would not create a
    -- missing intermediate host key); credits is its only field.
    by_host = c.by_host || jsonb_build_object(
      v_host,
      jsonb_build_object('credits', coalesce((c.by_host #>> array[v_host, 'credits'])::integer, 0) + p_credits)
    ),
    updated_at = now()
  returning credits into v_total;
  return v_total;
end;
$$;

revoke execute on function public.firecrawl_charge(text, integer, text) from public, anon, authenticated;
grant execute on function public.firecrawl_charge(text, integer, text) to service_role;
