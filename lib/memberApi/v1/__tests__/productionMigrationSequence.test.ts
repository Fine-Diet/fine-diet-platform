import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  EXCLUDED_QA_PRIVILEGE_REPAIR,
  PRODUCTION_MEMBER_API_MIGRATIONS,
} from '../productionMigrationSequence';

const QA_PRIVILEGE_SHA256 = '17996bfc89d470632af9eebb4c7ccb7dad040815f3880e99bbf20d2eea8e6eed';

describe('production migration sequence', () => {
  const root = process.cwd();

  it('keeps the QA privilege repair out of the production order and unchanged', () => {
    expect(PRODUCTION_MEMBER_API_MIGRATIONS).toHaveLength(9);
    expect(PRODUCTION_MEMBER_API_MIGRATIONS).not.toContain(EXCLUDED_QA_PRIVILEGE_REPAIR);
    expect(PRODUCTION_MEMBER_API_MIGRATIONS[8]).toBe(
      'supabase/migrations/20261202151000_member_api_oauth_production_privileges.sql',
    );
    const qaBytes = fs.readFileSync(path.join(root, EXCLUDED_QA_PRIVILEGE_REPAIR));
    expect(crypto.createHash('sha256').update(qaBytes).digest('hex')).toBe(QA_PRIVILEGE_SHA256);
    const productionSql = fs.readFileSync(path.join(root, PRODUCTION_MEMBER_API_MIGRATIONS[8]), 'utf8');
    const executable = productionSql.replace(/--.*$/gm, '');
    expect(executable).not.toContain('person_entitlements');
    expect(executable).not.toContain('journal-only');
    expect(productionSql).toContain('grant select, insert, update, delete on table public.member_oauth_records to service_role');
    expect(productionSql).toContain('20261201054500_member_api_oauth_privilege_repair.sql');
  });
});
