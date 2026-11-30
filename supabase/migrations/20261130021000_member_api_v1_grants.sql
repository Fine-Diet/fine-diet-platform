-- Member API v1 service-only grants and retention.
-- Not applied. Do not run this against production.
-- Rollback: drop function public.member_api_v1_purge_expired(timestamptz);

-- Embedded Postgres has no Supabase roles until a test or this migration creates them.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end
$$;

revoke all on table public.member_api_v1_previews from public;
revoke all on table public.member_api_v1_idempotency from public;
revoke all on table public.member_api_v1_rate_buckets from public;
revoke all on function public.member_api_v1_claim_commit(uuid, text, text, text, text, uuid, timestamptz, integer) from public;
revoke all on function public.member_api_v1_complete_commit(uuid, text, text, text, uuid, jsonb) from public;
revoke all on function public.member_api_v1_abort_commit(uuid, text, text, text, uuid) from public;
revoke all on function public.member_api_v1_take_rate(uuid, text, integer, timestamptz) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table public.member_api_v1_previews from anon';
    execute 'revoke all on table public.member_api_v1_idempotency from anon';
    execute 'revoke all on table public.member_api_v1_rate_buckets from anon';
    execute 'revoke all on function public.member_api_v1_claim_commit(uuid, text, text, text, text, uuid, timestamptz, integer) from anon';
    execute 'revoke all on function public.member_api_v1_complete_commit(uuid, text, text, text, uuid, jsonb) from anon';
    execute 'revoke all on function public.member_api_v1_abort_commit(uuid, text, text, text, uuid) from anon';
    execute 'revoke all on function public.member_api_v1_take_rate(uuid, text, integer, timestamptz) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on table public.member_api_v1_previews from authenticated';
    execute 'revoke all on table public.member_api_v1_idempotency from authenticated';
    execute 'revoke all on table public.member_api_v1_rate_buckets from authenticated';
    execute 'revoke all on function public.member_api_v1_claim_commit(uuid, text, text, text, text, uuid, timestamptz, integer) from authenticated';
    execute 'revoke all on function public.member_api_v1_complete_commit(uuid, text, text, text, uuid, jsonb) from authenticated';
    execute 'revoke all on function public.member_api_v1_abort_commit(uuid, text, text, text, uuid) from authenticated';
    execute 'revoke all on function public.member_api_v1_take_rate(uuid, text, integer, timestamptz) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant select, insert, update, delete on table public.member_api_v1_previews to service_role';
    execute 'grant select, insert, update, delete on table public.member_api_v1_idempotency to service_role';
    execute 'grant select, insert, update, delete on table public.member_api_v1_rate_buckets to service_role';
    execute 'grant execute on function public.member_api_v1_claim_commit(uuid, text, text, text, text, uuid, timestamptz, integer) to service_role';
    execute 'grant execute on function public.member_api_v1_complete_commit(uuid, text, text, text, uuid, jsonb) to service_role';
    execute 'grant execute on function public.member_api_v1_abort_commit(uuid, text, text, text, uuid) to service_role';
    execute 'grant execute on function public.member_api_v1_take_rate(uuid, text, integer, timestamptz) to service_role';
    execute 'grant usage on schema public to service_role';
  end if;
end
$$;

-- Called by tests and operators. Not scheduled.
create or replace function public.member_api_v1_purge_expired(p_now timestamptz)
returns jsonb
language plpgsql
as $$
declare
  v_previews integer;
  v_receipts integer;
begin
  delete from public.member_api_v1_previews
  where status = 'pending' and expires_at <= p_now;
  get diagnostics v_previews = row_count;

  delete from public.member_api_v1_idempotency
  where status = 'completed' and claimed_at <= p_now - interval '30 days';
  get diagnostics v_receipts = row_count;

  return jsonb_build_object('previews', v_previews, 'receipts', v_receipts);
end;
$$;

revoke all on function public.member_api_v1_purge_expired(timestamptz) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.member_api_v1_purge_expired(timestamptz) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.member_api_v1_purge_expired(timestamptz) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.member_api_v1_purge_expired(timestamptz) to service_role';
  end if;
end
$$;
