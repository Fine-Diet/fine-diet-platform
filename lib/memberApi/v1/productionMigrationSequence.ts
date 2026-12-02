/**
 * Files an operator may apply to production, in order.
 * 20261201054500 is the food-log QA privilege repair and is not in this list.
 */
export const PRODUCTION_MEMBER_API_MIGRATIONS = [
  'supabase/migrations/20261129235900_member_api_v1_confirmation_idempotency.sql',
  'supabase/migrations/20261130013000_member_api_v1_claim_and_rate.sql',
  'supabase/migrations/20261130020000_member_personal_food_provenance.sql',
  'supabase/migrations/20261130021000_member_api_v1_grants.sql',
  'supabase/migrations/20261130033000_member_api_v1_household.sql',
  'supabase/migrations/20261130043000_member_oauth_authorization.sql',
  'supabase/migrations/20261130051000_member_api_release_integrity.sql',
  'supabase/migrations/20261130052000_member_api_review_integrity.sql',
  'supabase/migrations/20261202151000_member_api_oauth_production_privileges.sql',
] as const;

export const EXCLUDED_QA_PRIVILEGE_REPAIR =
  'supabase/migrations/20261201054500_member_api_oauth_privilege_repair.sql';
