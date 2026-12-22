import { readFileSync } from 'fs';
import { resolve } from 'path';

const sql = readFileSync(
  resolve(process.cwd(), 'docs/campaigns/sql/campaign-builder-v1-publish-rpc-NO-APPLY.sql'),
  'utf8',
);
const rollback = readFileSync(
  resolve(process.cwd(), 'docs/campaigns/sql/campaign-builder-v1-publish-rpc-rollback-NO-APPLY.sql'),
  'utf8',
);

describe('campaign publish SQL artifact', () => {
  it('is marked NO-APPLY and stays transactional without hosted-runner hazards', () => {
    expect(sql).toMatch(/NO-APPLY/);
    expect(sql).toMatch(/Do NOT apply to production/);
    expect(sql).not.toMatch(/^\s*BEGIN;/m);
    expect(sql).not.toMatch(/^\s*COMMIT;/m);
    expect(sql).not.toMatch(/DO \$\$/);
  });

  it('uses SECURITY INVOKER, pinned search_path, and service-role-only execute', () => {
    expect(sql).toMatch(/SECURITY INVOKER/);
    expect(sql).not.toMatch(/SECURITY DEFINER/);
    expect(sql).toMatch(/SET search_path = public/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.publish_campaign_landing/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.unpublish_campaign_landing/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.publish_campaign_landing[\s\S]*TO service_role/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.unpublish_campaign_landing[\s\S]*TO service_role/);
    expect(sql).not.toMatch(/GRANT EXECUTE[\s\S]*TO (anon|authenticated|PUBLIC)/);
  });

  it('locks drafts, binds validated JSON, and audits in the same functions', () => {
    expect(sql).toMatch(/FOR UPDATE/);
    expect(sql).toMatch(/locked draft JSON does not match the validated snapshot/);
    expect(sql).toMatch(/campaign\.landing\.publish/);
    expect(sql).toMatch(/campaign\.composition\.publish/);
    expect(sql).toMatch(/campaign\.landing\.unpublish/);
    expect(sql).toMatch(/campaign\.composition\.unpublish/);
    expect(rollback).toMatch(/DROP FUNCTION IF EXISTS public\.publish_campaign_landing/);
    expect(rollback).toMatch(/NO-APPLY/);
  });

  it('writes publish and unpublish audits inside the same transactional functions', () => {
    const publishFn = sql.slice(
      sql.indexOf('CREATE OR REPLACE FUNCTION public.publish_campaign_landing'),
      sql.indexOf('CREATE OR REPLACE FUNCTION public.unpublish_campaign_landing'),
    );
    const unpublishFn = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION public.unpublish_campaign_landing'));
    expect(publishFn.indexOf('campaign.landing.publish')).toBeGreaterThan(-1);
    expect(publishFn.indexOf('campaign.composition.publish')).toBeGreaterThan(
      publishFn.indexOf('campaign.landing.publish'),
    );
    expect(publishFn.indexOf('RETURN jsonb_build_object')).toBeGreaterThan(
      publishFn.indexOf('campaign.composition.publish'),
    );
    expect(unpublishFn.indexOf('campaign.landing.unpublish')).toBeGreaterThan(-1);
    expect(unpublishFn.indexOf('DELETE FROM public.site_content')).toBeGreaterThan(
      unpublishFn.indexOf('campaign.composition.unpublish'),
    );
  });
});

describe('campaign public data boundary', () => {
  it('stores approval details only in the audit log', () => {
    const payload = sql.slice(sql.indexOf('v_published_landing :='), sql.indexOf('INSERT INTO public.content_audit_log'));
    expect(payload).toMatch(/v_published_landing := jsonb_build_object/);
    expect(payload).toMatch(/v_published_composition := jsonb_build_object/);
    expect(payload).not.toMatch(/p_actor_id|p_approval_note|approvedBy|approvalNote|notes|sourcePR/);
    expect(sql).toMatch(/'approvalNote', nullif/);
    expect(sql).toMatch(/'approvedLandingUpdatedAt', v_landing.updated_at/);
    expect(sql).toMatch(/'approvedCompositionUpdatedAt', v_composition.updated_at/);
  });

  it('limits direct campaign reads independently of temporary publish functions', () => {
    const policy = readFileSync(
      resolve(process.cwd(), 'docs/campaigns/sql/campaign-builder-v1-private-reads-NO-APPLY.sql'),
      'utf8',
    );
    expect(policy).toMatch(/AS RESTRICTIVE FOR SELECT TO anon, authenticated/);
    for (const prefix of ['campaign:landing:', 'composition:campaign:', 'campaign:emails:']) {
      expect(policy).toContain("key NOT LIKE '" + prefix + "%'");
    }
    expect(rollback).not.toMatch(/DROP POLICY/i);
  });
});
