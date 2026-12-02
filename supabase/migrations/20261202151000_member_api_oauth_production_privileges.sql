-- Production grant for Member OAuth storage.
-- Not applied by this change. Do not apply it to tssvlflebugqhtogqdfs,
-- ikvkqpbwlpevqlshdkdz, or ymdhsvuaixiwhlioiree from this pass.
-- Does not read or change person_entitlements. Journal, program:, and feature:
-- keys stay as they are. This file does not require
-- person_entitlements_entitlement_key_check to be journal-only.
--
-- Production order. Apply these files only, one at a time. Do not apply
-- 20261201054500_member_api_oauth_privilege_repair.sql. That QA file aborts
-- unless the entitlement check is journal-only, and a later file cannot
-- repair an earlier file that aborts. Do not run the migrations directory
-- in filename order against production.
--   1. 20261129235900_member_api_v1_confirmation_idempotency.sql
--   2. 20261130013000_member_api_v1_claim_and_rate.sql
--   3. 20261130020000_member_personal_food_provenance.sql
--   4. 20261130021000_member_api_v1_grants.sql
--   5. 20261130033000_member_api_v1_household.sql
--   6. 20261130043000_member_oauth_authorization.sql
--   7. 20261130051000_member_api_release_integrity.sql
--   8. 20261130052000_member_api_review_integrity.sql
--   9. 20261202151000_member_api_oauth_production_privileges.sql
--
-- Rollback: revoke the grants in this file. Do not drop member_oauth_records.

begin;

do $$
begin
  if to_regclass('public.member_oauth_records') is null then
    raise exception 'member_oauth_records is missing';
  end if;
  if to_regprocedure('public.member_oauth_upsert(text, text, jsonb, text, text, text, text, timestamptz)') is null
     or to_regprocedure('public.member_oauth_consume(text, text)') is null
     or to_regprocedure('public.member_oauth_revoke_grant(text)') is null
     or to_regprocedure('public.member_oauth_find(text, text)') is null then
    raise exception 'member oauth storage functions are missing';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'service_role is missing';
  end if;
end
$$;

revoke all on table public.member_oauth_records from public, anon, authenticated;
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
