import { supabaseAdmin } from '@/lib/supabaseServerClient';

import type { OauthRecord, OauthStore } from './adapter';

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

function toRow(record: OauthRecord) {
  return {
    kind: record.kind,
    hashed_id: record.hashedId,
    payload: record.payload,
    grant_id: record.grantId ?? null,
    uid: record.uid ?? null,
    user_code: record.userCode ?? null,
    sealed_id: record.sealedId ?? null,
    expires_at: record.expiresAt == null ? null : new Date(record.expiresAt).toISOString(),
  };
}

function fail(error: { message?: string } | null): void {
  if (error) throw new Error('Member OAuth store rejected the request.');
}

/** Service-role access to the hash store. Member clients have no policy. */
export function createSupabaseOauthStore(): OauthStore {
  const table = () => supabaseAdmin.from('member_oauth_records');
  return {
    async upsert(record) {
      const { error } = await table().upsert(toRow(record), { onConflict: 'kind,hashed_id' });
      fail(error);
    },
    async find(kind, hashedId) {
      const { data, error } = await table().select('*').eq('kind', kind).eq('hashed_id', hashedId).maybeSingle();
      fail(error);
      return data ? fromRow(data as Record<string, unknown>) : undefined;
    },
    async findByUid(kind, uid) {
      const { data, error } = await table().select('*').eq('kind', kind).eq('uid', uid).limit(1).maybeSingle();
      fail(error);
      return data ? fromRow(data as Record<string, unknown>) : undefined;
    },
    async findByUserCode(kind, userCode) {
      const { data, error } = await table().select('*').eq('kind', kind).eq('user_code', userCode).limit(1).maybeSingle();
      fail(error);
      return data ? fromRow(data as Record<string, unknown>) : undefined;
    },
    async destroy(kind, hashedId) {
      const { error } = await table().delete().eq('kind', kind).eq('hashed_id', hashedId);
      fail(error);
    },
    async revokeByGrantId(grantId) {
      const { error } = await table().delete().eq('grant_id', grantId);
      fail(error);
    },
    async listGrantIds(accountId, clientId) {
      const { data, error } = await table()
        .select('grant_id, payload')
        .eq('kind', 'Grant');
      fail(error);
      return (data ?? [])
        .filter((row) => {
          const payload = (row as { payload?: { accountId?: string; clientId?: string } }).payload;
          return payload?.accountId === accountId && payload?.clientId === clientId;
        })
        .map((row) => String((row as { grant_id?: string }).grant_id))
        .filter(Boolean);
    },
    async dump() {
      throw new Error('Member OAuth store dump is not available.');
    },
  };
}
