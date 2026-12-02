-- Release-candidate integrity for grocery acquisition and Member OAuth grants.
-- Not applied. Do not run this against a hosted or production database.
-- Requires 20261130033000_member_api_v1_household.sql and 20261130043000_member_oauth_authorization.sql.
-- Rollback: drop function public.member_api_v1_acquire_grocery_into_pantry(uuid, uuid, text, text, text);
--   drop function public.member_oauth_upsert(text, text, jsonb, text, text, text, text, timestamptz);
--   drop function public.member_oauth_consume(text, text);
--   drop function public.member_oauth_revoke_grant(text);
--   drop function public.member_oauth_find(text, text);

create or replace function public.member_api_v1_acquire_grocery_into_pantry(
  p_person_id uuid,
  p_item_id uuid,
  p_key text,
  p_unit text,
  p_name text
) returns jsonb
language plpgsql
as $$
declare
  v_food uuid;
  v_quantity numeric;
  v_status text;
  v_name text;
  v_existing numeric;
  v_have_pantry boolean := false;
  v_count integer := 0;
  v_next numeric;
begin
  select food_object_id, quantity, status, name
    into v_food, v_quantity, v_status, v_name
    from public.grocery_items
   where id = p_item_id
     and person_id = p_person_id
   for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_food is null
     or v_quantity is null
     or v_quantity <= 0
     or p_unit is null
     or length(btrim(p_unit)) = 0
     or p_key is distinct from (v_food::text || '::' || p_unit) then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_person_id::text || chr(31) || p_key, 0));
  select quantity
    into v_existing
    from public.pantry_on_hand_items
   where person_id = p_person_id
     and key = p_key
   for update;
  v_have_pantry := found;
  if v_have_pantry and v_existing is null then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  insert into public.member_api_v1_grocery_transfers (
    person_id, grocery_item_id, pantry_key, quantity_added, unit
  ) values (
    p_person_id, p_item_id, p_key, v_quantity, p_unit
  )
  on conflict (person_id, grocery_item_id) do nothing;
  get diagnostics v_count = row_count;
  if v_count = 0 then
    return jsonb_build_object(
      'outcome', 'duplicate',
      'quantity', v_existing,
      'status', v_status,
      'name', coalesce(p_name, v_name)
    );
  end if;

  v_next := round((coalesce(v_existing, 0) + v_quantity), 3);
  insert into public.pantry_on_hand_items (
    person_id, key, food_object_id, name, quantity, unit, storage_source
  ) values (
    p_person_id, p_key, v_food, coalesce(p_name, v_name, 'Pantry item'), v_next, p_unit, 'table_direct'
  )
  on conflict (person_id, key) do update
    set quantity = excluded.quantity,
        name = excluded.name,
        unit = excluded.unit,
        storage_source = 'table_direct',
        updated_at = now()
  where public.pantry_on_hand_items.quantity is not null;

  update public.grocery_items
     set status = 'bought',
         updated_at = now()
   where id = p_item_id
     and person_id = p_person_id;

  return jsonb_build_object(
    'outcome', 'acquired',
    'quantity', v_next,
    'status', 'bought',
    'name', coalesce(p_name, v_name),
    'quantity_added', v_quantity
  );
end;
$$;

create or replace function public.member_oauth_upsert(
  p_kind text,
  p_hashed_id text,
  p_payload jsonb,
  p_grant_id text,
  p_uid text,
  p_user_code text,
  p_sealed_id text,
  p_expires_at timestamptz
) returns boolean
language plpgsql
as $$
begin
  if p_grant_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_grant_id, 0));
    if p_kind is distinct from 'Revocation' and exists (
      select 1 from public.member_oauth_records
       where kind = 'Revocation' and grant_id = p_grant_id
    ) then
      return false;
    end if;
  end if;
  insert into public.member_oauth_records (
    kind, hashed_id, payload, grant_id, uid, user_code, sealed_id, expires_at
  ) values (
    p_kind, p_hashed_id, coalesce(p_payload, '{}'::jsonb), p_grant_id, p_uid, p_user_code, p_sealed_id, p_expires_at
  )
  on conflict (kind, hashed_id) do update set
    payload = excluded.payload,
    grant_id = excluded.grant_id,
    uid = excluded.uid,
    user_code = excluded.user_code,
    sealed_id = excluded.sealed_id,
    expires_at = excluded.expires_at
  where p_grant_id is null
     or p_kind = 'Revocation'
     or not exists (
       select 1 from public.member_oauth_records revocation
        where revocation.kind = 'Revocation'
          and revocation.grant_id = excluded.grant_id
     );
  return true;
end;
$$;

create or replace function public.member_oauth_consume(
  p_kind text,
  p_hashed_id text
) returns boolean
language plpgsql
as $$
declare
  v_grant text;
  v_count integer := 0;
begin
  select grant_id into v_grant
    from public.member_oauth_records
   where kind = p_kind and hashed_id = p_hashed_id
   for update;
  if not found then
    return false;
  end if;
  if v_grant is not null and exists (
    select 1 from public.member_oauth_records
     where kind = 'Revocation' and grant_id = v_grant
  ) then
    return false;
  end if;
  update public.member_oauth_records
     set payload = payload || jsonb_build_object('consumed', floor(extract(epoch from clock_timestamp()))::int)
   where kind = p_kind
     and hashed_id = p_hashed_id
     and coalesce(payload->>'consumed', '') = '';
  get diagnostics v_count = row_count;
  return v_count = 1;
end;
$$;

create or replace function public.member_oauth_revoke_grant(p_grant_id text)
returns void
language plpgsql
as $$
begin
  if p_grant_id is null or length(p_grant_id) = 0 then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_grant_id, 0));
  insert into public.member_oauth_records (kind, hashed_id, payload, grant_id)
  values ('Revocation', p_grant_id, '{"revoked":true}'::jsonb, p_grant_id)
  on conflict (kind, hashed_id) do update set payload = excluded.payload;
  delete from public.member_oauth_records
   where grant_id = p_grant_id
     and not (kind = 'Revocation' and hashed_id = p_grant_id);
end;
$$;

create or replace function public.member_oauth_find(
  p_kind text,
  p_hashed_id text
) returns setof public.member_oauth_records
language sql
stable
as $$
  select record.*
    from public.member_oauth_records record
   where record.kind = p_kind
     and record.hashed_id = p_hashed_id
     and not exists (
       select 1 from public.member_oauth_records revocation
        where revocation.kind = 'Revocation'
          and revocation.grant_id = record.grant_id
          and record.kind is distinct from 'Revocation'
     );
$$;

revoke all on function public.member_api_v1_acquire_grocery_into_pantry(uuid, uuid, text, text, text) from public;
revoke all on function public.member_oauth_upsert(text, text, jsonb, text, text, text, text, timestamptz) from public;
revoke all on function public.member_oauth_consume(text, text) from public;
revoke all on function public.member_oauth_revoke_grant(text) from public;
revoke all on function public.member_oauth_find(text, text) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.member_api_v1_acquire_grocery_into_pantry(uuid, uuid, text, text, text) from anon';
    execute 'revoke all on function public.member_oauth_upsert(text, text, jsonb, text, text, text, text, timestamptz) from anon';
    execute 'revoke all on function public.member_oauth_consume(text, text) from anon';
    execute 'revoke all on function public.member_oauth_revoke_grant(text) from anon';
    execute 'revoke all on function public.member_oauth_find(text, text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.member_api_v1_acquire_grocery_into_pantry(uuid, uuid, text, text, text) from authenticated';
    execute 'revoke all on function public.member_oauth_upsert(text, text, jsonb, text, text, text, text, timestamptz) from authenticated';
    execute 'revoke all on function public.member_oauth_consume(text, text) from authenticated';
    execute 'revoke all on function public.member_oauth_revoke_grant(text) from authenticated';
    execute 'revoke all on function public.member_oauth_find(text, text) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.member_api_v1_acquire_grocery_into_pantry(uuid, uuid, text, text, text) to service_role';
    execute 'grant execute on function public.member_oauth_upsert(text, text, jsonb, text, text, text, text, timestamptz) to service_role';
    execute 'grant execute on function public.member_oauth_consume(text, text) to service_role';
    execute 'grant execute on function public.member_oauth_revoke_grant(text) to service_role';
    execute 'grant execute on function public.member_oauth_find(text, text) to service_role';
  end if;
end
$$;
