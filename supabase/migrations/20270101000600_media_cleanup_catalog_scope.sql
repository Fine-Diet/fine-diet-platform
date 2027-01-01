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
    WHERE n.nspname='public' AND c.relkind IN ('r','p') -- The Open Food Facts import mirrors external data. It never uses the asset picker.
    AND c.relname NOT IN ('media_assets','off_products_mirror')
      AND NOT c.relispartition
      AND (c.relname ~ '^(site_|campaign_|email_|start_|program|blog|page|module|content_|media_)'
        OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute x WHERE x.attrelid=c.oid AND x.attnum>0 AND NOT x.attisdropped
          AND x.attname <> 'content_sha256' AND x.attname ~ '(image|asset|photo|media|thumbnail|content|composition|banner|artwork|config_json)')
        OR EXISTS (SELECT 1 FROM pg_catalog.pg_constraint fk WHERE fk.conrelid=c.oid AND fk.confrelid='public.media_assets'::regclass))
    ORDER BY (c.relname='food_objects'), c.relname
  LOOP
    -- Avoid serializing full nutrition records when only the image URL can reference an upload.
    IF t.table_name='food_objects' AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('public.food_objects')
        AND attname='image_url' AND NOT attisdropped
    ) THEN
      SELECT EXISTS(SELECT 1 FROM public.food_objects WHERE image_url IS NOT NULL AND
        (strpos(image_url::text,a.path)>0 OR strpos(image_url::text,a.id::text)>0)) INTO linked;
    ELSE
      EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.%I AS ref WHERE strpos(to_jsonb(ref)::text,$1)>0 OR strpos(to_jsonb(ref)::text,$2)>0)',t.schema_name,t.table_name)
      INTO linked USING a.path,a.id::text;
    END IF;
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
