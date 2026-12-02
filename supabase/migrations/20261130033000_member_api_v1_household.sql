-- Member API workstream B preview actions and grocery-to-pantry transfer ledger.
-- Not applied. Do not run this against a hosted or production database.
-- Requires 20261130020000_member_personal_food_provenance.sql.
-- Follows 20261130021000_member_api_v1_grants.sql: the transfer ledger is service-role only.
-- Rollback: drop table public.member_api_v1_grocery_transfers;
--   alter table public.member_api_v1_previews drop constraint if exists member_api_v1_previews_action_check;
--   alter table public.member_api_v1_previews add constraint member_api_v1_previews_action_check
--     check (action in (
--       'commit_food_log', 'correct_food_log', 'undo_food_log',
--       'create_personal_food', 'save_saved_meal', 'log_saved_meal', 'correct_saved_meal_log'
--     ));

alter table public.member_api_v1_previews
  drop constraint if exists member_api_v1_previews_action_check;
alter table public.member_api_v1_previews
  add constraint member_api_v1_previews_action_check
  check (action in (
    'commit_food_log',
    'correct_food_log',
    'undo_food_log',
    'create_personal_food',
    'save_saved_meal',
    'log_saved_meal',
    'correct_saved_meal_log',
    'attach_saved_meal',
    'remove_saved_meal',
    'set_pantry_item',
    'remove_pantry_item',
    'reconcile_grocery_list',
    'acquire_grocery_pantry'
  ));

create table if not exists public.member_api_v1_grocery_transfers (
  person_id uuid not null,
  grocery_item_id uuid not null,
  pantry_key text not null,
  quantity_added numeric not null,
  unit text,
  created_at timestamptz not null default now(),
  primary key (person_id, grocery_item_id)
);

comment on table public.member_api_v1_grocery_transfers is
  'One explicit grocery-to-pantry acquisition per item. Reconcile does not read this table.';

alter table public.member_api_v1_grocery_transfers enable row level security;

revoke all on table public.member_api_v1_grocery_transfers from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table public.member_api_v1_grocery_transfers from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on table public.member_api_v1_grocery_transfers from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant select, insert, update, delete on table public.member_api_v1_grocery_transfers to service_role';
  end if;
end
$$;
