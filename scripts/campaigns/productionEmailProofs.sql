-- Production authoring proof audit only. Apply once to the verified production database.
-- No queue, trigger, worker, campaign enrollment, or activation change.
create table public.campaign_email_proofs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  landing_slug text not null,
  message_key text not null check (message_key in ('E1','E2','E3','A1','A2','C1','C2','C3')),
  draft_version timestamptz not null,
  actor_id uuid references auth.users(id) on delete set null,
  status text not null default 'pending' check (status in ('pending','accepted','delivered','rejected','unknown')),
  provider_id text unique,
  -- One request per minute across this single-recipient proof endpoint.
  minute_slot bigint generated always as (floor(extract(epoch from (created_at at time zone 'UTC')) / 60)::bigint) stored unique
);
alter table public.campaign_email_proofs enable row level security;
revoke all on public.campaign_email_proofs from public, anon, authenticated;
grant select, insert, update on public.campaign_email_proofs to service_role;
create index campaign_proof_history on public.campaign_email_proofs (landing_slug,message_key,created_at desc);
