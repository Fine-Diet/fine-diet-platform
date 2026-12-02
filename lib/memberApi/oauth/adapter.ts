import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'crypto';

export interface OauthRecord {
  kind: string;
  hashedId: string;
  payload: Record<string, unknown>;
  grantId?: string;
  uid?: string;
  userCode?: string;
  sealedId?: string;
  expiresAt?: number;
}

export interface OauthStore {
  upsert(record: OauthRecord): Promise<void>;
  find(kind: string, hashedId: string): Promise<OauthRecord | undefined>;
  findByUid(kind: string, uid: string): Promise<OauthRecord | undefined>;
  findByUserCode(kind: string, userCode: string): Promise<OauthRecord | undefined>;
  destroy(kind: string, hashedId: string): Promise<void>;
  /** Compare-and-swap. Exactly one caller receives true. */
  consume(kind: string, hashedId: string): Promise<boolean>;
  revokeByGrantId(grantId: string): Promise<void>;
  listGrantIds(accountId: string, clientId: string): Promise<string[]>;
  dump(): Promise<string>;
}

export function hashCredential(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

/** oidc-provider keeps issuing when consume resolves. A lost compare-and-swap must reject. */
export class MemberOauthConsumedError extends Error {
  readonly status = 400;
  readonly statusCode = 400;
  readonly expose = true;
  readonly error_description = 'credential already used';

  constructor() {
    super('invalid_grant');
    this.name = 'MemberOauthConsumedError';
  }
}

export function sealKeyFrom(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

function seal(key: Buffer, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64url');
}

function unseal(key: Buffer, sealed: string): string {
  const buffer = Buffer.from(sealed, 'base64url');
  const iv = buffer.subarray(0, 12);
  const tag = buffer.subarray(12, 28);
  const encrypted = buffer.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

const SEALED_KINDS = new Set(['Session', 'Interaction']);

function eachRecord(
  rows: Map<string, OauthRecord>,
  visit: (row: OauthRecord, key: string) => void,
): void {
  rows.forEach((row, key) => {
    visit(row, key);
  });
}

export function createMemoryOauthStore(): OauthStore {
  const rows = new Map<string, OauthRecord>();
  const revoked = new Set<string>();
  const keyOf = (kind: string, hashedId: string) => `${kind}:${hashedId}`;
  const grantRevoked = (grantId: string | undefined) => Boolean(grantId && revoked.has(grantId));
  return {
    async upsert(record) {
      if (record.kind !== 'Revocation' && grantRevoked(record.grantId)) {
        throw new Error('Member OAuth grant is revoked.');
      }
      rows.set(keyOf(record.kind, record.hashedId), record);
    },
    async find(kind, hashedId) {
      const row = rows.get(keyOf(kind, hashedId));
      if (!row || (row.kind !== 'Revocation' && grantRevoked(row.grantId))) return undefined;
      return row;
    },
    async findByUid(kind, uid) {
      let found: OauthRecord | undefined;
      eachRecord(rows, (row) => {
        if (!found && row.kind === kind && row.uid === uid) found = row;
      });
      return found;
    },
    async findByUserCode(kind, userCode) {
      let found: OauthRecord | undefined;
      eachRecord(rows, (row) => {
        if (!found && row.kind === kind && row.userCode === userCode) found = row;
      });
      return found;
    },
    async destroy(kind, hashedId) {
      rows.delete(keyOf(kind, hashedId));
    },
    async consume(kind, hashedId) {
      const row = rows.get(keyOf(kind, hashedId));
      if (!row || row.payload.consumed != null || grantRevoked(row.grantId)) return false;
      rows.set(keyOf(kind, hashedId), {
        ...row,
        payload: { ...row.payload, consumed: Math.floor(Date.now() / 1000) },
      });
      return true;
    },
    async revokeByGrantId(grantId) {
      revoked.add(grantId);
      const drop: string[] = [];
      eachRecord(rows, (row, key) => {
        if (row.grantId === grantId && row.kind !== 'Revocation') drop.push(key);
      });
      for (let index = 0; index < drop.length; index += 1) rows.delete(drop[index]);
      rows.set(keyOf('Revocation', grantId), {
        kind: 'Revocation',
        hashedId: grantId,
        payload: { revoked: true },
        grantId,
      });
    },
    async listGrantIds(accountId, clientId) {
      const ids: string[] = [];
      eachRecord(rows, (row) => {
        if (
          row.kind === 'Grant'
          && row.grantId
          && row.payload.accountId === accountId
          && row.payload.clientId === clientId
        ) {
          ids.push(row.grantId);
        }
      });
      return ids;
    },
    async dump() {
      const values: OauthRecord[] = [];
      eachRecord(rows, (row) => {
        values.push(row);
      });
      return JSON.stringify(values);
    },
  };
}

/**
 * oidc-provider looks tokens up by their raw value. The store keeps only the
 * SHA-256 of that value. Session and interaction ids are sealed so a uid
 * lookup can resume the browser interaction without storing those ids in
 * clear text. Access tokens, refresh tokens, and authorization codes are
 * never written except as a hash.
 */
export function hashingAdapter(store: OauthStore, sealSecret: string) {
  const key = sealKeyFrom(sealSecret);
  return class HashingAdapter {
    constructor(public name: string) {}

    async upsert(id: string, payload: Record<string, unknown>, expiresIn?: number): Promise<void> {
      const stored = { ...payload };
      delete stored.jti;
      const grantId = typeof stored.grantId === 'string'
        ? stored.grantId
        : this.name === 'Grant'
          ? id
          : undefined;
      await store.upsert({
        kind: this.name,
        hashedId: hashCredential(id),
        payload: stored,
        grantId,
        uid: typeof stored.uid === 'string' ? stored.uid : undefined,
        userCode: typeof stored.userCode === 'string' ? stored.userCode : undefined,
        sealedId: SEALED_KINDS.has(this.name) ? seal(key, id) : undefined,
        expiresAt: typeof expiresIn === 'number' ? Date.now() + expiresIn * 1000 : undefined,
      });
    }

    async find(id: string): Promise<Record<string, unknown> | undefined> {
      const row = await store.find(this.name, hashCredential(id));
      if (!row) return undefined;
      return { ...row.payload, jti: id };
    }

    async findByUid(uid: string): Promise<Record<string, unknown> | undefined> {
      const row = await store.findByUid(this.name, uid);
      if (!row?.sealedId) return undefined;
      return this.find(unseal(key, row.sealedId));
    }

    async findByUserCode(userCode: string): Promise<Record<string, unknown> | undefined> {
      const row = await store.findByUserCode(this.name, userCode);
      if (!row?.sealedId) return undefined;
      return this.find(unseal(key, row.sealedId));
    }

    async consume(id: string): Promise<void> {
      const won = await store.consume(this.name, hashCredential(id));
      if (!won) throw new MemberOauthConsumedError();
    }

    async destroy(id: string): Promise<void> {
      await store.destroy(this.name, hashCredential(id));
    }

    async revokeByGrantId(grantId: string): Promise<void> {
      await store.revokeByGrantId(grantId);
    }
  };
}

export async function revokeClientGrants(
  store: OauthStore,
  accountId: string,
  clientId: string,
): Promise<number> {
  const ids = await store.listGrantIds(accountId, clientId);
  for (const id of ids) await store.revokeByGrantId(id);
  return ids.length;
}
