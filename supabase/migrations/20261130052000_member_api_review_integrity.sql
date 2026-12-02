-- Review fixes for grocery acquisition and pantry writes.
-- Not applied. Do not run this against a hosted or production database.
-- Requires 20261130051000_member_api_release_integrity.sql.
-- Rollback: drop function public.member_api_v1_acquire_grocery_into_pantry(uuid, uuid, numeric, text, text);
--   drop function public.member_api_v1_set_pantry_quantity(uuid, text, uuid, text, numeric, text);
--   drop function public.member_api_v1_normalize_pantry_unit(text);
--   drop index if exists public.member_api_v1_grocery_transfers_need;
--   alter table public.member_api_v1_grocery_transfers drop column if exists transfer_key;
-- Reapply 20261130051000 after that drop to restore the previous acquire function.

create or replace function public.member_api_v1_normalize_pantry_unit(p_unit text)
returns text
language sql
immutable
as $$
  select case regexp_replace(btrim(lower(coalesce(p_unit, ''))), '\.$', '')
    when '' then null
    when 'cup' then 'cup'
    when 'cups' then 'cup'
    when 'tablespoon' then 'tbsp'
    when 'tablespoons' then 'tbsp'
    when 'tbsp' then 'tbsp'
    when 'tbsps' then 'tbsp'
    when 'teaspoon' then 'tsp'
    when 'teaspoons' then 'tsp'
    when 'tsp' then 'tsp'
    when 'tsps' then 'tsp'
    when 'gram' then 'g'
    when 'grams' then 'g'
    when 'g' then 'g'
    when 'kilogram' then 'kg'
    when 'kilograms' then 'kg'
    when 'kg' then 'kg'
    when 'ounce' then 'oz'
    when 'ounces' then 'oz'
    when 'oz' then 'oz'
    when 'pound' then 'lb'
    when 'pounds' then 'lb'
    when 'lb' then 'lb'
    when 'lbs' then 'lb'
    when 'serving' then 'serving'
    when 'servings' then 'serving'
    when 'item' then 'item'
    when 'items' then 'item'
    when 'each' then 'item'
    when 'ea' then 'item'
    else nullif(regexp_replace(btrim(lower(p_unit)), '\.$', ''), '')
  end;
$$;

alter table public.member_api_v1_grocery_transfers
  add column if not exists transfer_key text;

update public.member_api_v1_grocery_transfers
   set transfer_key = 'item:' || grocery_item_id::text
 where transfer_key is null;

alter table public.member_api_v1_grocery_transfers
  alter column transfer_key set not null;

create unique index if not exists member_api_v1_grocery_transfers_need
  on public.member_api_v1_grocery_transfers (person_id, transfer_key);

drop function if exists public.member_api_v1_acquire_grocery_into_pantry(uuid, uuid, text, text, text);

create or replace function public.member_api_v1_acquire_grocery_into_pantry(
  p_person_id uuid,
  p_item_id uuid,
  p_expected_quantity numeric,
  p_expected_unit text,
  p_name text
) returns jsonb
language plpgsql
as $$
declare
  v_food uuid;
  v_quantity numeric;
  v_unit text;
  v_status text;
  v_name text;
  v_plan uuid;
  v_start text;
  v_end text;
  v_norm text;
  v_key text;
  v_transfer_key text;
  v_existing numeric;
  v_have_pantry boolean := false;
  v_count integer := 0;
  v_next numeric;
  v_committed numeric;
begin
  select gi.food_object_id, gi.quantity, gi.unit, gi.status, gi.name,
         gl.plan_id, gl.date_range_start::text, gl.date_range_end::text
    into v_food, v_quantity, v_unit, v_status, v_name, v_plan, v_start, v_end
    from public.grocery_items gi
    left join public.generated_grocery_lists gl
      on gl.id = gi.grocery_list_id
     and gl.person_id = gi.person_id
   where gi.id = p_item_id
     and gi.person_id = p_person_id
   for update of gi;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_food is null or v_quantity is null or v_quantity <= 0 or v_unit is null then
    return jsonb_build_object('outcome', 'invalid');
  end if;
  if p_expected_quantity is distinct from v_quantity or p_expected_unit is distinct from v_unit then
    return jsonb_build_object(
      'outcome', 'stale',
      'quantity', v_quantity,
      'unit', v_unit
    );
  end if;

  v_norm := public.member_api_v1_normalize_pantry_unit(v_unit);
  if v_norm is null then
    return jsonb_build_object('outcome', 'invalid');
  end if;
  v_key := v_food::text || '::' || v_norm;
  if v_plan is not null and v_start is not null and v_end is not null then
    v_transfer_key := v_plan::text || chr(31) || v_start || chr(31) || v_end || chr(31) || v_key;
  else
    v_transfer_key := 'item:' || p_item_id::text;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_person_id::text || chr(31) || v_key, 0));
  select quantity into v_existing
    from public.pantry_on_hand_items
   where person_id = p_person_id
     and key = v_key
   for update;
  v_have_pantry := found;
  if v_have_pantry and v_existing is null then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  insert into public.member_api_v1_grocery_transfers (
    person_id, grocery_item_id, transfer_key, pantry_key, quantity_added, unit
  ) values (
    p_person_id, p_item_id, v_transfer_key, v_key, v_quantity, v_norm
  )
  on conflict do nothing;
  get diagnostics v_count = row_count;
  if v_count = 0 then
    update public.member_api_v1_grocery_transfers
       set grocery_item_id = p_item_id
     where person_id = p_person_id
       and transfer_key = v_transfer_key
       and grocery_item_id is distinct from p_item_id;
    select quantity_added into v_committed
      from public.member_api_v1_grocery_transfers
     where person_id = p_person_id
       and transfer_key = v_transfer_key;
    update public.grocery_items
       set status = 'bought', updated_at = now()
     where id = p_item_id
       and person_id = p_person_id;
    return jsonb_build_object(
      'outcome', 'duplicate',
      'quantity', v_existing,
      'status', 'bought',
      'name', coalesce(v_name, p_name),
      'quantity_added', 0,
      'committed_quantity_added', v_committed,
      'unit', v_norm,
      'key', v_key
    );
  end if;

  v_next := round((coalesce(v_existing, 0) + v_quantity), 3);
  insert into public.pantry_on_hand_items (
    person_id, key, food_object_id, name, quantity, unit, storage_source
  ) values (
    p_person_id, v_key, v_food, coalesce(v_name, p_name, 'Pantry item'), v_next, v_norm, 'table_direct'
  )
  on conflict (person_id, key) do update
    set quantity = round(public.pantry_on_hand_items.quantity + v_quantity, 3),
        name = excluded.name,
        unit = excluded.unit,
        storage_source = 'table_direct',
        updated_at = now()
  where public.pantry_on_hand_items.quantity is not null;

  update public.grocery_items
     set status = 'bought', updated_at = now()
   where id = p_item_id
     and person_id = p_person_id;

  return jsonb_build_object(
    'outcome', 'acquired',
    'quantity', v_next,
    'status', 'bought',
    'name', coalesce(v_name, p_name),
    'quantity_added', v_quantity,
    'committed_quantity_added', v_quantity,
    'unit', v_norm,
    'key', v_key
  );
end;
$$;

create or replace function public.member_api_v1_set_pantry_quantity(
  p_person_id uuid,
  p_key text,
  p_food uuid,
  p_name text,
  p_quantity numeric,
  p_unit text
) returns void
language plpgsql
as $$
begin
  if p_person_id is null or p_key is null or length(btrim(p_key)) = 0 or p_quantity is null or p_quantity < 0 then
    raise exception 'pantry write is invalid';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_person_id::text || chr(31) || p_key, 0));
  insert into public.pantry_on_hand_items (
    person_id, key, food_object_id, name, quantity, unit, storage_source
  ) values (
    p_person_id, p_key, p_food, coalesce(p_name, 'Pantry item'), round(p_quantity, 3), p_unit, 'table_direct'
  )
  on conflict (person_id, key) do update
    set food_object_id = excluded.food_object_id,
        name = excluded.name,
        quantity = excluded.quantity,
        unit = excluded.unit,
        storage_source = 'table_direct',
        updated_at = now();
end;
$$;

revoke all on function public.member_api_v1_normalize_pantry_unit(text) from public;
revoke all on function public.member_api_v1_acquire_grocery_into_pantry(uuid, uuid, numeric, text, text) from public;
revoke all on function public.member_api_v1_set_pantry_quantity(uuid, text, uuid, text, numeric, text) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.member_api_v1_normalize_pantry_unit(text) from anon';
    execute 'revoke all on function public.member_api_v1_acquire_grocery_into_pantry(uuid, uuid, numeric, text, text) from anon';
    execute 'revoke all on function public.member_api_v1_set_pantry_quantity(uuid, text, uuid, text, numeric, text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.member_api_v1_normalize_pantry_unit(text) from authenticated';
    execute 'revoke all on function public.member_api_v1_acquire_grocery_into_pantry(uuid, uuid, numeric, text, text) from authenticated';
    execute 'revoke all on function public.member_api_v1_set_pantry_quantity(uuid, text, uuid, text, numeric, text) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.member_api_v1_normalize_pantry_unit(text) to service_role';
    execute 'grant execute on function public.member_api_v1_acquire_grocery_into_pantry(uuid, uuid, numeric, text, text) to service_role';
    execute 'grant execute on function public.member_api_v1_set_pantry_quantity(uuid, text, uuid, text, numeric, text) to service_role';
  end if;
end
$$;
