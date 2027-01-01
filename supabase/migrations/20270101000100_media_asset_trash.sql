-- Retain the original public URL while an asset is in Trash.
ALTER TABLE public.media_assets
  ADD COLUMN IF NOT EXISTS trashed_at timestamptz,
  ADD COLUMN IF NOT EXISTS trashed_by uuid,
  ADD COLUMN IF NOT EXISTS purge_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS purge_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS purge_token uuid;
CREATE INDEX IF NOT EXISTS media_assets_trash_expiry_idx ON public.media_assets (trashed_at, purge_checked_at)
 WHERE trashed_at IS NOT NULL;

-- Service role only. Lock the metadata row against restore/purge races.
-- Check persisted references, including JSON paths and old design revisions.
CREATE OR REPLACE FUNCTION public.claim_media_asset_purge(p_id uuid, p_early boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  a public.media_assets%ROWTYPE;
  t record;
  linked boolean;
  token uuid;
BEGIN
  SELECT * INTO a FROM public.media_assets WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR a.trashed_at IS NULL OR a.bucket <> 'assets' OR coalesce(a.path,'')='' THEN
    RETURN jsonb_build_object('status','unavailable');
  END IF;
  IF NOT p_early AND a.trashed_at > now()-interval '30 days' THEN
    RETURN jsonb_build_object('status','retained');
  END IF;
  IF a.purge_started_at > now()-interval '15 minutes' THEN
    RETURN jsonb_build_object('status','busy');
  END IF;
  -- A prior attempt may already have removed the object. On retry, check references
  -- again, and retain the metadata if the storage outcome is uncertain.
  FOR t IN SELECT n.nspname AS schema_name,c.relname AS table_name
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname <> 'media_assets'
      AND NOT c.relispartition
  LOOP
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.%I AS ref WHERE strpos(to_jsonb(ref)::text,$1)>0 OR strpos(to_jsonb(ref)::text,$2)>0)',t.schema_name,t.table_name)
      INTO linked USING a.path,a.id::text;
    IF linked THEN
      UPDATE public.media_assets SET purge_checked_at=now() WHERE id=p_id;
      RETURN jsonb_build_object('status','referenced');
    END IF;
  END LOOP;
  token := gen_random_uuid();
  UPDATE public.media_assets SET purge_started_at=now(),purge_checked_at=now(),purge_token=token WHERE id=p_id;
  RETURN jsonb_build_object('status','claimed','path',a.path,'token',token);
END;
$$;
REVOKE ALL ON FUNCTION public.claim_media_asset_purge(uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_media_asset_purge(uuid,boolean) TO service_role;
