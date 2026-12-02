-- Food-log QA privilege repair.
-- Grants service_role the OAuth storage privileges missing after
-- 20261130043000, and removes TRUNCATE, REFERENCES, TRIGGER, and MAINTAIN
-- from public, anon, and authenticated on the Member API, plan, grocery,
-- and pantry tables created for that QA database.
-- Does not change policies, row data, default privileges, or entitlement checks.

begin;

do $$
declare
  owner_tables text[] := array[
    'plans',
    'plan_days',
    'plan_slots',
    'planned_meals',
    'planned_substitutions',
    'planned_eat_out_events',
    'generated_grocery_lists',
    'grocery_items',
    'imported_menus',
    'reusable_plan_day_templates',
    'reusable_plan_week_patterns',
    'grocery_ingredient_resolutions',
    'pantry_on_hand_items'
  ];
  read_tables text[] := array[
    'ai_runs',
    'program_plan_guidance'
  ];
  member_tables text[] := array[
    'member_api_v1_previews',
    'member_api_v1_idempotency',
    'member_api_v1_rate_buckets',
    'member_api_v1_grocery_transfers',
    'member_oauth_records'
  ];
  t text;
  v_ent text;
begin
  if to_regclass('public.food_search_events') is null then
    raise exception 'food_search_events is missing';
  end if;
  if to_regclass('public.member_oauth_records') is null then
    raise exception 'member_oauth_records is missing';
  end if;
  select pg_get_constraintdef(oid) into v_ent
    from pg_constraint
   where conrelid = 'public.person_entitlements'::regclass
     and conname = 'person_entitlements_entitlement_key_check';
  if v_ent is distinct from 'CHECK ((entitlement_key = ''journal''::text))' then
    raise exception 'entitlement key check is not journal-only';
  end if;

  foreach t in array owner_tables || read_tables || member_tables loop
    if to_regclass(format('public.%I', t)) is null then
      raise exception 'missing table %', t;
    end if;
    execute format(
      'revoke truncate, references, trigger, maintain on table public.%I from public, anon, authenticated',
      t
    );
  end loop;

  foreach t in array member_tables loop
    execute format(
      'revoke all on table public.%I from public, anon, authenticated',
      t
    );
  end loop;
end
$$;

grant select, insert, update, delete on table public.member_oauth_records to service_role;

revoke all on function public.member_oauth_upsert(text, text, jsonb, text, text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.member_oauth_consume(text, text) from public, anon, authenticated;
revoke all on function public.member_oauth_revoke_grant(text) from public, anon, authenticated;
revoke all on function public.member_oauth_find(text, text) from public, anon, authenticated;

grant execute on function public.member_oauth_upsert(text, text, jsonb, text, text, text, text, timestamptz) to service_role;
grant execute on function public.member_oauth_consume(text, text) to service_role;
grant execute on function public.member_oauth_revoke_grant(text) to service_role;
grant execute on function public.member_oauth_find(text, text) to service_role;

commit;
