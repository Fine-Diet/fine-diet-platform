import type { OauthRecord, OauthStore } from './adapter';

export interface SqlQuery {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

function fromRow(row: Record<string, unknown>): OauthRecord {
  return {
    kind: String(row.kind),
    hashedId: String(row.hashed_id),
    payload: (row.payload ?? {}) as Record<string, unknown>,
    grantId: row.grant_id == null ? undefined : String(row.grant_id),
    uid: row.uid == null ? undefined : String(row.uid),
    userCode: row.user_code == null ? undefined : String(row.user_code),
    sealedId: row.sealed_id == null ? undefined : String(row.sealed_id),
    expiresAt: row.expires_at == null ? undefined : new Date(String(row.expires_at)).getTime(),
  };
}

function toParams(record: OauthRecord): unknown[] {
  return [
    record.kind,
    record.hashedId,
    JSON.stringify(record.payload),
    record.grantId ?? null,
    record.uid ?? null,
    record.userCode ?? null,
    record.sealedId ?? null,
    record.expiresAt == null ? null : new Date(record.expiresAt).toISOString(),
  ];
}

const UPSERT = `
insert into public.member_oauth_records
  (kind, hashed_id, payload, grant_id, uid, user_code, sealed_id, expires_at)
values ($1, $2, $3::jsonb, $4, $5, $6, $7, $8)
on conflict (kind, hashed_id) do update set
  payload = excluded.payload,
  grant_id = excluded.grant_id,
  uid = excluded.uid,
  user_code = excluded.user_code,
  sealed_id = excluded.sealed_id,
  expires_at = excluded.expires_at
`;

export function createSqlOauthStore(db: SqlQuery): OauthStore {
  return {
    async upsert(record) {
      await db.query(UPSERT, toParams(record));
    },
    async find(kind, hashedId) {
      const result = await db.query(
        'select * from public.member_oauth_records where kind = $1 and hashed_id = $2',
        [kind, hashedId],
      );
      return result.rows[0] ? fromRow(result.rows[0]) : undefined;
    },
    async findByUid(kind, uid) {
      const result = await db.query(
        'select * from public.member_oauth_records where kind = $1 and uid = $2 limit 1',
        [kind, uid],
      );
      return result.rows[0] ? fromRow(result.rows[0]) : undefined;
    },
    async findByUserCode(kind, userCode) {
      const result = await db.query(
        'select * from public.member_oauth_records where kind = $1 and user_code = $2 limit 1',
        [kind, userCode],
      );
      return result.rows[0] ? fromRow(result.rows[0]) : undefined;
    },
    async destroy(kind, hashedId) {
      await db.query(
        'delete from public.member_oauth_records where kind = $1 and hashed_id = $2',
        [kind, hashedId],
      );
    },
    async revokeByGrantId(grantId) {
      await db.query('delete from public.member_oauth_records where grant_id = $1', [grantId]);
    },
    async listGrantIds(accountId, clientId) {
      const result = await db.query(
        `select grant_id from public.member_oauth_records
         where kind = 'Grant' and payload->>'accountId' = $1 and payload->>'clientId' = $2`,
        [accountId, clientId],
      );
      return result.rows.map((row) => String(row.grant_id)).filter(Boolean);
    },
    async dump() {
      const result = await db.query('select kind, hashed_id, payload, grant_id, sealed_id from public.member_oauth_records');
      return JSON.stringify(result.rows);
    },
  };
}
