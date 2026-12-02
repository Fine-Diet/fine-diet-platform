-- Member API A2 personal-food provenance and preview actions.
-- Not applied. Do not run this against a hosted or production database.
-- Adds one nullable column. Existing food rows stay unchanged. No backfill.
-- Widens the Member API preview action check. Requires the A1 confirmation migration.
-- Rollback: alter table public.food_objects drop column if exists member_nutrition_provenance;
--   alter table public.member_api_v1_previews drop constraint if exists member_api_v1_previews_action_check;
--   alter table public.member_api_v1_previews add constraint member_api_v1_previews_action_check
--     check (action in ('commit_food_log', 'correct_food_log', 'undo_food_log'));

alter table public.food_objects
  add column if not exists member_nutrition_provenance jsonb;

comment on column public.food_objects.member_nutrition_provenance is
  'Member API personal-food origin, evidence, and unverified stamp. Null on catalog rows.';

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
    'correct_saved_meal_log'
  ));
