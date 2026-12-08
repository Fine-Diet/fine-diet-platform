/**
 * Read-only staging preflight for 012_marketing_measurement.sql.
 *
 * Connects with SUPABASE_DB_URL (commercial_runtime) only after the host is
 * proven to be staging kifelefcrypszqmelokc. Reads catalog metadata, never
 * table rows, and prints no credential. Exits non-zero on any other target.
 *
 * Run: npx tsx scripts/commercial/marketingStagingPreflight.ts
 */

import fs from 'fs';
import path from 'path';

import { Client } from 'pg';

const STAGING_REF = 'kifelefcrypszqmelokc';
const PRODUCTION_REF = 'tssvlflebugqhtogqdfs';

const REQUIRED_COLUMNS: Record<string, string[]> = {
  checkout_events: ['event_type', 'stripe_checkout_session_id', 'created_at'],
  assessment_sessions: ['session_id', 'status', 'started_at', 'updated_at'],
  stripe_offer_instances: ['offer_key', 'stripe_checkout_session_id', 'created_at'],
  commercial_amount_facts: ['checkout_session_id', 'kind', 'amount_cents', 'occurred_at'],
  start_pages: ['slug', 'status', 'primary_offer_key'],
};

function readDbUrl(): string {
  const file = path.join(process.cwd(), '.env.local');
  const line = fs.readFileSync(file, 'utf8').split('\n').find((entry) => entry.startsWith('SUPABASE_DB_URL='));
  if (!line) throw new Error('SUPABASE_DB_URL is not set in .env.local');
  return line.slice('SUPABASE_DB_URL='.length).trim().replace(/^['"]|['"]$/g, '');
}

async function main(): Promise<void> {
  const url = new URL(readDbUrl());
  if (url.hostname.includes(PRODUCTION_REF)) throw new Error('Refusing production');
  if (url.hostname !== `db.${STAGING_REF}.supabase.co`) throw new Error('Refusing a host that is not staging');
  const client = new Client({ connectionString: url.toString(), ssl: { rejectUnauthorized: false }, statement_timeout: 10_000 });
  await client.connect();
  try {
    await client.query('SET default_transaction_read_only = on');
    const identity = await client.query<{ usr: string; db: string; ro: string }>(
      "SELECT current_user AS usr, current_database() AS db, current_setting('transaction_read_only') AS ro",
    );
    const columns = await client.query<{ table_name: string; column_name: string; data_type: string }>(
      `SELECT c.relname AS table_name, a.attname AS column_name, format_type(a.atttypid, a.atttypmod) AS data_type
       FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
       WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[]) AND a.attnum > 0 AND NOT a.attisdropped`,
      [Object.keys(REQUIRED_COLUMNS)],
    );
    const roles = await client.query<{ rolname: string }>(
      "SELECT rolname FROM pg_roles WHERE rolname = ANY(ARRAY['commercial_runtime','service_role','anon','authenticated'])",
    );
    const installed = await client.query<{ report: boolean; events: boolean }>(
      `SELECT to_regprocedure('public.marketing_measured_report(date,date,text,text,text,text,text,integer,timestamptz)') IS NOT NULL AS report,
              to_regclass('public.marketing_events') IS NOT NULL AS events`,
    );
    const privilege = await client.query<{ can_create: boolean; superuser: boolean; createrole: boolean }>(
      `SELECT has_schema_privilege(current_user, 'public', 'CREATE') AS can_create,
              r.rolsuper AS superuser, r.rolcreaterole AS createrole
       FROM pg_roles r WHERE r.rolname = current_user`,
    );
    const version = await client.query<{ v: string }>("SELECT current_setting('server_version') AS v");

    const present = new Map<string, Set<string>>();
    for (const row of columns.rows) {
      if (!present.has(row.table_name)) present.set(row.table_name, new Set());
      present.get(row.table_name)!.add(row.column_name);
    }
    const missing = Object.entries(REQUIRED_COLUMNS).flatMap(([table, cols]) =>
      cols.filter((col) => !present.get(table)?.has(col)).map((col) => `${table}.${col}`),
    );
    const sessionType = columns.rows.find((row) => row.table_name === 'assessment_sessions' && row.column_name === 'session_id')?.data_type;

    console.log(JSON.stringify({
      target: { ref: STAGING_REF, database: identity.rows[0].db, role: identity.rows[0].usr, readOnlySession: identity.rows[0].ro },
      serverVersion: version.rows[0].v,
      sourceColumnsMissing: missing,
      assessmentSessionIdType: sessionType ?? null,
      rolesPresent: roles.rows.map((row) => row.rolname).sort(),
      migration012Installed: installed.rows[0],
      runtimeRoleCanApplyDdl: privilege.rows[0],
    }, null, 2));
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`preflight failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exit(1);
});
