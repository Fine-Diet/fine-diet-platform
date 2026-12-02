-- Member API v1 atomic claim, recovery, and rate limits.
-- Not applied. Do not run this against production.
-- Requires 20261129235900_member_api_v1_confirmation_idempotency.sql.
-- Rollback: drop function public.member_api_v1_take_rate(uuid, text, integer, timestamptz);
--   drop function public.member_api_v1_abort_commit(uuid, text, text, text, uuid);
--   drop function public.member_api_v1_complete_commit(uuid, text, text, text, uuid, jsonb);
--   drop function public.member_api_v1_claim_commit(uuid, text, text, text, text, uuid, timestamptz, integer);
--   drop table public.member_api_v1_rate_buckets;

alter table public.member_api_v1_previews
  drop constraint if exists member_api_v1_previews_status_check;
alter table public.member_api_v1_previews
  add constraint member_api_v1_previews_status_check
  check (status in ('pending', 'confirmed', 'executing', 'consumed'));

alter table public.member_api_v1_idempotency
  alter column receipt drop not null;
alter table public.member_api_v1_idempotency
  add column if not exists status text not null default 'completed',
  add column if not exists claim_token uuid,
  add column if not exists claimed_at timestamptz,
  add column if not exists preview_id uuid;
alter table public.member_api_v1_idempotency
  drop constraint if exists member_api_v1_idempotency_status_check;
alter table public.member_api_v1_idempotency
  add constraint member_api_v1_idempotency_status_check
  check (status in ('claimed', 'completed'));

create table if not exists public.member_api_v1_rate_buckets (
  person_id uuid not null,
  bucket text not null,
  window_start timestamptz not null,
  count integer not null,
  primary key (person_id, bucket, window_start),
  constraint member_api_v1_rate_buckets_bucket_check check (bucket in ('read', 'write')),
  constraint member_api_v1_rate_buckets_count_check check (count > 0)
);
alter table public.member_api_v1_rate_buckets enable row level security;

create or replace function public.member_api_v1_claim_commit(
  p_person_id uuid,
  p_connection_id text,
  p_operation text,
  p_idempotency_key text,
  p_request_hash text,
  p_preview_id uuid,
  p_now timestamptz,
  p_lease_seconds integer
) returns jsonb
language plpgsql
as $$
declare
  v_preview public.member_api_v1_previews%rowtype;
  v_claim public.member_api_v1_idempotency%rowtype;
  v_token uuid := gen_random_uuid();
begin
  select * into v_preview
  from public.member_api_v1_previews
  where id = p_preview_id
  for update;
  if not found or v_preview.person_id <> p_person_id or v_preview.connection_id <> p_connection_id then
    return jsonb_build_object('kind', 'not_found');
  end if;

  select * into v_claim
  from public.member_api_v1_idempotency
  where person_id = p_person_id
    and connection_id = p_connection_id
    and operation = p_operation
    and idempotency_key = p_idempotency_key
  for update;

  if found then
    if v_claim.request_hash <> p_request_hash or v_claim.preview_id is distinct from p_preview_id then
      return jsonb_build_object('kind', 'conflict', 'message', 'Idempotency key was used for a different request.');
    end if;
    if v_claim.status = 'completed' then
      return jsonb_build_object('kind', 'completed', 'receipt', v_claim.receipt);
    end if;
    if v_claim.claimed_at + make_interval(secs => p_lease_seconds) > p_now then
      return jsonb_build_object('kind', 'in_progress');
    end if;
    update public.member_api_v1_idempotency
      set claim_token = v_token, claimed_at = p_now
      where person_id = p_person_id
        and connection_id = p_connection_id
        and operation = p_operation
        and idempotency_key = p_idempotency_key;
    return jsonb_build_object('kind', 'recover', 'claim_token', v_token);
  end if;

  if v_preview.status in ('consumed', 'executing') then
    return jsonb_build_object('kind', 'conflict', 'message', 'Preview was already committed.');
  end if;
  if v_preview.status <> 'confirmed' then
    return jsonb_build_object('kind', 'unconfirmed');
  end if;
  if v_preview.expires_at <= p_now then
    return jsonb_build_object('kind', 'expired');
  end if;

  insert into public.member_api_v1_idempotency (
    person_id, connection_id, operation, idempotency_key, request_hash,
    receipt, status, claim_token, claimed_at, preview_id
  ) values (
    p_person_id, p_connection_id, p_operation, p_idempotency_key, p_request_hash,
    null, 'claimed', v_token, p_now, p_preview_id
  );
  update public.member_api_v1_previews
    set status = 'executing'
    where id = p_preview_id;
  return jsonb_build_object('kind', 'execute', 'claim_token', v_token);
end;
$$;

create or replace function public.member_api_v1_complete_commit(
  p_person_id uuid,
  p_connection_id text,
  p_operation text,
  p_idempotency_key text,
  p_claim_token uuid,
  p_receipt jsonb
) returns boolean
language plpgsql
as $$
declare
  v_preview uuid;
begin
  update public.member_api_v1_idempotency
    set status = 'completed', receipt = p_receipt
    where person_id = p_person_id
      and connection_id = p_connection_id
      and operation = p_operation
      and idempotency_key = p_idempotency_key
      and claim_token = p_claim_token
      and status = 'claimed'
    returning preview_id into v_preview;
  if v_preview is null then
    return false;
  end if;
  update public.member_api_v1_previews
    set status = 'consumed'
    where id = v_preview;
  return true;
end;
$$;

create or replace function public.member_api_v1_abort_commit(
  p_person_id uuid,
  p_connection_id text,
  p_operation text,
  p_idempotency_key text,
  p_claim_token uuid
) returns void
language plpgsql
as $$
declare
  v_preview uuid;
begin
  delete from public.member_api_v1_idempotency
    where person_id = p_person_id
      and connection_id = p_connection_id
      and operation = p_operation
      and idempotency_key = p_idempotency_key
      and claim_token = p_claim_token
      and status = 'claimed'
    returning preview_id into v_preview;
  if v_preview is not null then
    update public.member_api_v1_previews
      set status = 'confirmed'
      where id = v_preview and status = 'executing';
  end if;
end;
$$;

create or replace function public.member_api_v1_take_rate(
  p_person_id uuid,
  p_bucket text,
  p_limit integer,
  p_now timestamptz
) returns jsonb
language plpgsql
as $$
declare
  v_window timestamptz := date_trunc('minute', p_now);
  v_count integer;
begin
  insert into public.member_api_v1_rate_buckets (person_id, bucket, window_start, count)
  values (p_person_id, p_bucket, v_window, 1)
  on conflict (person_id, bucket, window_start)
  do update set count = public.member_api_v1_rate_buckets.count + 1
    where public.member_api_v1_rate_buckets.count < p_limit
  returning count into v_count;
  if v_count is null then
    return jsonb_build_object(
      'allowed', false,
      'retry_after_seconds', greatest(1, ceil(extract(epoch from (v_window + interval '1 minute' - p_now)))::int)
    );
  end if;
  return jsonb_build_object('allowed', true, 'retry_after_seconds', 0);
end;
$$;
