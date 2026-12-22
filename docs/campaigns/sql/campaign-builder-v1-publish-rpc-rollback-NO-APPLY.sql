-- ============================================================================
-- Campaign Builder V1 — publish/unpublish RPC rollback   *** NO-APPLY ***
--
-- Use only after an authorized apply of
-- campaign-builder-v1-publish-rpc-NO-APPLY.sql, and only on the same target.
-- Never run against production `tssvlflebugqhtogqdfs` from this review.
--
-- This rollback drops only the two campaign publish functions. It does not
-- drop site_content, content_audit_log, draft rows, or published rows.
-- ============================================================================

DROP FUNCTION IF EXISTS public.publish_campaign_landing(text, timestamptz, timestamptz, jsonb, jsonb, uuid, text, timestamptz);
DROP FUNCTION IF EXISTS public.unpublish_campaign_landing(text, timestamptz, timestamptz, uuid);
