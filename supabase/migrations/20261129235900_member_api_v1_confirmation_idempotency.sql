-- Member API v1 confirmation and idempotency.
-- Not applied. Do not run this against production.
-- Rollback: drop table public.member_api_v1_idempotency; drop table public.member_api_v1_previews;

create table if not exists public.member_api_v1_previews (
  id uuid primary key,
  person_id uuid not null,
  connection_id text not null,
  action text not null,
  payload_digest text not null,
  payload jsonb not null,
  status text not null,
  expires_at timestamptz not null,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint member_api_v1_previews_status_check
    check (status in ('pending', 'confirmed', 'consumed')),
  constraint member_api_v1_previews_action_check
    check (action in ('commit_food_log', 'correct_food_log', 'undo_food_log'))
);

create table if not exists public.member_api_v1_idempotency (
  person_id uuid not null,
  connection_id text not null,
  operation text not null,
  idempotency_key text not null,
  request_hash text not null,
  receipt jsonb not null,
  created_at timestamptz not null default now(),
  primary key (person_id, connection_id, operation, idempotency_key)
);

alter table public.member_api_v1_previews enable row level security;
alter table public.member_api_v1_idempotency enable row level security;

-- No policies. Service role bypasses RLS; member clients have no direct access.
