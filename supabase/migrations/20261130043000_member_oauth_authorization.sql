-- Member OAuth opaque grant store.
-- Not applied. Do not run this against a hosted or production database.
-- Rollback: drop table public.member_oauth_records;

create table if not exists public.member_oauth_records (
  kind text not null,
  hashed_id text not null,
  payload jsonb not null,
  grant_id text,
  uid text,
  user_code text,
  sealed_id text,
  expires_at timestamptz,
  primary key (kind, hashed_id)
);

create index if not exists member_oauth_records_grant_idx
  on public.member_oauth_records (grant_id);

create index if not exists member_oauth_records_uid_idx
  on public.member_oauth_records (kind, uid);

alter table public.member_oauth_records enable row level security;

-- No policies. The service role bypasses RLS. Member clients have no direct access.
-- hashed_id is the SHA-256 of an authorization code or token. The raw value is not a column.
