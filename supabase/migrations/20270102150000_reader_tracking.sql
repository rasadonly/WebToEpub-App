-- Live-reader tracking (2 Jan 2027).
-- Prepared locally, NOT applied without explicit approval.
--
-- Why: count unique live readers toward the owner's 200-unique goal
-- (ads in the reader get considered at 200). One row per
-- (visitor hash, source host): the server hashes the browser's random
-- visitor id with SHA-256 before it reaches here, so no raw id, URL,
-- title, chapter, or content is ever stored — host + counts only.
-- Global across Heroku + Northflank and restart-proof, unlike the
-- process-lifetime telemetry counters.
--
-- Security: RLS enabled with NO policies and NO anon/authenticated
-- grants; only service_role (server env only) can touch the rows.
-- Both functions are SECURITY DEFINER with a pinned search_path, and
-- EXECUTE is revoked from public/anon/authenticated and granted only
-- to service_role, so the RPCs cannot be called with the anon key to
-- inflate (or probe) the counts.
create table if not exists public.reader_visitor_hosts (
  visitor_hash text not null,
  host text not null,
  opens integer not null default 0,
  chapters integer not null default 0,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  primary key (visitor_hash, host)
);

alter table public.reader_visitor_hosts enable row level security;

revoke all on public.reader_visitor_hosts from anon, authenticated;
grant all on public.reader_visitor_hosts to service_role;
-- Deliberately no RLS policies: anon/authenticated get nothing even
-- if a grant is added later by mistake.

-- Atomic upsert: concurrent events from both backends serialise on
-- the (visitor, host) row instead of racing a read-modify-write.
create or replace function public.record_reader_event(p_visitor_hash text, p_event text, p_host text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_host text := coalesce(nullif(regexp_replace(lower(trim(p_host)), '^www\.', ''), ''), '');
begin
  if p_visitor_hash !~ '^[a-f0-9]{64}$'
     or p_event not in ('open', 'chapter')
     or v_host = '' or v_host ~ '[/:?#@\s]' then
    raise exception 'invalid reader event';
  end if;
  insert into public.reader_visitor_hosts as r (visitor_hash, host, opens, chapters)
  values (
    p_visitor_hash,
    v_host,
    case when p_event = 'open' then 1 else 0 end,
    case when p_event = 'chapter' then 1 else 0 end
  )
  on conflict (visitor_hash, host) do update set
    opens = r.opens + excluded.opens,
    chapters = r.chapters + excluded.chapters,
    last_seen = now();
end;
$$;

revoke execute on function public.record_reader_event(text, text, text) from public, anon, authenticated;
grant execute on function public.record_reader_event(text, text, text) to service_role;

-- One aggregate read for the Admin Panel: unique readers (distinct
-- hashes across all hosts), total opens/chapters, top 20 hosts.
create or replace function public.reader_tracking_summary()
returns jsonb
language sql
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'unique_readers', (select count(distinct visitor_hash) from public.reader_visitor_hosts),
    'opens', coalesce((select sum(opens) from public.reader_visitor_hosts), 0),
    'chapters', coalesce((select sum(chapters) from public.reader_visitor_hosts), 0),
    'by_host', coalesce((
      select jsonb_agg(h order by h.unique_readers desc, h.chapters desc)
      from (
        select host,
               count(distinct visitor_hash) as unique_readers,
               sum(opens) as opens,
               sum(chapters) as chapters
        from public.reader_visitor_hosts
        group by host
        order by count(distinct visitor_hash) desc, sum(chapters) desc
        limit 20
      ) h
    ), '[]'::jsonb)
  );
$$;

revoke execute on function public.reader_tracking_summary() from public, anon, authenticated;
grant execute on function public.reader_tracking_summary() to service_role;
